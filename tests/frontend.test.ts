import { expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { serveBuiltClient } from "../server/local/frontend";

it("serves the built workspace and fallback routes from a hidden worktree path", async () => {
  const root = join(
    mkdtempSync(join(tmpdir(), "chatsheet-static-")),
    ".hidden",
    "client",
  );
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "index.html"), "<title>ChatSheetAI fixture</title>");
  const app = express();
  serveBuiltClient(app, root);
  for (const path of ["/", "/workspace"]) {
    const response = await request(app).get(path);
    expect(response.status).toBe(200);
    expect(response.text).toContain("ChatSheetAI fixture");
  }
});
