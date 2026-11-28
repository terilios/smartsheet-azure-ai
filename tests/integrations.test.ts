import { describe, it, expect, vi } from "vitest";
import { SmartsheetGateway } from "../server/local/smartsheet.js";
import { querySheet } from "../server/local/query.js";
import type { SheetSnapshot } from "../shared/local.js";

function rawSheet() {
  return {
    id: 100,
    name: "Fixture",
    version: 4,
    totalRowCount: 2,
    accessLevel: "ADMIN",
    columns: [
      { id: 1, title: "Amount", type: "TEXT_NUMBER" },
      { id: 2, title: "Enabled", type: "CHECKBOX" },
    ],
    rows: [
      {
        id: 10,
        rowNumber: 1,
        cells: [
          { columnId: 2, value: false },
          { columnId: 1, value: 0, displayValue: "0" },
        ],
      },
      {
        id: 11,
        rowNumber: 2,
        cells: [{ columnId: 1, value: 12, formula: "=6+6" }],
      },
    ],
  };
}
const fixture = (): SheetSnapshot => ({
  sheetId: "100",
  name: "Fixture",
  version: 4,
  totalRows: 2,
  complete: true,
  fetchedAt: new Date().toISOString(),
  accessLevel: "ADMIN",
  columns: [
    { id: "1", title: "Amount", type: "TEXT_NUMBER" },
    { id: "2", title: "Enabled", type: "CHECKBOX" },
  ],
  rows: [
    {
      id: "10",
      rowNumber: 1,
      cells: {
        "1": { columnId: "1", value: 0 },
        "2": { columnId: "2", value: false },
      },
    },
    { id: "11", rowNumber: 2, cells: { "1": { columnId: "1", value: 12 } } },
  ],
});

describe("Smartsheet gateway", () => {
  it("reads only requested write-back rows without claiming complete-sheet coverage", async () => {
    const raw = rawSheet();
    raw.totalRowCount = 5000;
    raw.rows = raw.rows.slice(0, 1);
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      return new Response(
        JSON.stringify(
          url.pathname.endsWith("/version") ? { version: 4 } : raw,
        ),
      );
    });
    const gateway = new SmartsheetGateway({ token: "fixture", fetch: fetcher });
    const result = await gateway.getRows("100", ["10", "11"]);
    expect(result.complete).toBe(false);
    expect(result.totalRows).toBe(5000);
    expect(result.rows.map((row) => row.id)).toEqual(["10"]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(String(fetcher.mock.calls[0][0])).toContain("rowIds=10,11");
  });
  it("maps reordered and omitted cells by columnId and preserves false, zero and formulas", async () => {
    const gateway = new SmartsheetGateway({
      token: "fixture",
      fetch: vi.fn(
        async () => new Response(JSON.stringify(rawSheet()), { status: 200 }),
      ),
    });
    const data = await gateway.getSheet("100");
    expect(data.rows[0].cells["1"].value).toBe(0);
    expect(data.rows[0].cells["2"].value).toBe(false);
    expect(data.rows[1].cells["1"].formula).toBe("=6+6");
    expect(data.rows[1].cells["2"]).toBeUndefined();
    expect(data.complete).toBe(true);
  });
  it("rejects unsafe provider IDs instead of rounding them", async () => {
    const value = rawSheet();
    value.id = Number.MAX_SAFE_INTEGER + 2;
    const gateway = new SmartsheetGateway({
      token: "fixture",
      fetch: vi.fn(async () => new Response(JSON.stringify(value))),
    });
    await expect(gateway.getSheet("100")).rejects.toThrow(/identifier|ID/i);
  });
  it("retries a throttled write but does not retry an ambiguous network failure", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response("{}", { status: 429, headers: { "Retry-After": "0" } }),
      )
      .mockResolvedValueOnce(new Response('{"resultCode":0}'));
    const gateway = new SmartsheetGateway({
      token: "fixture",
      fetch: fetcher,
      sleep: async () => {},
    });
    await gateway.updateRows("100", [
      { id: "10", cells: [{ columnId: "1", value: 3 }] },
    ]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    fetcher.mockReset().mockRejectedValue(new TypeError("connection lost"));
    await expect(
      gateway.updateRows("100", [
        { id: "10", cells: [{ columnId: "1", value: 3 }] },
      ]),
    ).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("does not claim complete coverage for an incomplete response", async () => {
    const raw = rawSheet();
    raw.totalRowCount = 3;
    const gateway = new SmartsheetGateway({
      token: "fixture",
      fetch: vi.fn(async () => new Response(JSON.stringify(raw))),
    });
    await expect(gateway.getSheet("100")).rejects.toThrow(
      /complete|coverage|rows/i,
    );
  });
});
describe("deterministic sheet queries", () => {
  it("computes complete totals independently of the returned evidence row limit", () => {
    const result = querySheet(fixture(), {
      conditions: [],
      aggregate: "sum",
      columnId: "1",
      limit: 1,
    });
    expect(result).toMatchObject({
      aggregate: { type: "sum", value: 12 },
      matchedRows: 2,
      returnedRows: 1,
      complete: true,
    });
  });
  it("keeps zero and false out of empty comparisons", () => {
    expect(
      querySheet(fixture(), {
        conditions: [{ columnId: "1", operator: "empty" }],
        limit: 50,
      }),
    ).toMatchObject({ matchedRows: 0 });
    expect(
      querySheet(fixture(), {
        conditions: [{ columnId: "2", operator: "eq", value: false }],
        limit: 50,
      }),
    ).toMatchObject({ matchedRows: 1 });
  });
  it("refuses aggregates on sampled data and unknown columns", () => {
    expect(() =>
      querySheet(
        { ...fixture(), complete: false },
        { conditions: [], aggregate: "count", limit: 50 },
      ),
    ).toThrow(/complete/i);
    expect(() =>
      querySheet(fixture(), {
        conditions: [{ columnId: "missing", operator: "eq", value: 1 }],
        limit: 50,
      }),
    ).toThrow(/column/i);
  });
});

describe("Azure model transport and row results", () => {
  it("uses the configured Azure deployment with no fallback and validates exact generation keys", async () => {
    const { AzureModel } = await import("../server/local/model.js");
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: "fixture",
          object: "chat.completion",
          created: 1,
          model: "configured",
          choices: [
            {
              index: 0,
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: '{"out":false}',
                refusal: null,
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetcher);
    try {
      const model = new AzureModel({
        endpoint: "https://fixture.openai.azure.com",
        apiKey: "fixture-key",
        apiVersion: "2025-01-01-preview",
        deployment: "configured",
      });
      expect(
        await model.generate({
          prompt: "Classify",
          sources: { source: "text" },
          targets: [{ key: "out", title: "Flag", type: "CHECKBOX" }],
        }),
      ).toEqual({ out: false });
      const request = fetcher.mock.calls[0];
      expect(String(request[0])).toContain(
        "fixture.openai.azure.com/openai/deployments/configured/chat/completions",
      );
      expect(JSON.parse(String(request[1]?.body))).toMatchObject({
        model: "configured",
        store: false,
      });
      fetcher.mockResolvedValue(
        new Response(
          JSON.stringify({
            id: "fixture",
            object: "chat.completion",
            created: 1,
            model: "configured",
            choices: [
              {
                index: 0,
                finish_reason: "stop",
                message: {
                  role: "assistant",
                  content: '{"extra":true}',
                  refusal: null,
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
      await expect(
        model.generate({
          prompt: "Classify",
          sources: { source: "text" },
          targets: [{ key: "out", title: "Flag", type: "CHECKBOX" }],
        }),
      ).rejects.toThrow(/requested columns/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("query evidence projection", () => {
  it("projects only requested cells without changing full matching counts", () => {
    const result = querySheet(fixture(), {
      conditions: [],
      columnIds: ["2"],
      limit: 50,
    });
    expect(result.matchedRows).toBe(2);
    expect(Object.keys(result.rows[0].cells)).toEqual(["2"]);
    expect(result.rows[1].cells).toEqual({});
  });
  it("rejects unknown projection IDs and missing comparison values", () => {
    expect(() =>
      querySheet(fixture(), {
        conditions: [],
        columnIds: ["missing"],
        limit: 50,
      }),
    ).toThrow(/column/);
    expect(() =>
      querySheet(fixture(), {
        conditions: [{ columnId: "1", operator: "eq" }],
        limit: 50,
      }),
    ).toThrow(/requires a value/);
  });
});
