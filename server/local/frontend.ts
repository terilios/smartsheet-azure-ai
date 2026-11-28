import express, { type Express } from "express";
import { resolve } from "node:path";
import { existsSync } from "node:fs";

export function serveBuiltClient(app: Express, directory: string): void {
  const root = resolve(directory);
  if (!existsSync(resolve(root, "index.html")))
    throw new Error("Build the application before starting production mode.");
  app.use(express.static(root, { index: false }));
  // The trusted root may itself be in a hidden worktree directory.
  app.get("/{*path}", (_req, res) => res.sendFile("index.html", { root }));
}
