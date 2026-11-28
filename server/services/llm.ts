import fetch from 'node-fetch';
import type { ChatCompletionTool } from "openai/resources/chat/completions";
import { getSheetInfo } from "./sheet-data";

// Re-export ChatCompletionTool for use in other files
export type { ChatCompletionTool };

export interface ChatMessage {
  role: string;
  content: string;
  name?: string;
}

export interface ChatCompletionOptions {
  messages: ChatMessage[];
  tools?: ChatCompletionTool[];
  preferDirect?: boolean; // Force direct Azure OpenAI, bypassing LiteLLM
}

export interface ChatCompletionResponse {
  choices: Array<{
    message: {
      role: string;
      content: string | null;
      tool_calls?: Array<{
        function: {
          name: string;
          arguments: string;
        };
      }>;
    };
  }>;
}

export interface ChatCompletionSuccess {
  success: true;
  result: ChatCompletionResponse;
}

export interface ChatCompletionError {
  success: false;
  error: Error;
  statusCode?: number;
  details?: string;
}

export type ChatCompletionReturn = ChatCompletionSuccess | ChatCompletionError;

export type CircuitBreakerResult<T> = {
  success: true;
  result: T;
} | {
  success: false;
  error: Error;
  statusCode?: number;
  details?: string;
};

/**
 * Get a chat completion using LiteLLM proxy to Azure OpenAI
 * Falls back to direct Azure OpenAI if LiteLLM fails
 */
export async function getChatCompletion(options: ChatCompletionOptions): Promise<CircuitBreakerResult<ChatCompletionResponse>> {
  const { messages, tools, preferDirect } = options;

  // Always use direct Azure OpenAI for tool calling to avoid proxy issues
  if (preferDirect || (tools && tools.length > 0)) {
    console.log('[LLM Info] Using direct Azure OpenAI for tool calling (bypassing LiteLLM)');
    return getDirectAzureOpenAICompletion(options);
  }

  // Try LiteLLM first if configured (for non-tool requests)
  if (process.env.LITELLM_API_BASE) {
    const liteLLMResult = await getLiteLLMCompletion(options);

    // If successful, return the result
    if (liteLLMResult.success) {
      return liteLLMResult;
    }

    // Otherwise, log the error and fall back to direct Azure OpenAI
    console.log(`[LLM Fallback] LiteLLM failed: ${liteLLMResult.error.message}. Falling back to direct Azure OpenAI.`);
  } else {
    console.log('[LLM Info] LITELLM_API_BASE not set, using direct Azure OpenAI');
  }

  // Fall back to direct Azure OpenAI
  return getDirectAzureOpenAICompletion(options);
}

/**
 * Get a chat completion using LiteLLM proxy
 */
async function getLiteLLMCompletion(options: ChatCompletionOptions): Promise<CircuitBreakerResult<ChatCompletionResponse>> {
  const { messages, tools } = options;

  // Use LiteLLM proxy configuration
  const config = {
    apiBase: process.env.LITELLM_API_BASE || 'http://localhost:4000',
    model: process.env.LITELLM_MODEL || 'gpt-4'
  };

  if (!config.apiBase) {
    return {
      success: false,
      error: new Error('Missing required LiteLLM configuration'),
      details: 'LITELLM_API_BASE environment variable is not set'
    };
  }

  const url = `${config.apiBase}/chat/completions`;
  const requestStartTime = Date.now();

  try {
    // Construct the payload once to ensure consistency
    const payload: Record<string, any> = {
      messages,
      max_tokens: 4000,  // Increased from 800 to allow detailed responses
      temperature: 0.7,
      model: config.model
    };
    
    // Only include tools if provided
    if (tools && tools.length > 0) {
      payload.tools = tools;
    }
    
    console.log(`[LiteLLM Request] ${new Date().toISOString()} - Model: ${config.model}`);
    console.log(`[LiteLLM Request] Payload: ${JSON.stringify(payload, null, 2)}`);
    
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });

    const responseTime = Date.now() - requestStartTime;
    console.log(`[LiteLLM Response] Status: ${response.status}, Time: ${responseTime}ms`);

    if (!response.ok) {
      const errorText = await response.text();
      let errorDetails;
      
      try {
        errorDetails = JSON.parse(errorText);
      } catch (e) {
        errorDetails = errorText;
      }
      
      console.error(`[LiteLLM Error] Status: ${response.status}, Details:`, errorDetails);
      
      // Handle specific error types
      if (response.status === 401 || response.status === 403) {
        throw new Error(`Authentication error: Invalid API key or insufficient permissions`);
      } else if (response.status === 404) {
        throw new Error(`Resource not found: Check if the LiteLLM proxy is running`);
      } else if (response.status === 429) {
        throw new Error(`Rate limit exceeded: Too many requests`);
      } else if (response.status >= 500) {
        throw new Error(`Server error: The LLM service is experiencing issues`);
      }
      
      throw new Error(`LiteLLM API error (${response.status}): ${errorText}`);
    }

    const completion = await response.json() as ChatCompletionResponse;
    console.log(`[LiteLLM Success] Received response with ${completion.choices.length} choices`);

    // Log details about the response
    if (completion.choices && completion.choices.length > 0) {
      const firstChoice = completion.choices[0];
      console.log(`[AI_RESPONSE] Message role: ${firstChoice.message?.role}`);
      console.log(`[AI_RESPONSE] Content length: ${firstChoice.message?.content?.length || 0}`);

      if (firstChoice.message?.tool_calls && firstChoice.message.tool_calls.length > 0) {
        console.log(`[AI_RESPONSE] ⚙️  Tool calls requested: ${firstChoice.message.tool_calls.length}`);
        firstChoice.message.tool_calls.forEach((tc, idx) => {
          console.log(`[AI_RESPONSE] Tool ${idx + 1}:`, tc.function.name);
          console.log(`[AI_RESPONSE] Arguments:`, tc.function.arguments);
        });
      } else {
        console.log(`[AI_RESPONSE] No tool calls in response`);
      }
    }

    return {
      success: true,
      result: completion
    };
  } catch (error) {
    // Categorize errors for better diagnostics
    let statusCode: number | undefined;
    let details: string | undefined;
    
    if (error instanceof TypeError && error.message.includes('fetch')) {
      statusCode = 503;
      details = 'Connection error: Unable to reach the LiteLLM proxy server';
      console.error('[LiteLLM Connection Error]', error.message);
    } else {
      console.error('[LiteLLM Error]', error);
    }
    
    return {
      success: false,
      error: error instanceof Error ? error : new Error(String(error)),
      statusCode,
      details
    };
  }
}

/**
 * Get a chat completion directly from Azure OpenAI
 */
async function getDirectAzureOpenAICompletion(options: ChatCompletionOptions): Promise<CircuitBreakerResult<ChatCompletionResponse>> {
  const { messages, tools } = options;

  // Use Azure OpenAI configuration
  const config = {
    apiBase: process.env.AZURE_OPENAI_API_BASE,
    apiKey: process.env.AZURE_OPENAI_API_KEY,
    apiVersion: process.env.AZURE_OPENAI_API_VERSION || '2024-08-01-preview',
    deployment: process.env.AZURE_OPENAI_DEPLOYMENT
  };

  if (!config.apiBase || !config.apiKey || !config.deployment) {
    return {
      success: false,
      error: new Error('Missing required Azure OpenAI configuration'),
      details: 'AZURE_OPENAI_API_BASE, AZURE_OPENAI_API_KEY, and AZURE_OPENAI_DEPLOYMENT environment variables are required'
    };
  }

  const url = `${config.apiBase}/openai/deployments/${config.deployment}/chat/completions?api-version=${config.apiVersion}`;
  const requestStartTime = Date.now();

  try {
    // Construct the payload once to ensure consistency
    const payload: Record<string, any> = {
      messages,
      max_completion_tokens: 4000,  // Increased from 800 to allow detailed responses
      temperature: 0.7 // Optimal for GPT-4o function calling
    };

    // Only include tools if provided
    if (tools && tools.length > 0) {
      payload.tools = tools;

      // Warn if using reasoning model with tools (o1/gpt-5 don't support function calling)
      const modelName = config.deployment || config.model || 'unknown';
      if (modelName.includes('o1') || modelName.includes('gpt-5')) {
        console.warn(`[WARNING] Model "${modelName}" does not support function calling. Tools will be ignored.`);
      }
      console.log(`[TOOL_CALLING] Using model: ${modelName} with ${tools.length} tools`);
    }

    console.log(`[Azure OpenAI Request] ${new Date().toISOString()} - Deployment: ${config.deployment}`);
    console.log(`[Azure OpenAI Request] Payload: ${JSON.stringify(payload, null, 2)}`);
    
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-key': config.apiKey
      },
      body: JSON.stringify(payload)
    });

    const responseTime = Date.now() - requestStartTime;
    console.log(`[Azure OpenAI Response] Status: ${response.status}, Time: ${responseTime}ms`);

    if (!response.ok) {
      const errorText = await response.text();
      let errorDetails;
      
      try {
        errorDetails = JSON.parse(errorText);
      } catch (e) {
        errorDetails = errorText;
      }
      
      console.error(`[Azure OpenAI Error] Status: ${response.status}, Details:`, errorDetails);
      
      // Handle specific error types
      if (response.status === 401 || response.status === 403) {
        throw new Error(`Authentication error: Invalid API key or insufficient permissions`);
      } else if (response.status === 404) {
        throw new Error(`Resource not found: Check if the deployment exists`);
      } else if (response.status === 429) {
        throw new Error(`Rate limit exceeded: Too many requests`);
      } else if (response.status >= 500) {
        throw new Error(`Server error: The Azure OpenAI service is experiencing issues`);
      }
      
      throw new Error(`Azure OpenAI API error (${response.status}): ${errorText}`);
    }

    const completion = await response.json() as ChatCompletionResponse;
    console.log(`[Azure OpenAI Success] Received response with ${completion.choices.length} choices`);

    // Log details about the response
    if (completion.choices && completion.choices.length > 0) {
      const firstChoice = completion.choices[0];
      console.log(`[AI_RESPONSE] Message role: ${firstChoice.message?.role}`);
      console.log(`[AI_RESPONSE] Content length: ${firstChoice.message?.content?.length || 0}`);

      if (firstChoice.message?.tool_calls && firstChoice.message.tool_calls.length > 0) {
        console.log(`[AI_RESPONSE] ⚙️  Tool calls requested: ${firstChoice.message.tool_calls.length}`);
        firstChoice.message.tool_calls.forEach((tc, idx) => {
          console.log(`[AI_RESPONSE] Tool ${idx + 1}:`, tc.function.name);
          console.log(`[AI_RESPONSE] Arguments:`, tc.function.arguments);
        });
      } else {
        console.log(`[AI_RESPONSE] No tool calls in response`);
      }
    }

    return {
      success: true,
      result: completion
    };
  } catch (error) {
    // Categorize errors for better diagnostics
    let statusCode: number | undefined;
    let details: string | undefined;
    
    if (error instanceof TypeError && error.message.includes('fetch')) {
      statusCode = 503;
      details = 'Connection error: Unable to reach the Azure OpenAI service';
      console.error('[Azure OpenAI Connection Error]', error.message);
    } else {
      console.error('[Azure OpenAI Error]', error);
    }
    
    return {
      success: false,
      error: error instanceof Error ? error : new Error(String(error)),
      statusCode,
      details
    };
  }
}

export function enhanceSystemPrompt(originalPrompt: string, sheetContext: string): string {
  return `${originalPrompt}\n\nSheet Context:\n${sheetContext}`;
}

export async function loadSheetData(sheetId: string): Promise<string> {
  try {
    // Use the existing sheet data service
    const sheetInfo = await getSheetInfo({ sheetId });
    
    // Format sheet data as context with IDs included
    // CRITICAL: Include column IDs so the AI can construct valid tool arguments
    // Also include editability info to prevent attempts to modify system columns
    const columnsInfo = sheetInfo.data.columns.map((column: {
      id: string,
      title: string,
      type: string,
      isEditable?: boolean,
      systemColumn?: boolean
    }) => {
      const editableStr = column.isEditable === false ? ' [READ-ONLY]' : '';
      const systemStr = column.systemColumn ? ' [SYSTEM]' : '';
      return `- "${column.title}" → columnId: ${column.id} (type: ${column.type}${editableStr}${systemStr})`;
    }).join('\n');

    // Include row IDs in sample data (reduced from 5 to 3 rows to save tokens)
    const sampleData = sheetInfo.data.rows.slice(0, 3).map((row: any) => {
      const { id, ...data } = row;
      return `rowId: ${id} → ${JSON.stringify(data)}`;
    }).join('\n');
    
    // Use compact format to reduce tokens (~60% reduction)
    return `Sheet: ${sheetInfo.data.sheetName} (ID: ${sheetId}, ${sheetInfo.data.totalRows} rows)
Columns:
${columnsInfo}
Sample Data (first 3 rows):
${sampleData}`;
  } catch (error) {
    console.error('[ERROR] Failed to load sheet data for sheet ID:', sheetId);
    console.error('[ERROR] Error details:', error);
    if (error instanceof Error) {
      console.error('[ERROR] Error message:', error.message);
      console.error('[ERROR] Stack trace:', error.stack);
    }
    return `Unable to load data for sheet ${sheetId}: ${error instanceof Error ? error.message : 'Unknown error'}`;
  }
}

export function pruneConversationMessages(
  messages: ChatMessage[],
  maxTokens: number = 4000
): ChatMessage[] {
  const estimateTokens = (text: string) => Math.ceil(text.length / 4);
  const systemMessages = messages.filter(msg => msg.role === 'system');
  const nonSystemMessages = messages.filter(msg => msg.role !== 'system');
  const systemTokens = systemMessages.reduce((sum, msg) => sum + estimateTokens(msg.content), 0);
  const availableTokens = maxTokens - systemTokens;
  const prunedMessages: ChatMessage[] = [];
  let totalTokens = 0;
  for (let i = nonSystemMessages.length - 1; i >= 0; i--) {
    const msgTokens = estimateTokens(nonSystemMessages[i].content);
    if (totalTokens + msgTokens <= availableTokens) {
      prunedMessages.unshift(nonSystemMessages[i]);
      totalTokens += msgTokens;
    } else {
      break;
    }
  }
  return [...systemMessages, ...prunedMessages];
}

export default {
  getChatCompletion,
  enhanceSystemPrompt,
  loadSheetData,
  pruneConversationMessages
};
