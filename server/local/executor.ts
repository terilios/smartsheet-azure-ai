import { randomUUID } from "node:crypto";
import {
  batchConfigSchema,
  changeSchema,
  emptyValue,
  type BatchConfig,
  type CellValue,
  type Change,
  type OperationPlan,
  type RowResult,
  type Run,
  type SheetCell,
  type SheetColumn,
  type SheetGateway,
  type SheetRow,
  type SheetSnapshot,
} from "../../shared/local.js";
import type { ModelGateway, PlanInput } from "./ports.js";
import { Store } from "./store.js";

const now = () => new Date().toISOString();
const terminalRows = new Set<RowResult["status"]>([
  "applied",
  "skipped",
  "failed",
  "conflict",
  "unknown",
]);
const writable = new Set(["OWNER", "ADMIN", "EDITOR", "EDITOR_SHARE"]);
type UpdateChange = Extract<Change, { kind: "updateCell" }>;
type ColumnChange = Extract<Change, { kind: "addColumn" }>;
class Conflict extends Error {}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stable(entry)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "undefined";
}
const equal = (left: unknown, right: unknown) => stable(left) === stable(right);
const cellKey = (rowId: string, columnId: string) =>
  `${rowId}\u0000${columnId}`;
const cellAt = (row: SheetRow | undefined, columnId: string): SheetCell =>
  row?.cells[columnId] ?? { columnId, value: null };
const sameCell = (left: SheetCell, right: SheetCell) =>
  equal(
    [left.value, left.formula, left.objectValue],
    [right.value, right.formula, right.objectValue],
  );
const targetKey = (target: BatchConfig["targets"][number], index: number) =>
  target.columnId ?? `new:${index}`;

function completeSheet(sheet: SheetSnapshot): void {
  if (
    !sheet.complete ||
    sheet.rows.length !== sheet.totalRows ||
    new Set(sheet.rows.map((row) => row.id)).size !== sheet.totalRows
  )
    throw new Error(
      "A complete sheet is required. Refresh the sheet and try again.",
    );
}
function editableColumn(column: SheetColumn): void {
  if (column.locked || column.systemColumnType || column.formula)
    throw new Error(
      "The selected column is locked, calculated, or managed by Smartsheet.",
    );
}
function validateValue(
  column: Pick<SheetColumn, "type" | "options">,
  value: CellValue,
): void {
  if (value === null) return;
  if (typeof value === "string" && value.length > 4000)
    throw new Error(
      "A generated value exceeds the cell text limit. Edit the result before approval.",
    );
  if (column.type === "CHECKBOX" && typeof value !== "boolean")
    throw new Error("Checkbox results must be true, false, or empty.");
  if (column.type === "DATE") {
    if (
      typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      Number.isNaN(Date.parse(value)) ||
      new Date(value).toISOString().slice(0, 10) !== value
    )
      throw new Error("Date results must use YYYY-MM-DD or be empty.");
  }
  if (
    column.type === "PICKLIST" &&
    (typeof value !== "string" ||
      (column.options?.length && !column.options.includes(value)))
  )
    throw new Error("The result is not one of the target column options.");
}
function rowUnchanged(
  expected: SheetRow,
  actual: SheetRow | undefined,
): boolean {
  if (!actual) return false;
  const columns = new Set([
    ...Object.keys(expected.cells),
    ...Object.keys(actual.cells),
  ]);
  return [...columns].every((columnId) =>
    sameCell(cellAt(expected, columnId), cellAt(actual, columnId)),
  );
}

export class Executor {
  private readonly concurrency: number;
  private readonly tasks = new Set<Promise<void>>();
  private readonly sheetTails = new Map<string, Promise<void>>();
  private readonly activeRuns = new Set<string>();
  private readonly drainingRuns = new Set<string>();
  private readonly modelWaiters: (() => void)[] = [];
  private activeModels = 0;
  private closing = false;

  constructor(
    private readonly store: Store,
    private readonly sheets: SheetGateway,
    private readonly model: ModelGateway,
    options: { concurrency?: number } = {},
  ) {
    this.concurrency = Math.max(
      1,
      Math.min(20, Math.floor(options.concurrency ?? 3)),
    );
  }

  async createPlan(input: PlanInput): Promise<OperationPlan> {
    const sheet = await this.sheets.getSheet(input.sheetId);
    completeSheet(sheet);
    if (
      input.expectedVersion !== undefined &&
      sheet.version !== input.expectedVersion
    )
      throw new Conflict(
        "The sheet changed after it was read. Ask again to create a current preview.",
      );
    const normalized = this.normalize(
      sheet,
      input.changes,
      input.sourceCells ?? [],
    );
    const plan: OperationPlan = {
      ...input,
      ...normalized,
      id: randomUUID(),
      revision: 1,
      baseVersion: sheet.version,
      createdAt: now(),
      status: "draft",
      approvedRevision: null,
    };
    this.store.saveOperation(plan);
    return plan;
  }

  async revisePlan(
    id: string,
    revision: number,
    title: string,
    changes: Change[],
  ): Promise<OperationPlan> {
    const plan = this.requirePlan(id);
    if (plan.revision !== revision)
      throw new Error("The operation revision changed. Reload its preview.");
    if (plan.status !== "draft")
      throw new Error(
        "Only an unapproved draft can be edited. Create a new preview for further changes.",
      );
    const sheet = await this.sheets.getSheet(plan.sheetId);
    completeSheet(sheet);
    if (plan.source === "chat" && sheet.version !== plan.baseVersion)
      throw new Conflict(
        "The sheet changed after this chat preview was prepared. Ask again to create a current preview.",
      );
    const relevantRows = new Set(
      changes.flatMap((change) =>
        change.kind === "updateCell" || change.kind === "deleteRow"
          ? [change.rowId]
          : [],
      ),
    );
    const relevantColumns = new Set(
      changes.flatMap((change) =>
        change.kind === "deleteColumn" ? [change.columnId] : [],
      ),
    );
    const normalized = this.normalize(
      sheet,
      changes,
      plan.sourceCells.filter(
        (source) =>
          relevantRows.has(source.rowId) ||
          relevantColumns.has(source.cell.columnId),
      ),
    );
    const revised: OperationPlan = {
      ...plan,
      ...normalized,
      title,
      revision: plan.revision + 1,
      baseVersion: sheet.version,
      approvedRevision: null,
    };
    this.store.transaction(() => {
      const current = this.requirePlan(id);
      if (current.status !== "draft" || current.revision !== revision)
        throw new Error(
          "The operation changed while loading its preview. Reload before editing.",
        );
      this.store.saveOperation(revised);
      if (plan.runId) {
        const run = this.requireRun(plan.runId);
        if (run.status !== "awaiting_approval")
          throw new Error(
            "Wait for generation to finish before editing the preview.",
          );
        this.prepareRows(run, revised, true);
      }
    });
    return revised;
  }

  async approve(id: string, revision: number): Promise<Run> {
    const result = this.store.transaction(() => {
      const plan = this.requirePlan(id);
      if (plan.revision !== revision)
        throw new Error("The operation revision changed. Reload its preview.");
      if (plan.approvedRevision === revision && plan.runId)
        return this.requireRun(plan.runId);
      if (plan.status !== "draft" || plan.changes.length === 0)
        throw new Error(
          "This operation has no changes available for approval.",
        );
      let run = plan.runId ? this.requireRun(plan.runId) : undefined;
      if (run && run.status !== "awaiting_approval")
        throw new Error(
          "Wait for generation to finish before approving the preview.",
        );
      run = run
        ? {
            ...run,
            phase: "application",
            status: "queued",
            updatedAt: now(),
            error: undefined,
          }
        : {
            id: randomUUID(),
            sheetId: plan.sheetId,
            title: plan.title,
            phase: "application",
            status: "queued",
            operationId: plan.id,
            total: 0,
            processed: 0,
            succeeded: 0,
            failed: 0,
            createdAt: now(),
            updatedAt: now(),
          };
      this.store.saveOperation({
        ...plan,
        approvedRevision: revision,
        status: "approved",
        runId: run.id,
      });
      this.store.saveRun(run);
      if (run.sheetVersion === undefined) {
        run = { ...run, sheetVersion: plan.baseVersion };
        this.store.saveRun(run);
      }
      this.prepareRows(run, plan, false);
      return this.refreshProgress(run.id);
    });
    if (result.status === "queued") this.schedule(result.id);
    return result;
  }

  async startBatch(input: BatchConfig): Promise<Run> {
    if (this.closing)
      throw new Error(
        "The application is shutting down. Start the run after reopening it.",
      );
    const parsed = batchConfigSchema.parse(input);
    const sheet = await this.sheets.getSheet(parsed.sheetId);
    completeSheet(sheet);
    const columns = new Map(sheet.columns.map((column) => [column.id, column]));
    const rows = new Map(sheet.rows.map((row) => [row.id, row]));
    if (new Set(parsed.rowIds).size !== parsed.rowIds.length)
      throw new Error("Select each row only once.");
    if (new Set(parsed.sourceColumnIds).size !== parsed.sourceColumnIds.length)
      throw new Error("Select each source column only once.");
    for (const columnId of parsed.sourceColumnIds)
      if (!columns.has(columnId))
        throw new Error(
          "A source column no longer exists. Refresh the selection.",
        );
    const keys = parsed.targets.map(targetKey);
    if (new Set(keys).size !== keys.length)
      throw new Error("Select each output column only once.");
    const titles = new Set<string>();
    const targets: BatchConfig["targets"] = parsed.targets.map((target) => {
      if (target.columnId) {
        const column = columns.get(target.columnId);
        if (!column)
          throw new Error(
            "An output column no longer exists. Refresh the selection.",
          );
        editableColumn(column);
        if (
          !["TEXT_NUMBER", "CHECKBOX", "DATE", "PICKLIST"].includes(column.type)
        )
          throw new Error(
            "Choose a text, checkbox, date, or dropdown output column.",
          );
        return {
          ...target,
          title: column.title,
          type: this.batchType(column.type),
          options: column.options,
        };
      }
      if (
        titles.has(target.title) ||
        sheet.columns.some((column) => column.title === target.title)
      )
        throw new Error(
          "Give each new output column a distinct, unused title.",
        );
      titles.add(target.title);
      return target;
    });
    for (const rowId of parsed.rowIds)
      if (!rows.has(rowId))
        throw new Error(
          "A selected row no longer exists. Refresh the selection.",
        );
    const config: BatchConfig = {
      ...parsed,
      targets,
      rowIds: parsed.sample ? parsed.rowIds.slice(0, 5) : parsed.rowIds,
    };
    const run: Run = {
      id: randomUUID(),
      sheetId: sheet.sheetId,
      title: config.sample ? "Sample AI processing" : "Batch AI processing",
      phase: "generation",
      status: "queued",
      config,
      total: config.rowIds.length,
      processed: 0,
      succeeded: 0,
      failed: 0,
      createdAt: now(),
      updatedAt: now(),
    };
    const sourceCells = config.rowIds.flatMap((rowId) =>
      [
        ...new Set([
          ...config.sourceColumnIds,
          ...config.targets.flatMap((target) =>
            target.columnId ? [target.columnId] : [],
          ),
        ]),
      ].map((columnId) => ({
        rowId,
        cell: structuredClone(cellAt(rows.get(rowId), columnId)),
      })),
    );
    const plan: OperationPlan = {
      id: randomUUID(),
      sheetId: sheet.sheetId,
      runId: run.id,
      title: run.title,
      source: "batch",
      changes: [],
      sourceCells,
      baseVersion: sheet.version,
      createdAt: now(),
      revision: 1,
      status: "draft",
      approvedRevision: null,
    };
    run.operationId = plan.id;
    this.store.transaction(() => {
      this.store.saveOperation(plan);
      this.store.saveRun(run);
      for (const rowId of config.rowIds)
        this.store.saveRow({
          id: `${run.id}:row:${rowId}`,
          runId: run.id,
          rowId,
          status: "pending",
          changes: [],
          updatedAt: now(),
        });
    });
    this.schedule(run.id);
    return run;
  }

  pauseRun(id: string): Run {
    const run = this.requireRun(id);
    if (!["queued", "generating", "applying"].includes(run.status))
      throw new Error("Only an active run can be paused.");
    const paused = { ...run, status: "paused" as const, updatedAt: now() };
    this.drainingRuns.add(id);
    this.store.saveRun(paused);
    return paused;
  }
  resumeRun(id: string): Run {
    if (this.closing) throw new Error("The application is shutting down.");
    const run = this.requireRun(id);
    const retryGeneration =
      run.status === "awaiting_approval" &&
      run.phase === "generation" &&
      this.store.getRows(id).some((row) => row.status === "failed");
    if (
      !["paused", "partial", "failed"].includes(run.status) &&
      !retryGeneration
    )
      throw new Error("This run is not paused or awaiting a retry.");
    if (run.phase === "application") {
      const plan = this.requirePlan(run.operationId ?? "");
      if (plan.approvedRevision !== plan.revision)
        throw new Error("Approve the current preview before resuming.");
    } else {
      if (run.operationId) {
        const plan = this.requirePlan(run.operationId);
        this.store.saveOperation({
          ...plan,
          revision: plan.revision + 1,
          approvedRevision: null,
          status: "draft",
        });
      }
      for (const row of this.store.getRows(id))
        if (row.status === "failed")
          this.store.saveRow({
            ...row,
            status: "pending",
            error: undefined,
            updatedAt: now(),
          });
    }
    const queued = {
      ...run,
      status: "queued" as const,
      updatedAt: now(),
      error: undefined,
    };
    this.store.saveRun(queued);
    this.schedule(id);
    return queued;
  }
  cancelRun(id: string): Run {
    const run = this.requireRun(id);
    if (run.status === "completed")
      throw new Error("The run has already completed.");
    const cancelled = {
      ...run,
      status: "cancelled" as const,
      updatedAt: now(),
    };
    this.drainingRuns.add(id);
    this.store.saveRun(cancelled);
    if (run.operationId)
      this.store.saveOperation({
        ...this.requirePlan(run.operationId),
        status: "cancelled",
      });
    return cancelled;
  }
  async waitForIdle(): Promise<void> {
    while (this.tasks.size) await Promise.all([...this.tasks]);
  }
  async close(): Promise<void> {
    this.closing = true;
    for (const run of this.store.listRuns())
      if (["queued", "generating", "applying"].includes(run.status))
        this.pauseRun(run.id);
    await this.waitForIdle();
  }

  private requirePlan(id: string): OperationPlan {
    const plan = this.store.getOperation(id);
    if (!plan) throw new Error("Operation not found.");
    return plan;
  }
  private requireRun(id: string): Run {
    const run = this.store.getRun(id);
    if (!run) throw new Error("Run not found.");
    return run;
  }
  private batchType(type: string): BatchConfig["targets"][number]["type"] {
    if (
      type === "TEXT_NUMBER" ||
      type === "DATE" ||
      type === "CHECKBOX" ||
      type === "PICKLIST"
    )
      return type;
    throw new Error("Unsupported output column type.");
  }
  private normalize(
    sheet: SheetSnapshot,
    proposed: Change[],
    sources: OperationPlan["sourceCells"],
  ): Pick<OperationPlan, "changes" | "sourceCells"> {
    if (!writable.has(sheet.accessLevel))
      throw new Error("This sheet is read-only for the connected account.");
    if (!proposed.length) throw new Error("Propose at least one change.");
    const rows = new Map(sheet.rows.map((row) => [row.id, row]));
    const columns = new Map(sheet.columns.map((column) => [column.id, column]));
    const capture = new Map<string, OperationPlan["sourceCells"][number]>();
    for (const source of sources) {
      const row = rows.get(source.rowId);
      if (
        !row ||
        !columns.has(source.cell.columnId) ||
        !sameCell(source.cell, cellAt(row, source.cell.columnId))
      )
        throw new Conflict("A source value changed. Generate a new preview.");
      capture.set(
        cellKey(source.rowId, source.cell.columnId),
        structuredClone(source),
      );
    }
    const changes = proposed.map((change) => changeSchema.parse(change));
    const newColumns = changes.filter(
      (change): change is ColumnChange => change.kind === "addColumn",
    );
    const newTitles = new Set<string>();
    for (const change of newColumns) {
      if (
        columns.has(change.temporaryId) ||
        newTitles.has(change.title) ||
        sheet.columns.some((column) => column.title === change.title)
      )
        throw new Error("New columns need distinct IDs and unused titles.");
      columns.set(change.temporaryId, {
        id: change.temporaryId,
        title: change.title,
        type: change.type,
        options: change.options,
      });
      newTitles.add(change.title);
    }
    const deletedRows = new Set(
      changes.flatMap((change) =>
        change.kind === "deleteRow" ? [change.rowId] : [],
      ),
    );
    const deletedColumns = new Set(
      changes.flatMap((change) =>
        change.kind === "deleteColumn" ? [change.columnId] : [],
      ),
    );
    if (
      deletedRows.size !==
        changes.filter((change) => change.kind === "deleteRow").length ||
      deletedColumns.size !==
        changes.filter((change) => change.kind === "deleteColumn").length
    )
      throw new Error(
        "Each row or column can be deleted only once in a preview.",
      );
    if (newColumns.some((column) => deletedColumns.has(column.temporaryId)))
      throw new Error(
        "Do not create and delete the same column in one preview.",
      );
    const targets = new Set<string>();
    const record = (rowId: string, columnId: string) =>
      capture.set(cellKey(rowId, columnId), {
        rowId,
        cell: structuredClone(cellAt(rows.get(rowId), columnId)),
      });
    const normalized = changes.map((change): Change => {
      if (change.kind === "updateCell") {
        const row = rows.get(change.rowId),
          column = columns.get(change.columnId);
        if (!row || !column)
          throw new Error("A selected row or column no longer exists.");
        if (row.locked || cellAt(row, change.columnId).formula)
          throw new Error("A selected row or cell is locked or calculated.");
        if (deletedRows.has(row.id) || deletedColumns.has(column.id))
          throw new Error(
            "Do not update a row or column that this preview also deletes.",
          );
        editableColumn(column);
        validateValue(column, change.after);
        const key = cellKey(row.id, column.id);
        if (targets.has(key))
          throw new Error("Each cell can appear only once in a preview.");
        targets.add(key);
        if (
          !newColumns.some((candidate) => candidate.temporaryId === column.id)
        )
          record(row.id, column.id);
        return { ...change, before: cellAt(row, column.id).value };
      }
      if (change.kind === "addRow") {
        for (const [columnId, value] of Object.entries(change.cells)) {
          const column = columns.get(columnId);
          if (!column || deletedColumns.has(columnId))
            throw new Error(
              "An added row references a missing or deleted column.",
            );
          editableColumn(column);
          validateValue(column, value);
        }
        return change;
      }
      if (change.kind === "deleteRow") {
        const row = rows.get(change.rowId);
        if (!row || row.locked)
          throw new Error("The row is missing or locked.");
        for (const columnId of Object.keys(row.cells)) record(row.id, columnId);
        return { ...change, before: structuredClone(row) };
      }
      if (change.kind === "deleteColumn") {
        const column = columns.get(change.columnId);
        if (!column || column.primary)
          throw new Error("The column is missing or is the primary column.");
        editableColumn(column);
        for (const row of sheet.rows) record(row.id, column.id);
        return { ...change, before: structuredClone(column) };
      }
      return change;
    });
    return { changes: normalized, sourceCells: [...capture.values()] };
  }

  private schedule(id: string): void {
    if (this.activeRuns.has(id)) return;
    const run = this.requireRun(id);
    this.activeRuns.add(id);
    const predecessor = this.sheetTails.get(run.sheetId) ?? Promise.resolve();
    const task = predecessor
      .then(async () => {
        if (!this.isRunning(id)) return;
        try {
          if (this.requireRun(id).phase === "generation")
            await this.generate(id);
          else await this.apply(id);
        } catch {
          const latest = this.requireRun(id);
          if (
            !this.drainingRuns.has(id) &&
            !["paused", "cancelled"].includes(latest.status)
          ) {
            this.store.saveRun({
              ...latest,
              status: "failed",
              updatedAt: now(),
              error:
                "Processing failed. Check connection diagnostics, then resume to retry.",
            });
            if (latest.phase === "application" && latest.operationId)
              this.store.saveOperation({
                ...this.requirePlan(latest.operationId),
                status: "failed",
              });
          }
        }
      })
      .finally(() => {
        this.tasks.delete(task);
        this.activeRuns.delete(id);
        this.drainingRuns.delete(id);
        if (this.sheetTails.get(run.sheetId) === task)
          this.sheetTails.delete(run.sheetId);
        if (!this.closing && this.requireRun(id).status === "queued")
          this.schedule(id);
      });
    this.sheetTails.set(run.sheetId, task);
    this.tasks.add(task);
  }
  private isRunning(id: string): boolean {
    return (
      !this.closing &&
      !this.drainingRuns.has(id) &&
      ["queued", "generating", "applying"].includes(this.requireRun(id).status)
    );
  }
  private async withModel<T>(work: () => Promise<T>): Promise<T> {
    if (this.activeModels >= this.concurrency)
      await new Promise<void>((resolve) => this.modelWaiters.push(resolve));
    else this.activeModels++;
    try {
      return await work();
    } finally {
      const waiter = this.modelWaiters.shift();
      if (waiter) waiter();
      else this.activeModels--;
    }
  }
  private async generate(id: string): Promise<void> {
    const run = this.requireRun(id),
      config = run.config;
    if (!config || !run.operationId)
      throw new Error("Missing batch configuration.");
    const plan = this.requirePlan(run.operationId);
    const sheet = await this.sheets.getSheet(run.sheetId);
    completeSheet(sheet);
    if (!this.isRunning(id)) return;
    const columns = new Map(sheet.columns.map((column) => [column.id, column]));
    const original = new Map(
      plan.sourceCells.map((source) => [
        cellKey(source.rowId, source.cell.columnId),
        source.cell,
      ]),
    );
    this.store.saveRun({
      ...run,
      status: "generating",
      updatedAt: now(),
      error: undefined,
    });
    const pending = this.store
      .getRows(id)
      .filter((row) => row.status === "pending" || row.status === "failed");
    let next = 0,
      completed = 0;
    const worker = async () => {
      while (next < pending.length && this.isRunning(id)) {
        const row = pending[next++];
        const targets = config.targets
          .map((target, index) => ({
            ...target,
            key: targetKey(target, index),
          }))
          .filter(
            (target) =>
              config.overwrite ||
              !target.columnId ||
              emptyValue(
                original.get(cellKey(row.rowId, target.columnId))?.value,
              ),
          );
        if (!targets.length)
          this.store.saveRow({ ...row, status: "skipped", updatedAt: now() });
        else {
          try {
            const values = await this.withModel(async () => {
              if (!this.isRunning(id)) return undefined;
              const sources = Object.fromEntries(
                config.sourceColumnIds.map((columnId) => {
                  const cell = original.get(cellKey(row.rowId, columnId));
                  const value =
                    cell?.objectValue !== undefined
                      ? JSON.stringify({
                          value: cell.value,
                          displayValue: cell.displayValue,
                          objectValue: cell.objectValue,
                        })
                      : (cell?.value ?? cell?.displayValue ?? null);
                  return [
                    `${columns.get(columnId)?.title ?? columnId} [${columnId}]`,
                    value,
                  ];
                }),
              );
              return this.model.generate({
                prompt: config.prompt,
                sources,
                targets,
              });
            });
            if (!values) continue;
            const changes: Change[] = targets
              .map((target): UpdateChange => {
                if (!(target.key in values))
                  throw new Error("A requested output is missing.");
                const value = values[target.key];
                validateValue(target, value);
                changeSchema.parse({
                  kind: "updateCell",
                  rowId: row.rowId,
                  columnId: target.key,
                  before: null,
                  after: value,
                });
                return {
                  kind: "updateCell",
                  rowId: row.rowId,
                  columnId: target.key,
                  before:
                    original.get(cellKey(row.rowId, target.key))?.value ?? null,
                  after: value,
                };
              })
              .filter(
                (change) =>
                  change.kind !== "updateCell" ||
                  !equal(change.before, change.after),
              );
            this.store.saveRow({
              ...row,
              status: changes.length ? "generated" : "skipped",
              changes,
              error: undefined,
              updatedAt: now(),
            });
          } catch {
            this.store.saveRow({
              ...row,
              status: "failed",
              error:
                "Generation failed or returned an invalid value. Resume to retry this row.",
              updatedAt: now(),
            });
          }
        }
        completed++;
        if (completed % 50 === 0) this.refreshProgress(id);
      }
    };
    await Promise.all(Array.from({ length: this.concurrency }, worker));
    this.refreshProgress(id);
    if (!this.isRunning(id)) return;
    const results = this.store.getRows(id);
    const changes = results
      .filter((row) => row.status === "generated")
      .flatMap((row) => row.changes);
    const usedColumns = new Set(
      changes.flatMap((change) =>
        change.kind === "updateCell" ? [change.columnId] : [],
      ),
    );
    const additions: Change[] = config.targets.flatMap((target, index) =>
      !target.columnId && usedColumns.has(targetKey(target, index))
        ? [
            {
              kind: "addColumn" as const,
              temporaryId: targetKey(target, index),
              title: target.title,
              type: target.type,
              options: target.options,
            },
          ]
        : [],
    );
    this.store.saveOperation({
      ...this.requirePlan(plan.id),
      changes: [...additions, ...changes],
      status: "draft",
      approvedRevision: null,
    });
    const latest = this.requireRun(id);
    this.store.saveRun({
      ...latest,
      status: changes.length
        ? "awaiting_approval"
        : results.some((row) => row.status === "failed")
          ? "failed"
          : "completed",
      updatedAt: now(),
    });
  }

  private prepareRows(run: Run, plan: OperationPlan, reset: boolean): void {
    const grouped = new Map<string, Change[]>();
    plan.changes.forEach((change, index) => {
      const key =
        change.kind === "updateCell"
          ? `row:${change.rowId}`
          : `change:${index}`;
      grouped.set(key, [...(grouped.get(key) ?? []), change]);
    });
    const existing = new Map(
      this.store.getRows(run.id).map((row) => [row.id, row]),
    );
    for (const [key, changes] of grouped) {
      const id = `${run.id}:${key}`,
        old = existing.get(id);
      const rowId =
        changes[0].kind === "updateCell"
          ? changes[0].rowId
          : changes[0].kind === "deleteRow"
            ? changes[0].rowId
            : key;
      this.store.saveRow({
        id,
        runId: run.id,
        rowId,
        status: reset || !old ? "generated" : old.status,
        changes,
        updatedAt: now(),
      });
      existing.delete(id);
    }
    if (reset)
      for (const old of existing.values())
        this.store.saveRow({
          ...old,
          changes: [],
          status: "skipped",
          error: undefined,
          updatedAt: now(),
        });
  }
  private refreshProgress(id: string): Run {
    const run = this.requireRun(id),
      rows = this.store.getRows(id);
    const successful = new Set<RowResult["status"]>(
      run.phase === "generation"
        ? ["generated", "skipped"]
        : ["applied", "skipped"],
    );
    const succeeded = rows.filter((row) => successful.has(row.status)).length;
    const failed = rows.filter((row) =>
      ["failed", "conflict", "unknown"].includes(row.status),
    ).length;
    const updated = {
      ...run,
      total: rows.length,
      succeeded,
      failed,
      processed: succeeded + failed,
      updatedAt: now(),
    };
    this.store.saveRun(updated);
    return updated;
  }
  private async apply(id: string): Promise<void> {
    let run = this.requireRun(id);
    const plan = this.requirePlan(run.operationId ?? "");
    if (plan.approvedRevision !== plan.revision)
      throw new Error("The approved revision no longer matches.");
    this.store.saveOperation({ ...plan, status: "applying" });
    this.store.saveRun({
      ...run,
      status: "applying",
      error: undefined,
      updatedAt: now(),
    });
    const results = this.store.getRows(id);
    const mappings = new Map<string, string>();
    for (const row of results)
      if (row.status === "applied") {
        const originalIndex = Number(row.id.split(":change:")[1]);
        const originalChange = plan.changes[originalIndex];
        const actual = row.changes[0];
        if (
          originalChange?.kind === "addColumn" &&
          actual?.kind === "addColumn"
        )
          mappings.set(originalChange.temporaryId, actual.temporaryId);
      }
    const structural = results.filter(
      (row) => row.changes[0]?.kind !== "updateCell",
    );
    structural.sort(
      (a, b) =>
        Number(b.changes[0]?.kind === "addColumn") -
        Number(a.changes[0]?.kind === "addColumn"),
    );
    for (const row of structural) {
      if (!this.isRunning(id)) break;
      if (
        row.status === "applied" ||
        row.status === "skipped" ||
        row.status === "conflict"
      )
        continue;
      await this.applyStructural(run, plan, row, mappings);
      this.refreshProgress(id);
    }
    const updates = results.filter(
      (row) =>
        row.changes[0]?.kind === "updateCell" &&
        !["applied", "skipped", "conflict"].includes(row.status),
    );
    const appliedDeletes = new Set(
      this.store
        .getRows(id)
        .filter((row) => row.status === "applied")
        .flatMap((row) =>
          row.changes.flatMap((change) =>
            change.kind === "deleteColumn" ? [change.columnId] : [],
          ),
        ),
    );
    const sourceIndex = new Map<string, OperationPlan["sourceCells"]>();
    for (const source of plan.sourceCells) {
      if (appliedDeletes.has(source.cell.columnId)) continue;
      sourceIndex.set(source.rowId, [
        ...(sourceIndex.get(source.rowId) ?? []),
        source,
      ]);
    }
    for (
      let offset = 0;
      offset < updates.length && this.isRunning(id);
      offset += 100
    ) {
      const batch = updates.slice(offset, offset + 100);
      await this.applyUpdates(run, batch, mappings, sourceIndex, plan);
      this.refreshProgress(id);
    }
    run = this.refreshProgress(id);
    if (!this.isRunning(id)) return;
    const incomplete = this.store
      .getRows(id)
      .some((row) => !terminalRows.has(row.status));
    const status =
      run.failed || incomplete
        ? run.succeeded
          ? "partial"
          : "failed"
        : "completed";
    this.store.saveRun({ ...run, status, updatedAt: now() });
    this.store.saveOperation({ ...this.requirePlan(plan.id), status });
  }
  private resolveChanges(
    row: RowResult,
    mappings: Map<string, string>,
  ): UpdateChange[] {
    return row.changes.map((change) => {
      if (change.kind !== "updateCell")
        throw new Error("Expected cell updates.");
      if (change.columnId.startsWith("new:") && !mappings.has(change.columnId))
        throw new Conflict(
          "The new output column was not created. Resolve its result before continuing.",
        );
      return {
        ...change,
        columnId: mappings.get(change.columnId) ?? change.columnId,
      };
    });
  }
  private checkReadVersion(
    run: Run,
    sheet: SheetSnapshot,
    plan: OperationPlan,
  ): void {
    if (plan.source !== "chat") return;
    const current = this.requireRun(run.id);
    if (
      plan.source === "chat" &&
      sheet.version !== (current.sheetVersion ?? plan.baseVersion)
    )
      throw new Conflict(
        "The sheet changed after this chat preview was prepared. Ask again to use current data.",
      );
  }
  private recordVerifiedVersion(run: Run, sheet: SheetSnapshot): void {
    this.store.saveRun({
      ...this.requireRun(run.id),
      sheetVersion: sheet.version,
    });
  }
  private async readRows(
    sheetId: string,
    rowIds: string[],
  ): Promise<SheetSnapshot> {
    if (!this.sheets.getRows) {
      const sheet = await this.sheets.getSheet(sheetId);
      completeSheet(sheet);
      return sheet;
    }
    const sheet = await this.sheets.getRows(sheetId, rowIds);
    const received = new Set(sheet.rows.map((row) => row.id));
    if (
      sheet.sheetId !== sheetId ||
      received.size !== sheet.rows.length ||
      [...received].some((id) => !rowIds.includes(id))
    )
      throw new Error("The requested row coverage could not be verified.");
    return sheet;
  }
  private async applyUpdates(
    run: Run,
    batch: RowResult[],
    mappings: Map<string, string>,
    sourceIndex: Map<string, OperationPlan["sourceCells"]>,
    plan: OperationPlan,
  ): Promise<void> {
    const sheet = await this.readRows(
      run.sheetId,
      batch.map((row) => row.rowId),
    );
    if (!this.isRunning(run.id)) return;
    const rows = new Map(sheet.rows.map((row) => [row.id, row]));
    const columns = new Map(sheet.columns.map((column) => [column.id, column]));
    const ready: { row: RowResult; changes: UpdateChange[] }[] = [];
    for (const result of batch) {
      try {
        const changes = this.resolveChanges(result, mappings),
          row = rows.get(result.rowId);
        if (!row) throw new Conflict("The target row no longer exists.");
        const alreadyApplied = changes.every((change) =>
          equal(cellAt(row, change.columnId).value, change.after),
        );
        if (["applying", "unknown"].includes(result.status) && alreadyApplied) {
          this.store.saveRow({
            ...result,
            status: "applied",
            error: undefined,
            updatedAt: now(),
          });
          continue;
        }
        this.checkReadVersion(run, sheet, plan);
        if (!writable.has(sheet.accessLevel) || row.locked)
          throw new Conflict("The row is no longer editable.");
        for (const source of sourceIndex.get(result.rowId) ?? [])
          if (!sameCell(source.cell, cellAt(row, source.cell.columnId)))
            throw new Conflict(
              "An input or target value changed after preview. Create a new preview.",
            );
        for (const change of changes) {
          const column = columns.get(change.columnId);
          if (!column || !equal(cellAt(row, column.id).value, change.before))
            throw new Conflict(
              "A target changed after preview. Create a new preview.",
            );
          editableColumn(column);
          validateValue(column, change.after);
          if (cellAt(row, column.id).formula)
            throw new Conflict("A target cell is now calculated.");
        }
        this.store.saveRow({
          ...result,
          status: "applying",
          error: undefined,
          updatedAt: now(),
        });
        ready.push({ row: result, changes });
      } catch (error) {
        this.store.saveRow({
          ...result,
          status: "conflict",
          error:
            error instanceof Conflict
              ? error.message
              : "The target is no longer compatible with the preview.",
          updatedAt: now(),
        });
      }
    }
    if (!ready.length) return;
    let writeFailed = false;
    try {
      await this.sheets.updateRows(
        run.sheetId,
        ready.map(({ row, changes }) => ({
          id: row.rowId,
          cells: changes.map((change) => ({
            columnId: change.columnId,
            value: change.after,
          })),
        })),
      );
    } catch {
      writeFailed = true;
    }
    let verified: SheetSnapshot;
    try {
      verified = await this.readRows(
        run.sheetId,
        ready.map(({ row }) => row.rowId),
      );
    } catch {
      for (const { row } of ready)
        this.store.saveRow({
          ...row,
          status: "unknown",
          error:
            "The write could not be verified. Resume to reconcile it before retrying.",
          updatedAt: now(),
        });
      return;
    }
    const actualRows = new Map(verified.rows.map((row) => [row.id, row]));
    let allApplied = true;
    for (const { row, changes } of ready) {
      const actual = actualRows.get(row.rowId);
      const applied =
        !!actual &&
        changes.every((change) =>
          equal(cellAt(actual, change.columnId).value, change.after),
        );
      allApplied &&= applied;
      this.store.saveRow({
        ...row,
        status: applied ? "applied" : writeFailed ? "unknown" : "conflict",
        error: applied
          ? undefined
          : "The write was not verified. Resume to reconcile, or create a new preview for conflicting values.",
        updatedAt: now(),
      });
    }
    if (allApplied) this.recordVerifiedVersion(run, verified);
  }

  private async applyStructural(
    run: Run,
    plan: OperationPlan,
    result: RowResult,
    mappings: Map<string, string>,
  ): Promise<void> {
    const index = Number(result.id.split(":change:")[1]);
    const originalChange = plan.changes[index];
    const change = originalChange ?? result.changes[0];
    if (!change || change.kind === "updateCell") return;
    const sheet = await this.sheets.getSheet(run.sheetId);
    completeSheet(sheet);
    if (!this.isRunning(run.id)) return;
    const recovering =
      result.status === "applying" || result.status === "unknown";
    if (recovering) {
      if (
        (change.kind === "deleteRow" &&
          !sheet.rows.some((row) => row.id === change.rowId)) ||
        (change.kind === "deleteColumn" &&
          !sheet.columns.some((column) => column.id === change.columnId))
      ) {
        this.store.saveRow({
          ...result,
          status: "applied",
          error: undefined,
          updatedAt: now(),
        });
        return;
      }
      if (change.kind === "addRow") {
        const knownRow = !result.rowId.startsWith("change:")
          ? sheet.rows.find((row) => row.id === result.rowId)
          : undefined;
        if (
          knownRow &&
          Object.entries(change.cells).every(([columnId, value]) =>
            equal(
              cellAt(knownRow, mappings.get(columnId) ?? columnId).value,
              value,
            ),
          )
        ) {
          this.store.saveRow({
            ...result,
            status: "applied",
            error: undefined,
            updatedAt: now(),
          });
          return;
        }
      }
      if (change.kind === "addColumn") {
        const savedChange = result.changes[0];
        const savedId =
          savedChange?.kind === "addColumn" &&
          savedChange.temporaryId !== change.temporaryId
            ? savedChange.temporaryId
            : undefined;
        if (
          savedId &&
          sheet.columns.some(
            (column) =>
              column.id === savedId &&
              column.title === change.title &&
              column.type === change.type,
          )
        ) {
          mappings.set(change.temporaryId, savedId);
          this.store.saveRow({
            ...result,
            status: "applied",
            error: undefined,
            updatedAt: now(),
          });
          return;
        }
      }
      if (change.kind === "addRow" || change.kind === "addColumn") {
        this.store.saveRow({
          ...result,
          status: "unknown",
          error:
            "Creation was interrupted. Inspect Smartsheet and create a new preview; this action will not be replayed.",
          updatedAt: now(),
        });
        return;
      }
    }
    let actualId: string | undefined;
    try {
      this.checkReadVersion(run, sheet, plan);
      if (!writable.has(sheet.accessLevel))
        throw new Conflict("The sheet is now read-only.");
      const completed = this.store
        .getRows(run.id)
        .filter((row) => row.status === "applied");
      const deletedColumns = new Set(
        completed.flatMap((row) =>
          row.changes.flatMap((item) =>
            item.kind === "deleteColumn" ? [item.columnId] : [],
          ),
        ),
      );
      if (change.kind === "deleteRow") {
        const row = sheet.rows.find((row) => row.id === change.rowId);
        const expected = {
          ...change.before,
          cells: Object.fromEntries(
            Object.entries(change.before.cells).filter(
              ([columnId]) => !deletedColumns.has(columnId),
            ),
          ),
        };
        if (row?.locked || !rowUnchanged(expected, row))
          throw new Conflict(
            "The row changed after preview. Create a new preview.",
          );
      }
      if (change.kind === "deleteColumn") {
        const column = sheet.columns.find(
          (column) => column.id === change.columnId,
        );
        if (!column || !equal(column, change.before))
          throw new Conflict("The column changed after preview.");
        const rows = new Map(sheet.rows.map((row) => [row.id, row]));
        const deletedRows = new Set(
          completed.flatMap((row) =>
            row.changes.flatMap((item) =>
              item.kind === "deleteRow" ? [item.rowId] : [],
            ),
          ),
        );
        const addedRows = new Set(
          completed
            .filter((row) => row.changes[0]?.kind === "addRow")
            .map((row) => row.rowId),
        );
        const sources = plan.sourceCells.filter(
          (source) =>
            source.cell.columnId === change.columnId &&
            !deletedRows.has(source.rowId),
        );
        if (
          sources.length !==
            sheet.rows.filter((row) => !addedRows.has(row.id)).length ||
          sources.some((source) => !rows.has(source.rowId))
        )
          throw new Conflict(
            "The rows affected by this column deletion changed after preview.",
          );
        for (const source of sources)
          if (
            !sameCell(
              source.cell,
              cellAt(rows.get(source.rowId), change.columnId),
            )
          )
            throw new Conflict("A column value changed after preview.");
      }
      if (
        change.kind === "addColumn" &&
        sheet.columns.some((column) => column.title === change.title)
      )
        throw new Conflict(
          "A column with this title now exists. Create a new preview.",
        );
      this.store.saveRow({
        ...result,
        status: "applying",
        error: undefined,
        updatedAt: now(),
      });
      if (change.kind === "addColumn") {
        actualId = await this.sheets.addColumn(run.sheetId, {
          title: change.title,
          type: change.type,
          options: change.options,
        });
        this.store.saveRow({
          ...result,
          changes: [{ ...change, temporaryId: actualId }],
          status: "applying",
          updatedAt: now(),
        });
      } else if (change.kind === "addRow") {
        const columns = new Map(
          sheet.columns.map((column) => [column.id, column]),
        );
        const cells = Object.entries(change.cells).map(([columnId, value]) => ({
          columnId: mappings.get(columnId) ?? columnId,
          value,
        }));
        for (const cell of cells) {
          const column = columns.get(cell.columnId);
          if (!column)
            throw new Conflict("An added row references a missing column.");
          editableColumn(column);
          validateValue(column, cell.value);
        }
        actualId = await this.sheets.addRow(run.sheetId, cells);
        this.store.saveRow({
          ...result,
          rowId: actualId,
          status: "applying",
          updatedAt: now(),
        });
      } else if (change.kind === "deleteRow")
        await this.sheets.deleteRow(run.sheetId, change.rowId);
      else await this.sheets.deleteColumn(run.sheetId, change.columnId);
    } catch (error) {
      if (error instanceof Conflict) {
        this.store.saveRow({
          ...result,
          status: "conflict",
          error: error.message,
          updatedAt: now(),
        });
        return;
      }
      // A failed response is not proof that a provider did not apply the mutation.
    }
    try {
      const verified = await this.sheets.getSheet(run.sheetId);
      completeSheet(verified);
      let applied = false;
      if (change.kind === "addColumn")
        applied =
          !!actualId &&
          verified.columns.some(
            (column) =>
              column.id === actualId &&
              column.title === change.title &&
              column.type === change.type,
          );
      else if (change.kind === "addRow") {
        const row = verified.rows.find((row) => row.id === actualId);
        applied =
          !!row &&
          Object.entries(change.cells).every(([columnId, value]) =>
            equal(cellAt(row, mappings.get(columnId) ?? columnId).value, value),
          );
      } else if (change.kind === "deleteRow")
        applied = !verified.rows.some((row) => row.id === change.rowId);
      else
        applied = !verified.columns.some(
          (column) => column.id === change.columnId,
        );
      const stored =
        this.store.getRows(run.id).find((row) => row.id === result.id) ??
        result;
      this.store.saveRow({
        ...stored,
        status: applied ? "applied" : "unknown",
        error: applied
          ? undefined
          : "This action could not be verified and will not be blindly replayed.",
        updatedAt: now(),
      });
      if (applied && change.kind === "addColumn" && actualId)
        mappings.set(change.temporaryId, actualId);
      if (applied) this.recordVerifiedVersion(run, verified);
    } catch {
      const stored =
        this.store.getRows(run.id).find((row) => row.id === result.id) ??
        result;
      this.store.saveRow({
        ...stored,
        status: "unknown",
        error: "Verification failed. Resume to reconcile this action.",
        updatedAt: now(),
      });
    }
  }
}
