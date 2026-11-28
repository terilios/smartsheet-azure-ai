import type {
  SheetGateway,
  SheetSnapshot,
  CellValue,
  Change,
} from "../shared/local.js";
import type { ModelGateway, GenerationInput } from "../server/local/ports.js";

export function fixtureSheet(count = 2): SheetSnapshot {
  return {
    sheetId: "123",
    name: "Test sheet",
    version: 1,
    fetchedAt: new Date().toISOString(),
    complete: true,
    totalRows: count,
    accessLevel: "ADMIN",
    columns: [
      { id: "input", title: "Input", type: "TEXT_NUMBER" },
      { id: "output", title: "Output", type: "TEXT_NUMBER" },
    ],
    rows: Array.from({ length: count }, (_, i) => ({
      id: String(i + 1),
      rowNumber: i + 1,
      cells: {
        input: { columnId: "input", value: `Source ${i + 1}` },
        output: { columnId: "output", value: null },
      },
    })),
  };
}
export class MemorySheets implements SheetGateway {
  snapshot: SheetSnapshot;
  writes = 0;
  batchSizes: number[] = [];
  failAfterWrite = false;
  constructor(count = 2) {
    this.snapshot = fixtureSheet(count);
  }
  async listSheets() {
    return [{ id: this.snapshot.sheetId, name: this.snapshot.name }];
  }
  async getSheet() {
    return structuredClone(this.snapshot);
  }
  async updateRows(
    _sheetId: string,
    rows: { id: string; cells: { columnId: string; value: CellValue }[] }[],
  ) {
    this.writes++;
    this.batchSizes.push(rows.length);
    for (const update of rows) {
      const row = this.snapshot.rows.find(
        (candidate) => candidate.id === update.id,
      );
      if (!row) throw new Error("Missing row");
      for (const cell of update.cells) row.cells[cell.columnId] = { ...cell };
    }
    this.snapshot.version++;
    if (this.failAfterWrite) {
      this.failAfterWrite = false;
      throw new Error("Timed out");
    }
  }
  async addRow(
    _sheetId: string,
    cells: { columnId: string; value: CellValue }[],
  ) {
    this.writes++;
    const id = `added-${this.writes}`;
    this.snapshot.rows.push({
      id,
      rowNumber: this.snapshot.rows.length + 1,
      cells: Object.fromEntries(
        cells.map((cell) => [cell.columnId, { ...cell }]),
      ),
    });
    this.snapshot.totalRows++;
    this.snapshot.version++;
    return id;
  }
  async deleteRow(_sheetId: string, rowId: string) {
    this.writes++;
    this.snapshot.rows = this.snapshot.rows.filter((row) => row.id !== rowId);
    this.snapshot.totalRows = this.snapshot.rows.length;
    this.snapshot.version++;
  }
  async addColumn(
    _sheetId: string,
    column: { title: string; type: string; options?: string[] },
  ) {
    this.writes++;
    const id = `column-${this.writes}`;
    this.snapshot.columns.push({ id, ...column });
    this.snapshot.version++;
    return id;
  }
  async deleteColumn(_sheetId: string, columnId: string) {
    this.writes++;
    this.snapshot.columns = this.snapshot.columns.filter(
      (col) => col.id !== columnId,
    );
    for (const row of this.snapshot.rows) delete row.cells[columnId];
    this.snapshot.version++;
  }
}
export class MemoryModel implements ModelGateway {
  calls = 0;
  active = 0;
  maximumActive = 0;
  async complete(): ReturnType<ModelGateway["complete"]> {
    throw new Error("Chat not used in executor tests");
  }
  async generate(input: GenerationInput) {
    this.calls++;
    this.active++;
    this.maximumActive = Math.max(this.maximumActive, this.active);
    await Promise.resolve();
    this.active--;
    return Object.fromEntries(
      input.targets.map((target) => [
        target.key,
        `Generated ${Object.values(input.sources).join(" ")}`,
      ]),
    );
  }
}
export const update = (after: CellValue = "Done", rowId = "1"): Change => ({
  kind: "updateCell",
  rowId,
  columnId: "output",
  before: null,
  after,
});
