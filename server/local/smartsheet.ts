import { z } from "zod";
import {
  cellValueSchema,
  type CellValue,
  type SheetGateway,
  type SheetSnapshot,
  type SheetSummary,
} from "../../shared/local.js";

const providerId = z
  .union([
    z.string().regex(/^\d+$/),
    z.number().int().refine(Number.isSafeInteger, "Unsafe provider ID"),
  ])
  .transform(String);
const rawColumn = z.object({
  id: providerId,
  title: z.string(),
  type: z.string(),
  primary: z.boolean().optional(),
  options: z.array(z.string()).optional(),
  locked: z.boolean().optional(),
  systemColumnType: z.string().optional(),
  formula: z.string().optional(),
});
const rawCell = z.object({
  columnId: providerId,
  value: cellValueSchema.optional(),
  displayValue: z.string().optional(),
  formula: z.string().optional(),
  objectValue: z.unknown().optional(),
});
const rawRow = z.object({
  id: providerId,
  rowNumber: z.number(),
  cells: z.array(rawCell),
  locked: z.boolean().optional(),
  lockedForUser: z.boolean().optional(),
  parentId: providerId.optional(),
});
const rawSheet = z.object({
  id: providerId,
  name: z.string(),
  version: z.number(),
  totalRowCount: z.number().int().nonnegative(),
  columns: z.array(rawColumn),
  rows: z.array(rawRow),
  accessLevel: z.string(),
  permalink: z.string().optional(),
});
const listResponse = z.object({
  data: z.array(
    z.object({
      id: providerId,
      name: z.string(),
      permalink: z.string().optional(),
    }),
  ),
  totalCount: z.number().optional(),
  totalPages: z.number().optional(),
});
export class ProviderError extends Error {
  readonly code: string;
  constructor(
    message: string,
    public readonly status: number = 502,
    public readonly ambiguous = false,
  ) {
    super(message);
    this.name = "ProviderError";
    this.code =
      status === 401
        ? "SMARTSHEET_AUTH"
        : status === 403
          ? "SMARTSHEET_PERMISSION"
          : status === 429
            ? "SMARTSHEET_RATE_LIMIT"
            : "SMARTSHEET_ERROR";
  }
}
function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success)
    throw new ProviderError(
      "Smartsheet returned an invalid response or unsafe identifier.",
    );
  return result.data;
}

export class SmartsheetGateway implements SheetGateway {
  private base: URL;
  private fetcher: typeof fetch;
  private sleep: (ms: number) => Promise<void>;
  private token: string;
  constructor(options: {
    token: string;
    baseUrl?: string;
    fetch?: typeof fetch;
    sleep?: (ms: number) => Promise<void>;
  }) {
    this.base = new URL(
      (options.baseUrl ?? "https://api.smartsheet.com/2.0").replace(/\/$/, "") +
        "/",
    );
    if (
      this.base.protocol !== "https:" &&
      !(
        this.base.protocol === "http:" &&
        ["127.0.0.1", "localhost", "[::1]"].includes(this.base.hostname)
      )
    )
      throw new Error("Smartsheet requires an HTTPS endpoint.");
    if (
      this.base.username ||
      this.base.password ||
      this.base.search ||
      this.base.hash
    )
      throw new Error(
        "Use a Smartsheet API base URL without credentials or query parameters.",
      );
    this.fetcher = options.fetch ?? fetch;
    this.sleep =
      options.sleep ??
      ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.token = options.token;
  }
  private async request(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<unknown> {
    if (!this.token)
      throw new ProviderError(
        "Configure SMARTSHEET_ACCESS_TOKEN to connect to Smartsheet.",
        401,
      );
    for (let attempt = 0; attempt < 3; attempt++) {
      let response: Response;
      try {
        response = await this.fetcher(new URL(path, this.base), {
          method,
          headers: {
            Authorization: `Bearer ${this.token}`,
            "Content-Type": "application/json",
            "smartsheet-integration-source":
              "AI,BostonChildrensHospital,ChatSheetAI",
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(30000),
          redirect: "error",
        });
      } catch {
        if (method === "GET" && attempt < 2) {
          await this.sleep(500 * 2 ** attempt);
          continue;
        }
        throw new ProviderError(
          method === "GET"
            ? "Smartsheet could not be reached. Check the connection and retry."
            : "Smartsheet write outcome is uncertain; verify before retrying.",
          undefined,
          method !== "GET",
        );
      }
      if (response.status === 429 && attempt < 2) {
        const retryAfter = response.headers.get("Retry-After");
        const numeric = retryAfter === null ? NaN : Number(retryAfter);
        const wait = Number.isFinite(numeric)
          ? Math.max(0, numeric * 1000)
          : retryAfter
            ? Math.max(0, Date.parse(retryAfter) - Date.now())
            : 60000;
        await this.sleep(Number.isFinite(wait) ? wait : 60000);
        continue;
      }
      if (method === "GET" && response.status >= 500 && attempt < 2) {
        await this.sleep(500 * 2 ** attempt);
        continue;
      }
      if (!response.ok) {
        const message =
          response.status === 401
            ? "Smartsheet authentication failed. Update the access token."
            : response.status === 403
              ? "The Smartsheet account does not have permission for this action."
              : response.status === 404
                ? "Sheet or item was not found, or is not shared with this account."
                : response.status === 429
                  ? "Smartsheet rate limit reached. Retry after the current requests finish."
                  : `Smartsheet request failed (HTTP ${response.status}).`;
        throw new ProviderError(
          message,
          response.status,
          method !== "GET" && response.status >= 500,
        );
      }
      if (response.status === 204) return {};
      let data: unknown;
      try {
        data = await response.json();
      } catch {
        throw new ProviderError(
          "Smartsheet returned invalid JSON.",
          response.status,
          method !== "GET",
        );
      }
      const envelope = z
        .object({ resultCode: z.number().optional() })
        .passthrough()
        .safeParse(data);
      if (
        envelope.success &&
        envelope.data.resultCode !== undefined &&
        envelope.data.resultCode !== 0
      )
        throw new ProviderError(
          "Smartsheet did not confirm the complete operation. Verification is required.",
          response.status,
          method !== "GET",
        );
      return data;
    }
    throw new ProviderError("Smartsheet retry limit reached.");
  }
  async listSheets(): Promise<SheetSummary[]> {
    const result: SheetSummary[] = [];
    let page = 1;
    for (;;) {
      const response = parse(
        listResponse,
        await this.request("GET", `sheets?pageSize=500&page=${page}`),
      );
      result.push(...response.data);
      if (
        response.totalPages !== undefined
          ? page >= response.totalPages
          : response.totalCount !== undefined
            ? result.length >= response.totalCount
            : response.data.length < 500
      )
        break;
      if (response.data.length === 0)
        throw new ProviderError("Smartsheet sheet listing was incomplete.");
      page++;
    }
    return result;
  }
  private async resolveId(reference: string): Promise<string> {
    if (/^\d+$/.test(reference)) return reference;
    const sheets = await this.listSheets();
    const match = sheets.find(
      (sheet) =>
        sheet.permalink &&
        new URL(sheet.permalink).pathname.split("/").filter(Boolean).at(-1) ===
          reference,
    );
    if (!match)
      throw new ProviderError(
        "This sheet URL could not be resolved. Use its numeric ID from File > Properties.",
      );
    return match.id;
  }
  async getSheet(reference: string): Promise<SheetSnapshot> {
    const id = await this.resolveId(reference);
    const first = parse(
      rawSheet,
      await this.request(
        "GET",
        `sheets/${encodeURIComponent(id)}?pageSize=500&page=1&include=objectValue&level=2`,
      ),
    );
    const rows = [...first.rows];
    const seen = new Set(rows.map((row) => row.id));
    let page = 2;
    while (rows.length < first.totalRowCount) {
      const next = parse(
        rawSheet,
        await this.request(
          "GET",
          `sheets/${encodeURIComponent(id)}?pageSize=500&page=${page}&include=objectValue&level=2`,
        ),
      );
      if (
        next.version !== first.version ||
        next.totalRowCount !== first.totalRowCount
      )
        throw new ProviderError(
          "The sheet changed during loading. Refresh to load a complete current version.",
        );
      const extra = next.rows.filter((row) => !seen.has(row.id));
      if (extra.length === 0)
        throw new ProviderError(
          "Smartsheet did not return complete row coverage. Refresh the sheet.",
        );
      for (const row of extra) {
        seen.add(row.id);
        rows.push(row);
      }
      page++;
    }
    if (rows.length !== first.totalRowCount || seen.size !== rows.length)
      throw new ProviderError(
        "Smartsheet row coverage does not match the sheet total.",
      );
    const finalVersion = parse(
      z.object({ version: z.number() }),
      await this.request("GET", `sheets/${encodeURIComponent(id)}/version`),
    );
    if (finalVersion.version !== first.version)
      throw new ProviderError(
        "The sheet changed during loading. Refresh before continuing.",
      );
    return {
      sheetId: first.id,
      name: first.name,
      version: first.version,
      fetchedAt: new Date().toISOString(),
      columns: first.columns,
      rows: rows.map((row) => ({
        id: row.id,
        rowNumber: row.rowNumber,
        parentId: row.parentId,
        locked: row.lockedForUser ?? row.locked,
        cells: Object.fromEntries(
          row.cells.map((cell) => [
            cell.columnId,
            { ...cell, value: cell.value ?? null },
          ]),
        ),
      })),
      totalRows: first.totalRowCount,
      complete: true,
      accessLevel: first.accessLevel,
      permalink: first.permalink,
    };
  }
  async getRows(sheetId: string, rowIds: string[]): Promise<SheetSnapshot> {
    if (
      !rowIds.length ||
      rowIds.length > 100 ||
      new Set(rowIds).size !== rowIds.length
    )
      throw new ProviderError("Request between one and 100 distinct rows.");
    const ids = rowIds.map((id) => parse(providerId, id));
    const response = parse(
      rawSheet,
      await this.request(
        "GET",
        `sheets/${encodeURIComponent(sheetId)}?rowIds=${ids.join(",")}&pageSize=100&include=objectValue&level=2`,
      ),
    );
    const seen = new Set(response.rows.map((row) => row.id));
    if (
      response.id !== sheetId ||
      seen.size !== response.rows.length ||
      [...seen].some((id) => !ids.includes(id))
    )
      throw new ProviderError("Smartsheet returned unexpected row coverage.");
    const version = parse(
      z.object({ version: z.number() }),
      await this.request(
        "GET",
        `sheets/${encodeURIComponent(sheetId)}/version`,
      ),
    );
    if (version.version !== response.version)
      throw new ProviderError(
        "The sheet changed during loading. Refresh before continuing.",
      );
    return {
      sheetId: response.id,
      name: response.name,
      version: response.version,
      fetchedAt: new Date().toISOString(),
      totalRows: response.totalRowCount,
      complete: false,
      accessLevel: response.accessLevel,
      columns: response.columns,
      permalink: response.permalink,
      rows: response.rows.map((row) => ({
        id: row.id,
        rowNumber: row.rowNumber,
        parentId: row.parentId,
        locked: row.lockedForUser ?? row.locked,
        cells: Object.fromEntries(
          row.cells.map((cell) => [
            cell.columnId,
            { ...cell, value: cell.value ?? null },
          ]),
        ),
      })),
    };
  }
  async updateRows(
    sheetId: string,
    rows: { id: string; cells: { columnId: string; value: CellValue }[] }[],
  ): Promise<void> {
    if (rows.length > 100)
      throw new ProviderError("Split row updates into batches of at most 100.");
    await this.request(
      "PUT",
      `sheets/${encodeURIComponent(sheetId)}/rows`,
      rows,
    );
  }
  async addRow(
    sheetId: string,
    cells: { columnId: string; value: CellValue }[],
  ): Promise<string> {
    const response = parse(
      z.object({ result: z.array(z.object({ id: providerId })).min(1) }),
      await this.request("POST", `sheets/${encodeURIComponent(sheetId)}/rows`, [
        { toBottom: true, cells },
      ]),
    );
    return response.result[0].id;
  }
  async deleteRow(sheetId: string, rowId: string): Promise<void> {
    await this.request(
      "DELETE",
      `sheets/${encodeURIComponent(sheetId)}/rows?ids=${encodeURIComponent(rowId)}&ignoreRowsNotFound=false`,
    );
  }
  async addColumn(
    sheetId: string,
    column: { title: string; type: string; options?: string[] },
  ): Promise<string> {
    const response = parse(
      z.object({ result: z.array(z.object({ id: providerId })).min(1) }),
      await this.request(
        "POST",
        `sheets/${encodeURIComponent(sheetId)}/columns`,
        [{ ...column, index: 0 }],
      ),
    );
    return response.result[0].id;
  }
  async deleteColumn(sheetId: string, columnId: string): Promise<void> {
    await this.request(
      "DELETE",
      `sheets/${encodeURIComponent(sheetId)}/columns/${encodeURIComponent(columnId)}`,
    );
  }
}
