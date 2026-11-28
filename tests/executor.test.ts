import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Executor } from "../server/local/executor.js";
import { Store } from "../server/local/store.js";
import { MemorySheets, MemoryModel, update } from "./executor-fixture.js";
import type { GenerationInput } from "../server/local/ports.js";

const stores: Store[] = [];
const directories: string[] = [];
const make = (count = 2) => {
  const store = new Store(":memory:");
  stores.push(store);
  const sheets = new MemorySheets(count);
  const model = new MemoryModel();
  return { store, sheets, model, executor: new Executor(store, sheets, model) };
};
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
describe("reviewed execution", () => {
  it("preserves an external target-only edit without issuing a write", async () => {
    const { executor, sheets, store } = make();
    const plan = await executor.createPlan({
      sheetId: "123",
      title: "Batch proposal",
      source: "batch",
      changes: [update()],
    });
    sheets.snapshot.rows[0].cells.output.value = "External target";
    const run = await executor.approve(plan.id, plan.revision);
    await executor.waitForIdle();
    expect(sheets.writes).toBe(0);
    expect(store.getRows(run.id)[0].status).toBe("conflict");
    expect(sheets.snapshot.rows[0].cells.output.value).toBe("External target");
  });
  it("serializes approved runs on the same sheet and conflicts the stale second target", async () => {
    const { executor, sheets, store } = make();
    const first = await executor.createPlan({
      sheetId: "123",
      title: "First",
      source: "batch",
      changes: [update("First")],
    });
    const second = await executor.createPlan({
      sheetId: "123",
      title: "Second",
      source: "batch",
      changes: [update("Second")],
    });
    let release = () => {};
    let announce = () => {};
    const entered = new Promise<void>((resolve) => {
      announce = resolve;
    });
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const write = sheets.updateRows.bind(sheets);
    let calls = 0;
    sheets.updateRows = async (id, rows) => {
      calls++;
      announce();
      await blocked;
      return write(id, rows);
    };
    await executor.approve(first.id, first.revision);
    await entered;
    const next = await executor.approve(second.id, second.revision);
    expect(calls).toBe(1);
    expect(store.getRun(next.id)?.status).toBe("queued");
    release();
    await executor.waitForIdle();
    expect(calls).toBe(1);
    expect(store.getRows(next.id)[0].status).toBe("conflict");
    expect(sheets.snapshot.rows[0].cells.output.value).toBe("First");
  });
  it("keeps whole-query chat decisions version-bound when unrelated cells change", async () => {
    const { executor, sheets } = make();
    const plan = await executor.createPlan({
      sheetId: "123",
      title: "Query-derived update",
      source: "chat",
      expectedVersion: 1,
      changes: [update()],
    });
    sheets.snapshot.rows[1].cells.input.value = "Unrelated external edit";
    sheets.snapshot.version++;
    await expect(
      executor.revisePlan(plan.id, plan.revision, "Rename", plan.changes),
    ).rejects.toThrow(/changed/i);
    await executor.approve(plan.id, plan.revision);
    await executor.waitForIdle();
    expect(sheets.writes).toBe(0);
  });
  it("drains a paused generation pass before retrying failures without restoring its stale revision", async () => {
    const { store, sheets } = make(3);
    let release = () => {};
    let announce = () => {};
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      announce = resolve;
    });
    let calls = 0;
    const model = new MemoryModel();
    model.generate = async (input: GenerationInput) => {
      calls++;
      if (calls === 1) throw new Error("Transient generation failure");
      if (calls === 2) {
        announce();
        await pending;
      }
      return Object.fromEntries(
        input.targets.map((target) => [target.key, "Generated"]),
      );
    };
    const executor = new Executor(store, sheets, model, { concurrency: 1 });
    const run = await executor.startBatch({
      sheetId: "123",
      sourceColumnIds: ["input"],
      targets: [{ columnId: "output", title: "Output", type: "TEXT_NUMBER" }],
      rowIds: ["1", "2", "3"],
      prompt: "Generate",
      overwrite: false,
      sample: false,
    });
    await started;
    executor.pauseRun(run.id);
    executor.resumeRun(run.id);
    release();
    await executor.waitForIdle();
    const current = store.getRun(run.id);
    const plan = current?.operationId
      ? store.getOperation(current.operationId)
      : undefined;
    expect(plan?.revision).toBe(2);
    expect(current?.status).toBe("awaiting_approval");
    expect(
      store.getRows(run.id).every((row) => row.status === "generated"),
    ).toBe(true);
    expect(calls).toBe(4);
  });
  it("does not write before approval and requires the exact revision", async () => {
    const { executor, sheets, store } = make();
    const plan = await executor.createPlan({
      sheetId: "123",
      title: "Reviewed update",
      source: "chat",
      changes: [update()],
    });
    expect(sheets.writes).toBe(0);
    const revised = await executor.revisePlan(
      plan.id,
      plan.revision,
      "Edited",
      [update("Edited")],
    );
    await expect(executor.approve(plan.id, plan.revision)).rejects.toThrow(
      /revision/i,
    );
    const run = await executor.approve(revised.id, revised.revision);
    const duplicate = await executor.approve(revised.id, revised.revision);
    expect(duplicate.id).toBe(run.id);
    await executor.waitForIdle();
    expect(store.getRun(run.id)?.status).toBe("completed");
    expect(sheets.snapshot.rows[0].cells.output.value).toBe("Edited");
    expect(sheets.writes).toBe(1);
  });
  it("reports external target and source changes without overwriting them", async () => {
    const { executor, sheets, store } = make();
    const plan = await executor.createPlan({
      sheetId: "123",
      title: "Update",
      source: "chat",
      changes: [update()],
      sourceCells: [{ rowId: "1", cell: sheets.snapshot.rows[0].cells.input }],
    });
    sheets.snapshot.rows[0].cells.input.value = "External edit";
    const run = await executor.approve(plan.id, plan.revision);
    await executor.waitForIdle();
    expect(sheets.writes).toBe(0);
    expect(store.getRows(run.id)[0].status).toBe("conflict");
  });
  it("verifies an update that succeeded before a timeout without replaying it", async () => {
    const { executor, sheets, store } = make();
    sheets.failAfterWrite = true;
    const plan = await executor.createPlan({
      sheetId: "123",
      title: "Update",
      source: "chat",
      changes: [update()],
    });
    const run = await executor.approve(plan.id, plan.revision);
    await executor.waitForIdle();
    expect(store.getRun(run.id)?.status).toBe("completed");
    expect(sheets.writes).toBe(1);
  });
  it("persists an interrupted write and reconciles it after restart", async () => {
    const directory = mkdtempSync(join(tmpdir(), "chatsheet-executor-"));
    directories.push(directory);
    const filename = join(directory, "state.sqlite");
    let store = new Store(filename);
    const sheets = new MemorySheets();
    let executor = new Executor(store, sheets, new MemoryModel());
    const plan = await executor.createPlan({
      sheetId: "123",
      title: "Update",
      source: "chat",
      changes: [update()],
    });
    const runId = "recovered-run";
    const now = new Date().toISOString();
    store.saveOperation({
      ...plan,
      status: "applying",
      approvedRevision: plan.revision,
      runId,
    });
    store.saveRun({
      id: runId,
      sheetId: "123",
      title: "Update",
      phase: "application",
      status: "applying",
      operationId: plan.id,
      total: 1,
      processed: 0,
      succeeded: 0,
      failed: 0,
      createdAt: now,
      updatedAt: now,
    });
    store.saveRow({
      id: `${runId}:row:1`,
      runId,
      rowId: "1",
      status: "applying",
      changes: [update()],
      updatedAt: now,
    });
    await sheets.updateRows("123", [
      { id: "1", cells: [{ columnId: "output", value: "Done" }] },
    ]);
    store.close();
    store = new Store(filename);
    stores.push(store);
    executor = new Executor(store, sheets, new MemoryModel());
    expect(store.getRun(runId)?.status).toBe("paused");
    executor.resumeRun(runId);
    await executor.waitForIdle();
    expect(store.getRun(runId)?.status).toBe("completed");
    expect(sheets.writes).toBe(1);
  });
  it("generates a complete preview before writing and keeps the run ID", async () => {
    const { executor, sheets, store, model } = make(5);
    const run = await executor.startBatch({
      sheetId: "123",
      sourceColumnIds: ["input"],
      targets: [{ columnId: "output", title: "Output", type: "TEXT_NUMBER" }],
      rowIds: ["1", "2", "3", "4", "5"],
      prompt: "Summarize",
      overwrite: false,
      sample: false,
    });
    await executor.waitForIdle();
    expect(sheets.writes).toBe(0);
    expect(model.calls).toBe(5);
    expect(model.maximumActive).toBeLessThanOrEqual(3);
    const generated = store.getRun(run.id);
    expect(generated?.status).toBe("awaiting_approval");
    const plan = store.getOperation(generated!.operationId!);
    expect(plan?.changes).toHaveLength(5);
    const applied = await executor.approve(plan!.id, plan!.revision);
    expect(applied.id).toBe(run.id);
    await executor.waitForIdle();
    expect(store.getRows(run.id).every((row) => row.status === "applied")).toBe(
      true,
    );
  });
  it("creates a new output column once and resolves its ID for approved row results", async () => {
    const { executor, sheets, store } = make(2);
    const run = await executor.startBatch({
      sheetId: "123",
      sourceColumnIds: ["input"],
      targets: [{ title: "Summary", type: "TEXT_NUMBER" }],
      rowIds: ["1", "2"],
      prompt: "Summarize",
      overwrite: false,
      sample: false,
    });
    await executor.waitForIdle();
    const plan = store.getOperation(store.getRun(run.id)!.operationId!)!;
    expect(
      sheets.snapshot.columns.some((column) => column.title === "Summary"),
    ).toBe(false);
    await executor.approve(plan.id, plan.revision);
    await executor.waitForIdle();
    const column = sheets.snapshot.columns.find(
      (column) => column.title === "Summary",
    );
    expect(column).toBeDefined();
    expect(
      sheets.snapshot.rows.every(
        (row) => typeof row.cells[column!.id]?.value === "string",
      ),
    ).toBe(true);
    expect(store.getRun(run.id)?.status).toBe("completed");
    expect(sheets.writes).toBe(2);
  });
  it("never blindly replays a row creation with an unknown response", async () => {
    const { executor, sheets, store } = make();
    const original = sheets.addRow.bind(sheets);
    sheets.addRow = async (...args) => {
      await original(...args);
      throw new Error("Response lost");
    };
    const plan = await executor.createPlan({
      sheetId: "123",
      title: "Add row",
      source: "chat",
      changes: [{ kind: "addRow", cells: { input: "New row" } }],
    });
    const run = await executor.approve(plan.id, plan.revision);
    await executor.waitForIdle();
    expect(store.getRows(run.id)[0].status).toBe("unknown");
    expect(sheets.writes).toBe(1);
    executor.resumeRun(run.id);
    await executor.waitForIdle();
    expect(sheets.writes).toBe(1);
    expect(sheets.snapshot.rows).toHaveLength(3);
  });
  it("pauses generation, resumes pending rows, and invalidates an earlier preview on retry", async () => {
    const store = new Store(":memory:");
    stores.push(store);
    const sheets = new MemorySheets(4);
    let release: () => void = () => {};
    let started: () => void = () => {};
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    class ControlledModel extends MemoryModel {
      first = true;
      fail = true;
      override async generate(input: GenerationInput) {
        if (this.first) {
          this.first = false;
          started();
          await blocked;
        }
        if (this.fail && Object.values(input.sources).includes("Source 2")) {
          this.fail = false;
          throw new Error("Temporary failure");
        }
        return super.generate(input);
      }
    }
    const model = new ControlledModel();
    const executor = new Executor(store, sheets, model, { concurrency: 1 });
    const run = await executor.startBatch({
      sheetId: "123",
      sourceColumnIds: ["input"],
      targets: [{ columnId: "output", title: "Output", type: "TEXT_NUMBER" }],
      rowIds: ["1", "2", "3", "4"],
      prompt: "Summarize",
      overwrite: false,
      sample: false,
    });
    await entered;
    executor.pauseRun(run.id);
    release();
    await executor.waitForIdle();
    expect(store.getRun(run.id)?.status).toBe("paused");
    expect(
      store.getRows(run.id).filter((row) => row.status === "pending"),
    ).toHaveLength(3);
    executor.resumeRun(run.id);
    await executor.waitForIdle();
    const oldPlan = store.getOperation(store.getRun(run.id)!.operationId!)!;
    expect(store.getRun(run.id)?.status).toBe("awaiting_approval");
    expect(store.getRun(run.id)?.failed).toBe(1);
    executor.resumeRun(run.id);
    await executor.waitForIdle();
    await expect(
      executor.approve(oldPlan.id, oldPlan.revision),
    ).rejects.toThrow(/revision/i);
    const plan = store.getOperation(oldPlan.id)!;
    expect(plan.changes).toHaveLength(4);
    expect(sheets.writes).toBe(0);
  });
  it("does not delete a column when new rows arrived after its preview", async () => {
    const { executor, sheets, store } = make();
    const column = sheets.snapshot.columns[1];
    const plan = await executor.createPlan({
      sheetId: "123",
      title: "Delete output",
      source: "chat",
      changes: [{ kind: "deleteColumn", columnId: column.id, before: column }],
    });
    sheets.snapshot.rows.push({
      id: "new",
      rowNumber: 3,
      cells: { output: { columnId: "output", value: "External value" } },
    });
    sheets.snapshot.totalRows++;
    const run = await executor.approve(plan.id, plan.revision);
    await executor.waitForIdle();
    expect(sheets.writes).toBe(0);
    expect(store.getRows(run.id)[0].status).toBe("conflict");
  });
  it("does not mistake its own approved column deletion for an external source edit", async () => {
    const { executor, sheets, store } = make();
    const column = sheets.snapshot.columns[1];
    const plan = await executor.createPlan({
      sheetId: "123",
      title: "Delete output and edit input",
      source: "chat",
      changes: [
        { kind: "deleteColumn", columnId: column.id, before: column },
        {
          kind: "updateCell",
          rowId: "1",
          columnId: "input",
          before: "Source 1",
          after: "Updated",
        },
      ],
    });
    const run = await executor.approve(plan.id, plan.revision);
    await executor.waitForIdle();
    expect(
      sheets.snapshot.columns.some((candidate) => candidate.id === "output"),
    ).toBe(false);
    expect(sheets.snapshot.rows[0].cells.input.value).toBe("Updated");
    expect(store.getRun(run.id)?.status).toBe("completed");
  });
  it("pauses after an in-flight write and resumes without replaying verified rows", async () => {
    const { executor, sheets, store } = make(201);
    let release: () => void = () => {};
    let started: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const original = sheets.updateRows.bind(sheets);
    let first = true;
    sheets.updateRows = async (...args) => {
      if (first) {
        first = false;
        started();
        await gate;
      }
      return original(...args);
    };
    const plan = await executor.createPlan({
      sheetId: "123",
      title: "Many updates",
      source: "chat",
      changes: sheets.snapshot.rows.map((row) => update("Done", row.id)),
    });
    const run = await executor.approve(plan.id, plan.revision);
    await entered;
    executor.pauseRun(run.id);
    release();
    await executor.waitForIdle();
    expect(store.getRun(run.id)?.status).toBe("paused");
    expect(store.getRun(run.id)?.succeeded).toBe(100);
    expect(sheets.writes).toBe(1);
    executor.resumeRun(run.id);
    await executor.waitForIdle();
    expect(store.getRun(run.id)?.status).toBe("completed");
    expect(sheets.writes).toBe(3);
    expect(sheets.batchSizes).toEqual([100, 100, 1]);
  });
  it("cancels future writes while retaining the truthful outcome of an in-flight request", async () => {
    const { executor, sheets, store } = make(201);
    let release: () => void = () => {};
    let started: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const original = sheets.updateRows.bind(sheets);
    sheets.updateRows = async (...args) => {
      started();
      await gate;
      return original(...args);
    };
    const plan = await executor.createPlan({
      sheetId: "123",
      title: "Many updates",
      source: "chat",
      changes: sheets.snapshot.rows.map((row) => update("Done", row.id)),
    });
    const run = await executor.approve(plan.id, plan.revision);
    await entered;
    executor.cancelRun(run.id);
    release();
    await executor.waitForIdle();
    expect(store.getRun(run.id)?.status).toBe("cancelled");
    expect(store.getRun(run.id)?.succeeded).toBe(100);
    expect(sheets.writes).toBe(1);
    expect(
      sheets.snapshot.rows.filter((row) => row.cells.output.value === "Done"),
    ).toHaveLength(100);
    expect(store.getOperation(plan.id)?.status).toBe("cancelled");
  });
  it("does not start a write when cancelled while its preflight read is in flight", async () => {
    const { executor, sheets, store } = make();
    const plan = await executor.createPlan({
      sheetId: "123",
      title: "Update",
      source: "chat",
      changes: [update()],
    });
    let release: () => void = () => {};
    let started: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const original = sheets.getSheet.bind(sheets);
    let first = true;
    sheets.getSheet = async () => {
      if (first) {
        first = false;
        started();
        await gate;
      }
      return original();
    };
    const run = await executor.approve(plan.id, plan.revision);
    await entered;
    executor.cancelRun(run.id);
    release();
    await executor.waitForIdle();
    expect(store.getRun(run.id)?.status).toBe("cancelled");
    expect(sheets.writes).toBe(0);
  });
  it("preserves filled zero and false targets while generating empty targets", async () => {
    const { executor, sheets, store, model } = make(4);
    sheets.snapshot.rows[0].cells.output.value = 0;
    sheets.snapshot.rows[1].cells.output.value = false;
    const run = await executor.startBatch({
      sheetId: "123",
      sourceColumnIds: ["input"],
      targets: [{ columnId: "output", title: "Output", type: "TEXT_NUMBER" }],
      rowIds: ["1", "2", "3", "4"],
      prompt: "Transform",
      overwrite: false,
      sample: false,
    });
    await executor.waitForIdle();
    expect(model.calls).toBe(2);
    expect(
      store.getRows(run.id).filter((row) => row.status === "skipped"),
    ).toHaveLength(2);
    const plan = store.getOperation(store.getRun(run.id)!.operationId!)!;
    await executor.approve(plan.id, plan.revision);
    await executor.waitForIdle();
    expect(sheets.snapshot.rows[0].cells.output.value).toBe(0);
    expect(sheets.snapshot.rows[1].cells.output.value).toBe(false);
    expect(store.getRun(run.id)?.status).toBe("completed");
  });
  it("accounts for 5,000 selected rows and batches writes without omission", async () => {
    const { executor, sheets, store } = make(5000);
    const run = await executor.startBatch({
      sheetId: "123",
      sourceColumnIds: ["input"],
      targets: [{ columnId: "output", title: "Output", type: "TEXT_NUMBER" }],
      rowIds: sheets.snapshot.rows.map((row) => row.id),
      prompt: "Transform",
      overwrite: false,
      sample: false,
    });
    await executor.waitForIdle();
    const generated = store.getRun(run.id)!;
    expect(store.getRows(run.id)).toHaveLength(5000);
    expect(generated.processed).toBe(5000);
    expect(generated.status).toBe("awaiting_approval");
    const plan = store.getOperation(generated.operationId!)!;
    await executor.approve(plan.id, plan.revision);
    await executor.waitForIdle();
    expect(store.getRun(run.id)?.status).toBe("completed");
    expect(store.getRun(run.id)?.succeeded).toBe(5000);
    expect(sheets.batchSizes.every((size) => size <= 100)).toBe(true);
    expect(sheets.batchSizes.reduce((sum, size) => sum + size, 0)).toBe(5000);
  }, 60000);
});
