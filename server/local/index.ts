import { resolve } from "node:path";
import type { SheetGateway } from "../../shared/local.js";
import type { ModelGateway } from "./ports.js";
import { readConfig, operatorNote } from "./config.js";
import { Store } from "./store.js";
import { Executor } from "./executor.js";
import { SmartsheetGateway } from "./smartsheet.js";
import { AzureModel } from "./model.js";
import { createApp } from "./app.js";
import { serveBuiltClient } from "./frontend.js";

const config = readConfig();
const missing = (service: string): never => {
  const error = Object.assign(
    new Error(
      `Configure ${service} in the server settings, then restart the application.`,
    ),
    { status: 503, code: "NOT_CONFIGURED" },
  );
  throw error;
};
const sheets: SheetGateway = config.smartsheetToken
  ? new SmartsheetGateway({
      token: config.smartsheetToken,
      baseUrl: config.smartsheetEndpoint,
    })
  : {
      listSheets: async () => missing("Smartsheet"),
      getSheet: async () => missing("Smartsheet"),
      updateRows: async () => missing("Smartsheet"),
      addRow: async () => missing("Smartsheet"),
      deleteRow: async () => missing("Smartsheet"),
      addColumn: async () => missing("Smartsheet"),
      deleteColumn: async () => missing("Smartsheet"),
    };
const azureReady = Boolean(
  config.azureEndpoint && config.azureKey && config.azureDeployment,
);
const model: ModelGateway = azureReady
  ? new AzureModel({
      endpoint: config.azureEndpoint,
      apiKey: config.azureKey,
      apiVersion: config.azureVersion,
      deployment: config.azureDeployment,
    })
  : {
      complete: async () => missing("Azure OpenAI"),
      generate: async () => missing("Azure OpenAI"),
    };
const store = new Store(config.dataFile);
const executor = new Executor(store, sheets, model, {
  concurrency: config.concurrency,
});
const app = createApp({
  store,
  sheets,
  model,
  executor,
  diagnostics: {
    smartsheet: Boolean(config.smartsheetToken),
    azure: azureReady,
    deployment: config.azureDeployment || null,
    concurrency: config.concurrency,
    note: operatorNote,
  },
});
let closeFrontend: (() => Promise<void>) | undefined;
if (process.env.NODE_ENV === "production") {
  const root = resolve("dist/client");
  serveBuiltClient(app, root);
} else {
  const { createServer } = await import("vite");
  const vite = await createServer({
    server: { host: "127.0.0.1", middlewareMode: true },
    appType: "spa",
  });
  app.use(vite.middlewares);
  closeFrontend = () => vite.close();
}
const server = app.listen(config.port, "127.0.0.1", () =>
  console.log(`ChatSheetAI is available at http://127.0.0.1:${config.port}`),
);
let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  await executor.close();
  await closeFrontend?.();
  await new Promise<void>((done, reject) =>
    server.close((error) => (error ? reject(error) : done())),
  );
  store.close();
}
process.on("SIGINT", () => {
  void shutdown().catch(() => {
    process.exitCode = 1;
  });
});
process.on("SIGTERM", () => {
  void shutdown().catch(() => {
    process.exitCode = 1;
  });
});
