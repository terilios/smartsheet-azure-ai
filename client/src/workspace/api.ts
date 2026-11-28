import { z } from "zod";
import {
  sheetSnapshotSchema,
  operationPlanSchema,
  runSchema,
  rowResultSchema,
  conversationSchema as conversation,
  messageSchema as message,
  presetSchema as preset,
  diagnosticsSchema,
} from "../../../shared/local";

export const schemas = {
  diagnostics: diagnosticsSchema,
  sheets: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      permalink: z.string().optional(),
    }),
  ),
  sheet: sheetSnapshotSchema,
  conversations: z.array(conversation),
  conversation,
  messages: z.array(message),
  message,
  operations: z.array(operationPlanSchema),
  operation: operationPlanSchema,
  runs: z.array(runSchema),
  run: runSchema,
  runDetail: z.object({
    run: runSchema,
    rows: z.array(rowResultSchema),
    operation: operationPlanSchema.optional(),
  }),
  presets: z.array(preset),
  preset,
};

export async function request<T>(
  path: string,
  schema: z.ZodType<T>,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    headers: {
      "X-ChatSheet-Client": "workspace",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = z.object({ error: z.string() }).safeParse(payload);
    throw new Error(
      error.success ? error.data.error : `Request failed (${response.status}).`,
    );
  }
  const parsed = schema.safeParse(payload);
  if (!parsed.success)
    throw new Error(
      "The application returned an unexpected response. Refresh and try again.",
    );
  return parsed.data;
}
export const problemText = (error: unknown): string =>
  error instanceof Error
    ? error.message
    : "The request could not be completed.";
export const keys = {
  sheet: (id: string) => ["sheet", id] as const,
  conversations: (id: string) => ["conversations", id] as const,
  messages: (id: string) => ["messages", id] as const,
  operations: (id: string) => ["operations", id] as const,
  runs: (id: string) => ["runs", id] as const,
  run: (id: string) => ["run", id] as const,
};
export const isWorking = (status: string): boolean =>
  ["queued", "generating", "applying"].includes(status);
export const labelStatus = (status: string): string =>
  status.replaceAll("_", " ");
export function valueText(value: unknown): string {
  if (value === null || value === undefined || value === "") return "(empty)";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}
