import { afterEach, describe, expect, it } from "vitest";
import request from "supertest";
import { Store } from "../server/local/store.js";
import { Executor } from "../server/local/executor.js";
import { createApp } from "../server/local/app.js";
import { MemoryModel, MemorySheets } from "./fixtures.js";

const stores: Store[] = [];
const executors: Executor[] = [];
function setup() {
  const store = new Store(":memory:");
  stores.push(store);
  const sheets = new MemorySheets();
  const model = new MemoryModel();
  const executor = new Executor(store, sheets, model);
  executors.push(executor);
  return {
    store,
    sheets,
    executor,
    app: createApp({
      store,
      sheets,
      model,
      executor,
      diagnostics: {
        smartsheet: true,
        azure: true,
        deployment: "fixture",
        concurrency: 3,
        note: "Synthetic data only",
      },
    }),
  };
}
afterEach(async () => {
  for (const executor of executors.splice(0)) await executor.close();
  for (const store of stores.splice(0)) store.close();
});
const local = { Host: "127.0.0.1:3000", "X-ChatSheet-Client": "workspace" };
describe("local API", () => {
  it("rejects stale direct edits and accepts a current explicit save", async () => {
    const { app, sheets, executor } = setup();
    const stale = await request(app)
      .post("/api/manual")
      .set(local)
      .send({
        sheetId: "123",
        rowId: "100",
        columnId: "checked",
        before: true,
        value: false,
      });
    expect(stale.status).toBe(409);
    expect(sheets.writes).toBe(0);
    const current = await request(app)
      .post("/api/manual")
      .set(local)
      .send({
        sheetId: "123",
        rowId: "100",
        columnId: "checked",
        before: false,
        value: true,
      });
    expect(current.status).toBe(202);
    await executor.waitForIdle();
    expect(sheets.snapshot.rows[0].cells.checked.value).toBe(true);
  });
  it("rejects external origins, unexpected hosts and headerless writes", async () => {
    const { app } = setup();
    expect(
      (await request(app).get("/api/config").set("Host", "attacker.example"))
        .status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .get("/api/sheets")
          .set(local)
          .set("Origin", "https://attacker.example")
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .post("/api/conversations")
          .set("Host", "127.0.0.1:3000")
          .send({ sheetId: "123" })
      ).status,
    ).toBe(403);
  });
  it("accepts charset JSON and keeps new conversations separate", async () => {
    const { app } = setup();
    const a = await request(app)
      .post("/api/conversations")
      .set(local)
      .set("Content-Type", "application/json; charset=utf-8")
      .send(JSON.stringify({ sheetId: "123" }));
    expect(a.status).toBe(201);
    const b = await request(app)
      .post("/api/conversations")
      .set(local)
      .send({ sheetId: "123" });
    expect(b.body.id).not.toBe(a.body.id);
    const response = await request(app)
      .get("/api/conversations?sheetId=123")
      .set(local);
    expect(response.body).toHaveLength(2);
  });
  it("creates a batch with the same durable ID through preview and approved execution", async () => {
    const { app, executor, sheets } = setup();
    const response = await request(app)
      .post("/api/runs")
      .set(local)
      .send({
        sheetId: "123",
        sourceColumnIds: ["task"],
        targets: [{ columnId: "result", title: "AI summary" }],
        rowIds: ["100", "101", "102"],
        prompt: "Summarize",
      });
    expect(response.status).toBe(202);
    const id: string = response.body.id;
    await executor.waitForIdle();
    const preview = await request(app).get(`/api/runs/${id}`).set(local);
    expect(preview.body.run.status).toBe("awaiting_approval");
    expect(sheets.writes).toBe(0);
    const plan = preview.body.operation;
    const stale = await request(app)
      .post(`/api/operations/${plan.id}/approve`)
      .set(local)
      .send({ revision: plan.revision + 1 });
    expect(stale.status).toBe(409);
    const approved = await request(app)
      .post(`/api/operations/${plan.id}/approve`)
      .set(local)
      .send({ revision: plan.revision });
    expect(approved.body.id).toBe(id);
    await executor.waitForIdle();
    const finished = await request(app).get(`/api/runs/${id}`).set(local);
    expect(finished.body.run.status).toBe("completed");
    expect(finished.body.rows).toHaveLength(3);
    const sheet = await request(app).get("/api/sheets/123").set(local);
    expect(sheet.body.rows[0].cells.result.value).toContain("Task 1");
  });
});
