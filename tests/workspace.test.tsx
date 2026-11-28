// @vitest-environment jsdom
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  cleanup,
  within,
  act,
} from "@testing-library/react";
import type { Server } from "node:http";
import App from "../client/src/App";
import { Store } from "../server/local/store";
import { Executor } from "../server/local/executor";
import { createApp } from "../server/local/app";
import { MemoryModel, MemorySheets, fixtureSheet } from "./fixtures";

const store = new Store(":memory:");
const sheets = new MemorySheets();
const model = new MemoryModel();
const executor = new Executor(store, sheets, model);
let server: Server;
beforeAll(async () => {
  const app = createApp({
    store,
    sheets,
    model,
    executor,
    diagnostics: {
      smartsheet: true,
      azure: true,
      deployment: "Synthetic fixture",
      concurrency: 3,
      note: "Synthetic fixture",
    },
  });
  server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Fixture did not start.");
  const base = `http://127.0.0.1:${address.port}`;
  const nativeFetch = globalThis.fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    nativeFetch(typeof input === "string" ? new URL(input, base) : input, init),
  );
  Element.prototype.scrollIntoView = () => {};
});
afterAll(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await executor.close();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  store.close();
});

it("drives the mounted workspace through real HTTP, SQLite, preview editing, approval and verified refresh", async () => {
  render(<App />);
  fireEvent.change(screen.getByLabelText("Sheet ID or URL"), {
    target: { value: "123" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Open sheet" }));
  await screen.findByRole("heading", { name: "Operations sample" });
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "Tell me about this sheet." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText(/This sheet is ready/);
  fireEvent.click(screen.getByRole("button", { name: "New chat" }));
  await waitFor(() => expect(store.listConversations("123")).toHaveLength(2));
  expect(store.getMessages(store.listConversations("123")[1].id)).toHaveLength(
    2,
  );
  fireEvent.click(screen.getByRole("button", { name: "Batch AI" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Input Task" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Output AI summary" }));
  fireEvent.change(
    screen.getByRole("textbox", { name: "Instructions for each row" }),
    { target: { value: "Summarize each task." } },
  );
  fireEvent.click(screen.getByRole("button", { name: "Generate 3 rows" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Review changes" }),
  );
  await screen.findByRole("button", { name: "Approve 3 changes" });
  expect(sheets.writes).toBe(0);
  fireEvent.click(
    screen.getByRole("button", { name: "Edit proposed value 1" }),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Proposed value" }), {
    target: { value: "Reviewed result" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Use edited result" }));
  expect(
    screen
      .getByRole("button", { name: "Approve 3 changes" })
      .hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Save revised preview" }));
  await screen.findByText(/Revision 2\./);
  fireEvent.click(screen.getByRole("button", { name: "Approve 3 changes" }));
  await waitFor(
    () =>
      expect(
        screen.getByRole("button", { name: "Edit AI summary, row 1" })
          .textContent,
      ).toBe("Reviewed result"),
    { timeout: 10000 },
  );
  await within(screen.getByLabelText("Run history")).findByText("completed", {
    exact: true,
  });
  fireEvent.click(screen.getByRole("button", { name: "Edit Reviewed, row 1" }));
  fireEvent.change(screen.getByLabelText("New value"), {
    target: { value: "true" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save cell" }));
  await waitFor(
    () =>
      expect(
        screen.getByRole("button", { name: "Edit Reviewed, row 1" })
          .textContent,
      ).toBe("true"),
    { timeout: 10000 },
  );
  expect(sheets.snapshot.rows[0].cells.checked.value).toBe(true);
});

it("keeps a late batch completion scoped to its original sheet after switching sheets", async () => {
  cleanup();
  const read = sheets.getSheet.bind(sheets);
  sheets.getSheet = async (id) =>
    id === "456"
      ? { ...fixtureSheet(), sheetId: "456", name: "Second sheet" }
      : read(id);
  const fetcher = globalThis.fetch;
  let release = () => {};
  let announce = () => {};
  let settled = () => {};
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const entered = new Promise<void>((resolve) => {
    announce = resolve;
  });
  const finished = new Promise<void>((resolve) => {
    settled = resolve;
  });
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (input === "/api/runs" && init?.method === "POST") {
        announce();
        await blocked;
        const response = await fetcher(input, init);
        await response.clone().json();
        settled();
        return response;
      }
      return fetcher(input, init);
    },
  );
  try {
    render(<App />);
    fireEvent.change(screen.getByLabelText("Sheet ID or URL"), {
      target: { value: "123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Open sheet" }));
    await screen.findByRole("heading", { name: "Operations sample" });
    fireEvent.click(screen.getByRole("button", { name: "Batch AI" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Input Task" }));
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Output AI summary" }),
    );
    fireEvent.change(
      screen.getByRole("textbox", { name: "Instructions for each row" }),
      { target: { value: "Generate" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Generate 3 rows" }));
    await entered;
    fireEvent.change(screen.getByLabelText("Sheet ID or URL"), {
      target: { value: "456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Open sheet" }));
    await screen.findByRole("heading", { name: "Second sheet" });
    await act(async () => {
      release();
      await finished;
      await executor.waitForIdle();
    });
    expect(
      screen
        .getByRole("button", { name: "Batch AI" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByRole("heading", { name: "Second sheet" })).toBeTruthy();
  } finally {
    release();
    vi.stubGlobal("fetch", fetcher);
    sheets.getSheet = read;
  }
});
