import type {
  ChatCompletionMessage,
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources/chat/completions";
import type {
  CellValue,
  OperationPlan,
  Change,
  SheetCell,
} from "../../shared/local.js";
export type GenerationInput = {
  prompt: string;
  sources: Record<string, CellValue>;
  targets: { key: string; title: string; type: string; options?: string[] }[];
};
export interface ModelGateway {
  complete(
    messages: ChatCompletionMessageParam[],
    tools?: ChatCompletionTool[],
  ): Promise<ChatCompletionMessage>;
  generate(input: GenerationInput): Promise<Record<string, CellValue>>;
}
export type PlanInput = {
  expectedVersion?: number;
  sheetId: string;
  title: string;
  changes: Change[];
  source: "chat" | "batch" | "manual";
  conversationId?: string;
  runId?: string;
  sourceCells?: { rowId: string; cell: SheetCell }[];
};
export interface ProposalWriter {
  createPlan(input: PlanInput): Promise<OperationPlan>;
}
