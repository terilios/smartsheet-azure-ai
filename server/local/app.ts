import express, { type ErrorRequestHandler } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  batchConfigSchema,
  cellValueSchema,
  changeSchema,
  parseSheetReference,
  type Diagnostics,
  type SheetGateway,
} from "../../shared/local.js";
import type { ModelGateway } from "./ports.js";
import type { Store } from "./store.js";
import type { Executor } from "./executor.js";
import { respond } from "./chat.js";

class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code = "REQUEST_ERROR",
  ) {
    super(message);
  }
}
type Dependencies = {
  store: Store;
  sheets: SheetGateway;
  model: ModelGateway;
  executor: Executor;
  diagnostics: Diagnostics;
};
const reference = (value: unknown): string => z.string().min(1).parse(value);
const optionalString = (value: unknown): string | undefined =>
  z.string().optional().parse(value);
const terminalStatuses = new Set(["completed", "cancelled"]);

export function createApp({
  store,
  sheets,
  model,
  executor,
  diagnostics,
}: Dependencies) {
  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    const host = req.get("host") || "";
    let hostname: string;
    try {
      hostname = new URL(`http://${host}`).hostname;
    } catch {
      return res.status(403).json({ error: "Invalid local host." });
    }
    if (!["localhost", "127.0.0.1", "[::1]"].includes(hostname))
      return res
        .status(403)
        .json({ error: "This application is available on localhost only." });
    const origin = req.get("origin");
    if (
      (origin && origin !== `http://${host}`) ||
      req.get("sec-fetch-site") === "cross-site"
    )
      return res
        .status(403)
        .json({ error: "Cross-origin access is not allowed." });
    res.set({
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
    });
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      if (req.get("x-chatsheet-client") !== "workspace")
        return res
          .status(403)
          .json({ error: "Use the local workspace to make changes." });
      if (!req.is("application/json"))
        return res.status(415).json({ error: "Send JSON request data." });
    }
    next();
  });
  app.use(express.json({ limit: "16mb" }));
  const pendingMessages = new Set<string>();
  app.get("/api/config", (_req, res) => res.json(diagnostics));
  app.get("/health", (_req, res) => res.json({ status: "ok" }));
  app.get("/api/sheets", async (_req, res) =>
    res.json(await sheets.listSheets()),
  );
  app.get("/api/sheets/:reference", async (req, res) => {
    const value = reference(req.params.reference);
    const sheetId = /^\d+$/.test(value)
      ? value
      : value.startsWith("http")
        ? parseSheetReference(value)
        : value;
    res.json(await sheets.getSheet(sheetId));
  });
  app.get("/api/conversations", (req, res) =>
    res.json(store.listConversations(optionalString(req.query.sheetId))),
  );
  app.post("/api/conversations", async (req, res) => {
    const input = z
      .object({
        sheetId: z.string().min(1),
        title: z.string().trim().min(1).optional(),
      })
      .parse(req.body);
    const snapshot = await sheets.getSheet(input.sheetId);
    res
      .status(201)
      .json(
        store.createConversation(
          snapshot.sheetId,
          input.title || snapshot.name,
        ),
      );
  });
  app.get("/api/conversations/:id/messages", (req, res) => {
    const id = reference(req.params.id);
    if (!store.getConversation(id))
      throw new ApiError(404, "Conversation not found.");
    res.json(store.getMessages(id));
  });
  app.post("/api/conversations/:id/messages", async (req, res) => {
    const id = reference(req.params.id);
    if (!store.getConversation(id))
      throw new ApiError(404, "Conversation not found.");
    const { content } = z
      .object({ content: z.string().trim().min(1).max(32000) })
      .parse(req.body);
    if (pendingMessages.has(id))
      throw new ApiError(409, "Wait for the current message to finish.");
    pendingMessages.add(id);
    try {
      res.json(await respond(store, sheets, model, executor, id, content));
    } finally {
      pendingMessages.delete(id);
    }
  });
  app.get("/api/operations", (req, res) =>
    res.json(store.listOperations(optionalString(req.query.sheetId))),
  );
  app.get("/api/operations/:id", (req, res) => {
    const value = store.getOperation(reference(req.params.id));
    if (!value) throw new ApiError(404, "Change preview not found.");
    res.json(value);
  });
  app.patch("/api/operations/:id", async (req, res) => {
    const id = reference(req.params.id);
    const input = z
      .object({
        revision: z.number().int(),
        title: z.string().min(1),
        changes: z.array(changeSchema),
      })
      .parse(req.body);
    const current = store.getOperation(id);
    if (!current) throw new ApiError(404, "Change preview not found.");
    if (current.revision !== input.revision || current.status !== "draft")
      throw new ApiError(
        409,
        "The preview changed or is already executing. Refresh before editing.",
      );
    res.json(
      await executor.revisePlan(id, input.revision, input.title, input.changes),
    );
  });
  app.post("/api/operations/:id/approve", async (req, res) => {
    const id = reference(req.params.id);
    const { revision } = z
      .object({ revision: z.number().int() })
      .parse(req.body);
    const operation = store.getOperation(id);
    if (!operation) throw new ApiError(404, "Change preview not found.");
    if (operation.revision !== revision)
      throw new ApiError(
        409,
        "This preview has changed. Review the current revision before approving.",
      );
    res.status(202).json(await executor.approve(id, revision));
  });
  app.post("/api/manual", async (req, res) => {
    const input = z
      .object({
        sheetId: z.string(),
        rowId: z.string(),
        columnId: z.string(),
        value: cellValueSchema,
        before: cellValueSchema,
      })
      .parse(req.body);
    const sheet = await sheets.getSheet(input.sheetId);
    const row = sheet.rows.find((item) => item.id === input.rowId);
    if (!row) throw new ApiError(404, "Row not found. Refresh the sheet.");
    if ((row.cells[input.columnId]?.value ?? null) !== input.before)
      throw new ApiError(
        409,
        "This cell changed while you were editing. Refresh the sheet and review its current value.",
      );
    const operation = await executor.createPlan({
      sheetId: sheet.sheetId,
      title: "Direct cell edit",
      source: "manual",
      sourceCells: [
        {
          rowId: row.id,
          cell: row.cells[input.columnId] ?? {
            columnId: input.columnId,
            value: null,
          },
        },
      ],
      changes: [
        {
          kind: "updateCell",
          rowId: input.rowId,
          columnId: input.columnId,
          before: row.cells[input.columnId]?.value ?? null,
          after: input.value,
        },
      ],
    });
    res
      .status(202)
      .json(await executor.approve(operation.id, operation.revision));
  });
  app.post("/api/runs", async (req, res) =>
    res
      .status(202)
      .json(await executor.startBatch(batchConfigSchema.parse(req.body))),
  );
  app.get("/api/runs", (req, res) =>
    res.json(store.listRuns(optionalString(req.query.sheetId))),
  );
  app.get("/api/runs/:id", (req, res) => {
    const run = store.getRun(reference(req.params.id));
    if (!run) throw new ApiError(404, "Run not found.");
    res.json({
      run,
      rows: store.getRows(run.id),
      operation: run.operationId
        ? store.getOperation(run.operationId)
        : undefined,
    });
  });
  app.post("/api/runs/:id/:action", (req, res) => {
    const id = reference(req.params.id);
    const run = store.getRun(id);
    if (!run) throw new ApiError(404, "Run not found.");
    const action = z
      .enum(["pause", "resume", "cancel"])
      .parse(req.params.action);
    if (terminalStatuses.has(run.status))
      throw new ApiError(409, "This run has already finished.");
    res.json(
      action === "pause"
        ? executor.pauseRun(id)
        : action === "resume"
          ? executor.resumeRun(id)
          : executor.cancelRun(id),
    );
  });
  app.get("/api/presets", (_req, res) => res.json(store.listPresets()));
  app.post("/api/presets", (req, res) => {
    const input = z
      .object({
        name: z.string().trim().min(1).max(120),
        prompt: z.string().trim().min(1).max(32000),
      })
      .parse(req.body);
    const preset = { id: randomUUID(), ...input };
    store.savePreset(preset);
    res.status(201).json(preset);
  });
  app.delete("/api/presets/:id", (req, res) => {
    store.deletePreset(reference(req.params.id));
    res.status(204).end();
  });
  app.use("/api", (_req, res) =>
    res.status(404).json({ error: "API route not found." }),
  );
  const errors: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    if (error instanceof z.ZodError)
      return void res
        .status(400)
        .json({ error: "Invalid request data.", code: "INVALID_INPUT" });
    if (error instanceof ApiError)
      return void res
        .status(error.status)
        .json({ error: error.message, code: error.code });
    if (error instanceof SyntaxError)
      return void res
        .status(400)
        .json({ error: "Send valid JSON.", code: "INVALID_JSON" });
    if (
      error instanceof Error &&
      "status" in error &&
      typeof error.status === "number" &&
      "code" in error &&
      typeof error.code === "string"
    )
      return void res
        .status(error.status)
        .json({ error: error.message, code: error.code });
    // Known executor messages are intentionally structural; never return arbitrary upstream payloads.
    const safeMessages =
      /^(Sheet|Row|Column|Run|Operation|Plan|Preview|Approval|Cannot|Invalid|No |The |Source|Target|Selected|Conflict|This |Batch|A |Changes|Revision|Only|Value|All |Duplicate|New )/;
    if (
      error instanceof Error &&
      safeMessages.test(error.message) &&
      error.message.length < 300
    )
      return void res
        .status(409)
        .json({ error: error.message, code: "OPERATION_ERROR" });
    console.error("Local request failed", { code: "REQUEST_FAILED" });
    res.status(500).json({
      error: "The request failed. Check the connection settings and try again.",
      code: "REQUEST_FAILED",
    });
  };
  app.use(errors);
  return app;
}
