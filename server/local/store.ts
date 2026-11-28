import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { sqliteTable, text, primaryKey } from "drizzle-orm/sqlite-core";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  operationPlanSchema,
  runSchema,
  rowResultSchema,
  conversationSchema,
  messageSchema,
  presetSchema,
  type OperationPlan,
  type Run,
  type RowResult,
  type Conversation,
  type Message,
  type PromptPreset,
} from "../../shared/local.js";

// One document table keeps checkpoints atomic without maintaining competing SQL schemas.
export const documents = sqliteTable(
  "documents",
  {
    kind: text("kind").notNull(),
    id: text("id").notNull(),
    payload: text("payload").notNull(),
  },
  (table) => [primaryKey({ columns: [table.kind, table.id] })],
);
const migrations = [
  `CREATE TABLE documents (kind TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (kind, id));
   CREATE INDEX documents_run ON documents (json_extract(payload, '$.runId')) WHERE kind = 'rows';`,
];

export class Store {
  private sqlite: Database.Database;
  private db;
  constructor(filename: string) {
    if (filename !== ":memory:")
      mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
    this.sqlite = new Database(filename);
    try {
      // One executor owns recovery for this file; a second process must not pause its runs.
      this.sqlite.pragma("locking_mode = EXCLUSIVE");
      this.sqlite.pragma("journal_mode = WAL");
      this.sqlite.pragma("busy_timeout = 5000");
      this.sqlite.pragma("foreign_keys = ON");
      this.sqlite.exec(
        "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY)",
      );
      migrations.forEach((sql, index) => {
        const version = index + 1;
        if (
          !this.sqlite
            .prepare("SELECT version FROM schema_migrations WHERE version = ?")
            .get(version)
        ) {
          this.sqlite.transaction(() => {
            this.sqlite.exec(sql);
            this.sqlite
              .prepare("INSERT INTO schema_migrations (version) VALUES (?)")
              .run(version);
          })();
        }
      });
      this.db = drizzle(this.sqlite, { schema: { documents } });
      this.recover();
    } catch (error) {
      this.sqlite.close();
      throw error;
    }
  }
  private put(kind: string, value: { id: string }): void {
    this.db
      .insert(documents)
      .values({ kind, id: value.id, payload: JSON.stringify(value) })
      .onConflictDoUpdate({
        target: [documents.kind, documents.id],
        set: { payload: JSON.stringify(value) },
      })
      .run();
  }
  private get<T>(
    kind: string,
    id: string,
    schema: z.ZodType<T>,
  ): T | undefined {
    const row = this.db
      .select()
      .from(documents)
      .where(and(eq(documents.kind, kind), eq(documents.id, id)))
      .get();
    return row ? schema.parse(JSON.parse(row.payload)) : undefined;
  }
  private list<T>(kind: string, schema: z.ZodType<T>): T[] {
    return this.db
      .select()
      .from(documents)
      .where(eq(documents.kind, kind))
      .orderBy(sql`rowid`)
      .all()
      .map((row) => schema.parse(JSON.parse(row.payload)));
  }
  createConversation(
    sheetId: string,
    title = "New conversation",
  ): Conversation {
    const value = {
      id: randomUUID(),
      sheetId,
      title,
      createdAt: new Date().toISOString(),
    };
    this.put("conversations", value);
    return value;
  }
  getConversation(id: string): Conversation | undefined {
    return this.get("conversations", id, conversationSchema);
  }
  listConversations(sheetId?: string): Conversation[] {
    return this.list("conversations", conversationSchema)
      .filter((value) => !sheetId || value.sheetId === sheetId)
      .reverse();
  }
  addMessage(input: Omit<Message, "id" | "createdAt">): Message {
    const message = {
      ...input,
      id: randomUUID(),
      createdAt: new Date().toISOString(),
    };
    this.put("messages", message);
    return message;
  }
  getMessages(conversationId: string): Message[] {
    return this.list("messages", messageSchema)
      .filter((message) => message.conversationId === conversationId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  saveOperation(value: OperationPlan): void {
    this.put("operations", operationPlanSchema.parse(value));
  }
  getOperation(id: string): OperationPlan | undefined {
    return this.get("operations", id, operationPlanSchema);
  }
  listOperations(sheetId?: string): OperationPlan[] {
    return this.list("operations", operationPlanSchema)
      .filter((value) => !sheetId || value.sheetId === sheetId)
      .reverse();
  }
  saveRun(value: Run): void {
    this.put("runs", runSchema.parse(value));
  }
  getRun(id: string): Run | undefined {
    return this.get("runs", id, runSchema);
  }
  listRuns(sheetId?: string): Run[] {
    return this.list("runs", runSchema)
      .filter((value) => !sheetId || value.sheetId === sheetId)
      .reverse();
  }
  saveRow(value: RowResult): void {
    this.put("rows", rowResultSchema.parse(value));
  }
  getRows(runId: string): RowResult[] {
    const rows = this.sqlite
      .prepare(
        "SELECT payload FROM documents WHERE kind = 'rows' AND json_extract(payload, '$.runId') = ? ORDER BY rowid",
      )
      .all(runId);
    return z
      .array(z.object({ payload: z.string() }))
      .parse(rows)
      .map((row) => rowResultSchema.parse(JSON.parse(row.payload)));
  }
  savePreset(preset: PromptPreset): void {
    this.put("presets", presetSchema.parse(preset));
  }
  listPresets(): PromptPreset[] {
    return this.list("presets", presetSchema);
  }
  deletePreset(id: string): void {
    this.db
      .delete(documents)
      .where(and(eq(documents.kind, "presets"), eq(documents.id, id)))
      .run();
  }
  transaction<T>(work: () => T): T {
    return this.sqlite.transaction(work)();
  }
  private recover(): void {
    this.transaction(() => {
      for (const run of this.listRuns()) {
        if (!["queued", "generating", "applying"].includes(run.status))
          continue;
        this.saveRun({
          ...run,
          status: "paused",
          updatedAt: new Date().toISOString(),
          error: "Interrupted. Resume to reconcile and continue.",
        });
        for (const row of this.getRows(run.id))
          if (row.status === "applying")
            this.saveRow({
              ...row,
              status: "unknown",
              error: "Interrupted during write; verification required.",
            });
      }
    });
  }
  close(): void {
    this.sqlite.close();
  }
}
