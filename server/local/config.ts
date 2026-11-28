import { config as loadEnv } from "dotenv";
import { homedir } from "node:os";
import { resolve, join } from "node:path";
import { z } from "zod";

export const operatorNote =
  "The operator has confirmed that this encrypted laptop and the configured Smartsheet and Azure endpoints are approved, with applicable BAAs validated.";
export type AppConfig = {
  port: number;
  dataFile: string;
  concurrency: number;
  smartsheetToken: string;
  smartsheetEndpoint: string;
  azureEndpoint: string;
  azureKey: string;
  azureVersion: string;
  azureDeployment: string;
};
export function readConfig(): AppConfig {
  loadEnv({
    path: process.env.CHATSHEET_ENV_FILE || resolve("server", ".env"),
    quiet: true,
  });
  const env = process.env;
  const defaultRoot =
    process.platform === "darwin"
      ? join(homedir(), "Library", "Application Support", "ChatSheetAI")
      : join(homedir(), ".local", "share", "chatsheetai");
  return {
    port: z.coerce
      .number()
      .int()
      .min(1024)
      .max(65535)
      .parse(env.PORT || 3000),
    dataFile: env.CHATSHEET_DATA_FILE || join(defaultRoot, "chatsheet.sqlite"),
    concurrency: z.coerce
      .number()
      .int()
      .min(1)
      .max(20)
      .parse(env.CHATSHEET_CONCURRENCY || 3),
    smartsheetToken: env.SMARTSHEET_ACCESS_TOKEN || "",
    smartsheetEndpoint:
      env.SMARTSHEET_API_BASE || "https://api.smartsheet.com/2.0",
    azureEndpoint: env.AZURE_OPENAI_API_BASE || env.AZURE_OPENAI_ENDPOINT || "",
    azureKey: env.AZURE_OPENAI_API_KEY || "",
    azureVersion: env.AZURE_OPENAI_API_VERSION || "2024-10-21",
    azureDeployment:
      env.AZURE_OPENAI_DEPLOYMENT || env.AZURE_OPENAI_MODEL || "",
  };
}
