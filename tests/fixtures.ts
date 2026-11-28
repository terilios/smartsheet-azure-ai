import type {
  SheetGateway,
  SheetSnapshot,
  CellValue,
} from "../shared/local.js";
import type { ModelGateway, GenerationInput } from "../server/local/ports.js";
import type { ChatCompletionMessage } from "openai/resources/chat/completions";

export function fixtureSheet(size = 3): SheetSnapshot {
  return {
    sheetId: "123",
    name: "Operations sample",
    version: 1,
    fetchedAt: new Date().toISOString(),
    totalRows: size,
    complete: true,
    accessLevel: "OWNER",
    columns: [
      { id: "task", title: "Task", type: "TEXT_NUMBER", primary: true },
      {
        id: "status",
        title: "Status",
        type: "PICKLIST",
        options: ["Pending", "Complete"],
      },
      { id: "result", title: "AI summary", type: "TEXT_NUMBER" },
      { id: "checked", title: "Reviewed", type: "CHECKBOX" },
    ],
    rows: Array.from({ length: size }, (_, i) => ({
      id: String(100 + i),
      rowNumber: i + 1,
      cells: {
        task: { columnId: "task", value: `Task ${i + 1}` },
        status: { columnId: "status", value: i % 2 ? "Complete" : "Pending" },
        result: { columnId: "result", value: null },
        checked: { columnId: "checked", value: false },
      },
    })),
  };
}
export class MemorySheets implements SheetGateway {
  snapshot: SheetSnapshot;
  writes = 0;
  constructor(size = 3) {
    this.snapshot = fixtureSheet(size);
  }
  async listSheets() {
    return [{ id: "123", name: this.snapshot.name }];
  }
  async getSheet(sheetId: string) {
    if (sheetId !== this.snapshot.sheetId) throw new Error("Sheet not found");
    return structuredClone(this.snapshot);
  }
  async updateRows(
    _id: string,
    rows: { id: string; cells: { columnId: string; value: CellValue }[] }[],
  ) {
    this.writes++;
    for (const row of rows) {
      const target = this.snapshot.rows.find((item) => item.id === row.id);
      if (!target) throw new Error("Row not found");
      for (const cell of row.cells) target.cells[cell.columnId] = { ...cell };
    }
    this.snapshot.version++;
  }
  async addRow(_id: string, cells: { columnId: string; value: CellValue }[]) {
    this.writes++;
    const id = String(100 + this.snapshot.rows.length);
    this.snapshot.rows.push({
      id,
      rowNumber: this.snapshot.rows.length + 1,
      cells: Object.fromEntries(cells.map((c) => [c.columnId, c])),
    });
    this.snapshot.totalRows++;
    this.snapshot.version++;
    return id;
  }
  async deleteRow(_id: string, rowId: string) {
    this.writes++;
    this.snapshot.rows = this.snapshot.rows.filter((row) => row.id !== rowId);
    this.snapshot.totalRows = this.snapshot.rows.length;
    this.snapshot.version++;
  }
  async addColumn(
    _id: string,
    col: { title: string; type: string; options?: string[] },
  ) {
    this.writes++;
    const id = `new${this.snapshot.columns.length}`;
    this.snapshot.columns.push({ id, ...col });
    this.snapshot.version++;
    return id;
  }
  async deleteColumn(_id: string, id: string) {
    this.writes++;
    this.snapshot.columns = this.snapshot.columns.filter(
      (col) => col.id !== id,
    );
    for (const row of this.snapshot.rows) delete row.cells[id];
    this.snapshot.version++;
  }
}
export class MemoryModel implements ModelGateway {
  async complete(): Promise<ChatCompletionMessage> {
    return {
      role: "assistant",
      content:
        "This sheet is ready. Ask a question or generate a batch preview.",
      refusal: null,
    };
  }
  async generate(input: GenerationInput): Promise<Record<string, CellValue>> {
    return Object.fromEntries(
      input.targets.map((target) => [
        target.key,
        target.type === "CHECKBOX"
          ? true
          : `Summary: ${Object.values(input.sources).join(", ")}`,
      ]),
    );
  }
}
