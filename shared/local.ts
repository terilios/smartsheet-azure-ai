import { z } from "zod";

export const idSchema = z.string().min(1);
export const cellValueSchema = z.union([
  z.string(),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
export type CellValue = z.infer<typeof cellValueSchema>;
export const columnSchema = z.object({
  id: idSchema,
  title: z.string(),
  type: z.string(),
  primary: z.boolean().optional(),
  options: z.array(z.string()).optional(),
  locked: z.boolean().optional(),
  systemColumnType: z.string().optional(),
  formula: z.string().optional(),
});
export type SheetColumn = z.infer<typeof columnSchema>;
export const cellSchema = z.object({
  columnId: idSchema,
  value: cellValueSchema,
  displayValue: z.string().optional(),
  formula: z.string().optional(),
  objectValue: z.unknown().optional(),
});
export type SheetCell = z.infer<typeof cellSchema>;
export const rowSchema = z.object({
  id: idSchema,
  rowNumber: z.number(),
  cells: z.record(z.string(), cellSchema),
  locked: z.boolean().optional(),
  parentId: z.string().optional(),
});
export type SheetRow = z.infer<typeof rowSchema>;
export const sheetSnapshotSchema = z.object({
  sheetId: idSchema,
  name: z.string(),
  version: z.number(),
  fetchedAt: z.string(),
  columns: z.array(columnSchema),
  rows: z.array(rowSchema),
  totalRows: z.number(),
  complete: z.boolean(),
  accessLevel: z.string(),
  permalink: z.string().optional(),
});
export type SheetSnapshot = z.infer<typeof sheetSnapshotSchema>;
export type SheetSummary = { id: string; name: string; permalink?: string };
export const conditionSchema = z.object({
  columnId: idSchema,
  operator: z.enum([
    "eq",
    "neq",
    "contains",
    "gt",
    "gte",
    "lt",
    "lte",
    "empty",
    "not_empty",
  ]),
  value: cellValueSchema.optional(),
});
export const querySchema = z.object({
  conditions: z.array(conditionSchema).default([]),
  rowIds: z.array(idSchema).optional(),
  columnIds: z.array(idSchema).optional(),
  aggregate: z.enum(["count", "sum", "average", "min", "max"]).optional(),
  columnId: idSchema.optional(),
  limit: z.number().int().min(1).max(200).default(50),
});
export type SheetQuery = z.infer<typeof querySchema>;
const updateChange = z.object({
  kind: z.literal("updateCell"),
  rowId: idSchema,
  columnId: idSchema,
  before: cellValueSchema,
  after: cellValueSchema,
});
const addRowChange = z.object({
  kind: z.literal("addRow"),
  cells: z.record(z.string(), cellValueSchema),
});
const deleteRowChange = z.object({
  kind: z.literal("deleteRow"),
  rowId: idSchema,
  before: rowSchema,
});
const addColumnChange = z.object({
  kind: z.literal("addColumn"),
  temporaryId: idSchema,
  title: z.string().min(1),
  type: z.enum(["TEXT_NUMBER", "CHECKBOX", "DATE", "PICKLIST"]),
  options: z.array(z.string()).optional(),
});
const deleteColumnChange = z.object({
  kind: z.literal("deleteColumn"),
  columnId: idSchema,
  before: columnSchema,
});
export const changeSchema = z.discriminatedUnion("kind", [
  updateChange,
  addRowChange,
  deleteRowChange,
  addColumnChange,
  deleteColumnChange,
]);
export type Change = z.infer<typeof changeSchema>;
export const operationPlanSchema = z.object({
  id: idSchema,
  sheetId: idSchema,
  conversationId: z.string().optional(),
  runId: z.string().optional(),
  revision: z.number().int(),
  title: z.string(),
  source: z.enum(["chat", "batch", "manual"]),
  changes: z.array(changeSchema),
  sourceCells: z
    .array(z.object({ rowId: idSchema, cell: cellSchema }))
    .default([]),
  baseVersion: z.number(),
  createdAt: z.string(),
  status: z.enum([
    "draft",
    "approved",
    "applying",
    "completed",
    "partial",
    "failed",
    "cancelled",
  ]),
  approvedRevision: z.number().nullable(),
});
export type OperationPlan = z.infer<typeof operationPlanSchema>;
export const proposeSchema = z.object({
  title: z.string().min(1),
  changes: z.array(changeSchema).min(1),
});
export const batchConfigSchema = z.object({
  sheetId: idSchema,
  sourceColumnIds: z.array(idSchema).min(1),
  targets: z
    .array(
      z.object({
        columnId: idSchema.optional(),
        title: z.string().min(1),
        type: z
          .enum(["TEXT_NUMBER", "CHECKBOX", "DATE", "PICKLIST"])
          .default("TEXT_NUMBER"),
        options: z.array(z.string()).optional(),
      }),
    )
    .min(1),
  rowIds: z.array(idSchema).min(1),
  prompt: z.string().trim().min(1),
  overwrite: z.boolean().default(false),
  sample: z.boolean().default(false),
});
export type BatchConfig = z.infer<typeof batchConfigSchema>;
export const runStatusSchema = z.enum([
  "queued",
  "generating",
  "awaiting_approval",
  "applying",
  "completed",
  "partial",
  "failed",
  "paused",
  "cancelled",
]);
export type RunStatus = z.infer<typeof runStatusSchema>;
export const rowResultSchema = z.object({
  id: idSchema,
  runId: idSchema,
  rowId: idSchema,
  status: z.enum([
    "pending",
    "generated",
    "applying",
    "applied",
    "skipped",
    "failed",
    "conflict",
    "unknown",
  ]),
  changes: z.array(changeSchema),
  error: z.string().optional(),
  updatedAt: z.string(),
});
export type RowResult = z.infer<typeof rowResultSchema>;
export const runSchema = z.object({
  id: idSchema,
  sheetId: idSchema,
  title: z.string(),
  phase: z.enum(["generation", "application"]),
  sheetVersion: z.number().optional(),
  status: runStatusSchema,
  config: batchConfigSchema.optional(),
  operationId: z.string().optional(),
  total: z.number().int(),
  processed: z.number().int(),
  succeeded: z.number().int(),
  failed: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
  error: z.string().optional(),
});
export type Run = z.infer<typeof runSchema>;
export type RunDetail = {
  run: Run;
  rows: RowResult[];
  operation?: OperationPlan;
};
export const conversationSchema = z.object({
  id: z.string(),
  sheetId: z.string(),
  title: z.string(),
  createdAt: z.string(),
});
export type Conversation = z.infer<typeof conversationSchema>;
export const messageSchema = z.object({
  id: z.string(),
  conversationId: z.string(),
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  createdAt: z.string(),
  operationIds: z.array(z.string()).optional(),
});
export type Message = z.infer<typeof messageSchema>;
export const presetSchema = z.object({
  id: z.string(),
  name: z.string(),
  prompt: z.string(),
});
export type PromptPreset = z.infer<typeof presetSchema>;
export const diagnosticsSchema = z.object({
  smartsheet: z.boolean(),
  azure: z.boolean(),
  deployment: z.string().nullable(),
  concurrency: z.number(),
  note: z.string(),
});
export type Diagnostics = z.infer<typeof diagnosticsSchema>;
export interface SheetGateway {
  getRows?(sheetId: string, rowIds: string[]): Promise<SheetSnapshot>;
  listSheets(): Promise<SheetSummary[]>;
  getSheet(sheetId: string): Promise<SheetSnapshot>;
  updateRows(
    sheetId: string,
    rows: { id: string; cells: { columnId: string; value: CellValue }[] }[],
  ): Promise<void>;
  addRow(
    sheetId: string,
    cells: { columnId: string; value: CellValue }[],
  ): Promise<string>;
  deleteRow(sheetId: string, rowId: string): Promise<void>;
  addColumn(
    sheetId: string,
    column: { title: string; type: string; options?: string[] },
  ): Promise<string>;
  deleteColumn(sheetId: string, columnId: string): Promise<void>;
}
export const emptyValue = (value: CellValue | undefined): boolean =>
  value === null || value === undefined || value === "";
export function parseSheetReference(value: string): string {
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return trimmed;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("Enter a numeric sheet ID or a Smartsheet URL.");
  }
  if (!/(^|\.)smartsheet\.(com|eu|gov)$/.test(url.hostname))
    throw new Error("Enter a Smartsheet URL.");
  const sheetId =
    url.searchParams.get("sheetId") ??
    url.pathname.match(/\/sheets\/([^/]+)/)?.[1];
  if (!sheetId)
    throw new Error("Use the numeric sheet ID from File > Properties.");
  return sheetId;
}
