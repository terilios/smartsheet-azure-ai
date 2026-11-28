import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { z } from "zod";
import { Store } from "../server/local/store.js";
import { Executor } from "../server/local/executor.js";
import { SmartsheetGateway } from "../server/local/smartsheet.js";
import { AzureModel } from "../server/local/model.js";
import { readConfig } from '../server/local/config.js';

// Running this command explicitly authorizes a new synthetic fixture, never an existing sheet.
const config = readConfig();
const token = config.smartsheetToken;
const endpoint = config.azureEndpoint;
const key = config.azureKey;
const deployment = config.azureDeployment;
if (!token || !endpoint || !key || !deployment) {
  console.error(
    "Live acceptance was not run: configure the Smartsheet token and Azure endpoint, API key, and deployment in the server configuration or process environment.",
  );
  process.exitCode = 2;
} else {
  const base = config.smartsheetEndpoint;
  const gateway = new SmartsheetGateway({ token, baseUrl: base });
  const model = new AzureModel({
    endpoint,
    apiKey: key,
    apiVersion: config.azureVersion,
    deployment,
  });
  const store = new Store(
    join(mkdtempSync(join(tmpdir(), "chatsheet-live-")), "fixture.sqlite"),
  );
  const executor = new Executor(store, gateway, model);
  let sheetId: string | undefined;
  try {
    const created = await fetch(`${base.replace(/\/$/, "")}/sheets`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: `ChatSheetAI acceptance ${new Date().toISOString()}`,
        columns: [
          { title: "Input", type: "TEXT_NUMBER", primary: true },
          { title: "Output", type: "TEXT_NUMBER" },
        ],
      }),
    });
    if (!created.ok) throw new Error("Disposable fixture creation failed.");
    const payload = z
      .object({
        result: z.object({ id: z.union([z.string(), z.number().safe()]) }),
      })
      .parse(await created.json());
    sheetId = String(payload.result.id);
    const initial = await gateway.getSheet(sheetId);
    const input = initial.columns.find((column) => column.title === "Input");
    const output = initial.columns.find((column) => column.title === "Output");
    if (!input || !output)
      throw new Error("Fixture column initialization failed.");
    const rowId = await gateway.addRow(sheetId, [
      { columnId: input.id, value: "Synthetic acceptance input" },
    ]);
    const run = await executor.startBatch({
      sheetId,
      sourceColumnIds: [input.id],
      targets: [{ columnId: output.id, title: "Output", type: "TEXT_NUMBER" }],
      rowIds: [rowId],
      prompt: "Return exactly VERIFIED as the output value.",
      overwrite: false,
      sample: false,
    });
    await executor.waitForIdle();
    const generated = store.getRun(run.id);
    const plan = generated?.operationId
      ? store.getOperation(generated.operationId)
      : undefined;
    if (!plan || generated?.status !== "awaiting_approval")
      throw new Error("Live generation did not produce an approvable preview.");
    const before = await gateway.getSheet(sheetId);
    if (before.rows[0]?.cells[output.id]?.value)
      throw new Error("An unapproved write occurred.");
    await executor.approve(plan.id, plan.revision);
    await executor.waitForIdle();
    if (store.getRun(run.id)?.status !== "completed")
      throw new Error("Live application did not complete.");
    const verified = await gateway.getSheet(sheetId);
    if (verified.rows[0]?.cells[output.id]?.value !== "VERIFIED")
      throw new Error("Live output verification failed.");
    console.log(
      "Live Azure generation, exact preview approval, Smartsheet write, and read-back verification passed.",
    );
  } catch {
    console.error(
      "Live acceptance failed. No existing sheets were selected. Check provider configuration and permissions.",
    );
    process.exitCode = 1;
  } finally {
    await executor.close();
    store.close();
    if (sheetId) {
      try {
        const removed = await fetch(
          `${base.replace(/\/$/, "")}/sheets/${encodeURIComponent(sheetId)}`,
          { method: "DELETE", headers: { Authorization: `Bearer ${token}` } },
        );
        if (!removed.ok) throw new Error("Cleanup failed");
      } catch {
        console.error(
          "Disposable fixture cleanup could not be confirmed. Check sheets beginning with ChatSheetAI acceptance.",
        );
        process.exitCode = 1;
      }
    }
  }
}
