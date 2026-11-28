import { describe, it, expect, vi } from "vitest";
import type {
  ChatCompletionMessage,
  ChatCompletionMessageParam,
} from "openai/resources/chat/completions";
import type { ModelGateway, ProposalWriter } from "../server/local/ports.js";
import type {
  SheetGateway,
  SheetSnapshot,
  OperationPlan,
} from "../shared/local.js";
import { Store } from "../server/local/store.js";
import { respond } from "../server/local/chat.js";

const snapshot = (): SheetSnapshot => ({
  sheetId: "100",
  name: "Test",
  version: 1,
  fetchedAt: new Date().toISOString(),
  totalRows: 1,
  complete: true,
  accessLevel: "ADMIN",
  columns: [{ id: "1", title: "Status", type: "TEXT_NUMBER" }],
  rows: [
    {
      id: "10",
      rowNumber: 1,
      cells: { "1": { columnId: "1", value: "Pending" } },
    },
  ],
});
const tool = (
  id: string,
  name: string,
  args: unknown,
): ChatCompletionMessage => ({
  role: "assistant",
  content: null,
  refusal: null,
  tool_calls: [
    {
      id,
      type: "function",
      function: { name, arguments: JSON.stringify(args) },
    },
  ],
});
const text = (content: string): ChatCompletionMessage => ({
  role: "assistant",
  content,
  refusal: null,
});
function dependencies() {
  const sheets: SheetGateway = {
    listSheets: vi.fn(async () => []),
    getSheet: vi.fn(async () => snapshot()),
    updateRows: vi.fn(async () => {}),
    addRow: vi.fn(async () => "new"),
    deleteRow: vi.fn(async () => {}),
    addColumn: vi.fn(async () => "new"),
    deleteColumn: vi.fn(async () => {}),
  };
  const store = new Store(":memory:");
  const conversation = store.createConversation("100");
  const proposals: ProposalWriter = {
    createPlan: vi.fn(
      async (input) =>
        ({
          id: "operation",
          sheetId: input.sheetId,
          title: input.title,
          changes: input.changes,
          source: input.source,
          sourceCells: input.sourceCells ?? [],
          baseVersion: 1,
          createdAt: new Date().toISOString(),
          revision: 1,
          status: "draft",
          approvedRevision: null,
        }) satisfies OperationPlan,
    ),
  };
  return { sheets, store, conversation, proposals };
}
describe("chat tool loop", () => {
  it("builds an exact all-matching preview beyond the read evidence limit", async () => {
    const { sheets, store, conversation, proposals } = dependencies();
    const current = snapshot();
    current.rows = Array.from({ length: 250 }, (_, i) => ({
      id: String(100 + i),
      rowNumber: i + 1,
      cells: { "1": { columnId: "1", value: "Pending" } },
    }));
    current.totalRows = 250;
    vi.mocked(sheets.getSheet).mockImplementation(async () =>
      structuredClone(current),
    );
    const answers = [
      tool("read", "get_sheet_info", {}),
      tool("bulk", "propose_changes", {
        title: "Complete pending tasks",
        matching: {
          selection: {
            conditions: [{ columnId: "1", operator: "eq", value: "Pending" }],
          },
          values: [{ columnId: "1", value: "Complete" }],
        },
      }),
      text("Preview ready."),
    ];
    const model: ModelGateway = {
      generate: async () => ({}),
      complete: async () => {
        const value = answers.shift();
        if (!value) throw new Error("Unexpected call");
        return value;
      },
    };
    await respond(
      store,
      sheets,
      model,
      proposals,
      conversation.id,
      "Complete all pending tasks.",
    );
    const proposed = vi.mocked(proposals.createPlan).mock.calls[0]?.[0];
    expect(proposed?.changes).toHaveLength(250);
    expect(sheets.updateRows).not.toHaveBeenCalled();
    store.close();
  });
  it("rejects a stale-derived proposal when the sheet changes after the model read", async () => {
    const { sheets, store, conversation, proposals } = dependencies();
    const current = snapshot();
    vi.mocked(sheets.getSheet).mockImplementation(async () =>
      structuredClone(current),
    );
    let round = 0;
    const model: ModelGateway = {
      generate: async () => ({}),
      complete: async () => {
        if (round++ === 0)
          return tool("read", "query_sheet", { conditions: [], limit: 10 });
        current.rows[0].cells["1"].value = "External edit";
        current.version++;
        return tool("stale", "propose_changes", {
          title: "Stale proposal",
          changes: [
            {
              kind: "updateCell",
              rowId: "10",
              columnId: "1",
              after: "Derived from Pending",
            },
          ],
        });
      },
    };
    const response = await respond(
      store,
      sheets,
      model,
      proposals,
      conversation.id,
      "Transform the existing value.",
    );
    expect(proposals.createPlan).not.toHaveBeenCalled();
    expect(response.operationIds).toEqual([]);
    expect(response.content).toMatch(/changed/i);
    store.close();
  });
  it("preserves assistant tool calls and matching result IDs over multiple rounds without writing", async () => {
    const { sheets, store, conversation, proposals } = dependencies();
    const calls: ChatCompletionMessageParam[][] = [];
    const responses = [
      tool("read", "query_sheet", { conditions: [], limit: 10 }),
      tool("proposal", "propose_changes", {
        title: "Complete task",
        changes: [
          { kind: "updateCell", rowId: "10", columnId: "1", after: "Complete" },
        ],
      }),
      text("A change preview is ready."),
    ];
    const model: ModelGateway = {
      complete: vi.fn(async (messages) => {
        calls.push(structuredClone(messages));
        const value = responses.shift();
        if (!value) throw new Error("Unexpected call");
        return value;
      }),
      generate: vi.fn(async () => ({})),
    };
    const result = await respond(
      store,
      sheets,
      model,
      proposals,
      conversation.id,
      "Complete the pending task.",
    );
    expect(result.operationIds).toEqual(["operation"]);
    expect(
      calls[2].some(
        (message) =>
          message.role === "assistant" &&
          message.tool_calls?.[0]?.id === "read",
      ),
    ).toBe(true);
    expect(
      calls[2]
        .filter((message) => message.role === "tool")
        .map((message) => message.tool_call_id),
    ).toEqual(["read", "proposal"]);
    expect(proposals.createPlan).toHaveBeenCalledWith(
      expect.objectContaining({
        changes: [
          {
            kind: "updateCell",
            rowId: "10",
            columnId: "1",
            before: "Pending",
            after: "Complete",
          },
        ],
      }),
    );
    expect(sheets.updateRows).not.toHaveBeenCalled();
    expect(sheets.deleteRow).not.toHaveBeenCalled();
    expect(store.getMessages(conversation.id)).toHaveLength(2);
    store.close();
  });
  it("has no mutation or approval tool even when the model asks for one", async () => {
    const { sheets, store, conversation, proposals } = dependencies();
    const responses = [
      tool("bad", "deleteRow", { rowId: "10" }),
      text("I cannot execute a deletion directly."),
    ];
    const model: ModelGateway = {
      complete: vi.fn(async () => {
        const response = responses.shift();
        if (!response) throw new Error("Unexpected call");
        return response;
      }),
      generate: vi.fn(async () => ({})),
    };
    await respond(
      store,
      sheets,
      model,
      proposals,
      conversation.id,
      "Delete a row.",
    );
    expect(sheets.deleteRow).not.toHaveBeenCalled();
    expect(proposals.createPlan).not.toHaveBeenCalled();
    store.close();
  });
  it("stops repeated tool requests after eight rounds with an explicit incomplete outcome", async () => {
    const { sheets, store, conversation, proposals } = dependencies();
    const model: ModelGateway = {
      complete: vi.fn(async () => tool("again", "get_sheet_info", {})),
      generate: vi.fn(async () => ({})),
    };
    const result = await respond(
      store,
      sheets,
      model,
      proposals,
      conversation.id,
      "Inspect the sheet.",
    );
    expect(model.complete).toHaveBeenCalledTimes(8);
    expect(result.content).toMatch(/tool limit/i);
    store.close();
  });
});
