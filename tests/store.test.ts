import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../server/local/store.js";

describe("local storage", () => {
  it("does not let a second instance recover a running database", () => {
    const filename = join(
      mkdtempSync(join(tmpdir(), "chatsheet-owner-")),
      "state.sqlite",
    );
    const store = new Store(filename);
    const now = new Date().toISOString();
    store.saveRun({
      id: "active",
      sheetId: "123",
      title: "Active",
      phase: "application",
      status: "applying",
      total: 1,
      processed: 0,
      succeeded: 0,
      failed: 0,
      createdAt: now,
      updatedAt: now,
    });
    expect(() => new Store(filename)).toThrow(/locked/);
    expect(store.getRun("active")?.status).toBe("applying");
    store.close();
  });
  it("retains distinct conversations and recovers interrupted writes without rerunning them", () => {
    const filename = join(
      mkdtempSync(join(tmpdir(), "chatsheet-store-")),
      "state.sqlite",
    );
    const store = new Store(filename);
    const a = store.createConversation("1");
    const b = store.createConversation("1");
    store.addMessage({
      conversationId: a.id,
      role: "user",
      content: "Synthetic test",
    });
    const now = new Date().toISOString();
    store.saveRun({
      id: "run",
      sheetId: "1",
      title: "Synthetic run",
      phase: "application",
      status: "applying",
      total: 1,
      processed: 0,
      succeeded: 0,
      failed: 0,
      createdAt: now,
      updatedAt: now,
    });
    store.saveRow({
      id: "row",
      runId: "run",
      rowId: "2",
      status: "applying",
      changes: [],
      updatedAt: now,
    });
    store.close();
    const reopened = new Store(filename);
    expect(reopened.listConversations("1")).toHaveLength(2);
    expect(reopened.getMessages(a.id)).toHaveLength(1);
    expect(reopened.getMessages(b.id)).toHaveLength(0);
    expect(reopened.getRun("run")?.status).toBe("paused");
    expect(reopened.getRows("run")[0].status).toBe("unknown");
    reopened.close();
  });
});
