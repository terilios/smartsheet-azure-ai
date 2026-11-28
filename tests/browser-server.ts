import express from "express";
import { resolve } from "node:path";
import { Store } from "../server/local/store.js";
import { Executor } from "../server/local/executor.js";
import { createApp } from "../server/local/app.js";
import { MemoryModel, MemorySheets } from "./fixtures.js";
const store = new Store(":memory:");
const sheets = new MemorySheets();
const model = new MemoryModel();
const executor = new Executor(store, sheets, model);
const app = createApp({
  store,
  sheets,
  model,
  executor,
  diagnostics: {
    smartsheet: true,
    azure: true,
    deployment: "Synthetic test model",
    concurrency: 3,
    note: "Synthetic acceptance fixture",
  },
});
app.use(express.static(resolve("dist/client")));
app.get("/{*path}", (_req, res) =>
  res.sendFile(resolve("dist/client/index.html")),
);
const server = app.listen(4317, "127.0.0.1");
process.on("SIGTERM", () => {
  void executor.close().then(() => {
    server.close();
    store.close();
  });
});
