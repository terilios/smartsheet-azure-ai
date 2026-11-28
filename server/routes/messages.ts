import { Router } from "express";
import { z } from "zod";
import { storage } from "../storage.js";
import {
  getChatCompletion,
  type ChatMessage,
  type ChatCompletionTool,
  enhanceSystemPrompt,
  loadSheetData,
  pruneConversationMessages
} from "../services/llm.js";
import { type Message } from "@shared/schema";
import {
  getSheetInfo,
  verifySheetAccess,
  type FilterCriteria
} from "../tools/smartsheet.js";
import crypto from "crypto";
import { toolExecutor } from "../utils/tool-executor.js";
import { smartsheetTools } from "../tools/tool-schemas.js";

const router = Router();

/**
 * Helper to identify write operations that modify sheet data
 * These tools require context invalidation to keep data fresh
 */
const WRITE_TOOLS = new Set([
  'updateCell',
  'updateRow',
  'addRow',
  'deleteRow',
  'addColumn',
  'deleteColumn',
  'updateColumn',
  'bulkUpdate'
]);

function isWriteTool(toolName: string): boolean {
  return WRITE_TOOLS.has(toolName);
}

// GET /api/messages - Get messages for a session
router.get("/", async (req, res) => {
  const sessionId = req.query.sessionId as string;
  
  if (!sessionId) {
    return res.status(400).json({
      success: false,
      error: "sessionId is required"
    });
  }

  try {
    const messages = await storage.getMessages(sessionId);
    res.json(messages);
  } catch (error) {
    console.error("Error getting messages:", error);
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : "Unknown error"
    });
  }
});

// POST /api/messages - Send a new message and get AI response
router.post("/", async (req, res) => {
  const { content, metadata } = req.body;
  
  if (!content || content.trim() === "") {
    return res.status(400).json({
      success: false,
      error: "content is required"
    });
  }

  if (!metadata || !metadata.sessionId) {
    return res.status(400).json({
      success: false,
      error: "metadata.sessionId is required"
    });
  }

  const sessionId = metadata.sessionId;

  try {
    // Get session to verify it exists
    const session = await storage.getSession(sessionId);
    if (!session) {
      return res.status(404).json({
        success: false,
        error: "Session not found"
      });
    }

    // Use sheetId from metadata, or fallback to session's sheetId
    const sheetId = metadata.sheetId || session.sheetId;

    if (!sheetId) {
      return res.status(400).json({
        success: false,
        error: "Sheet ID not found in metadata or session"
      });
    }

    // Add user message to storage
    const userMessage: Message = {
      role: "user",
      content,
      metadata: {
        ...metadata,
        id: crypto.randomUUID(),
        type: "USER",
        timestamp: new Date().toISOString()
      }
    };
    
    await storage.addMessage(sessionId, userMessage);

    // Get all messages for context
    const allMessages = await storage.getMessages(sessionId);
    
    // Check if we need to fetch fresh sheet data for context
    let sheetData = null;
    const isDataQuery = content.toLowerCase().includes("column") ||
                        content.toLowerCase().includes("row") ||
                        content.toLowerCase().includes("data") ||
                        content.toLowerCase().includes("sheet") ||
                        content.toLowerCase().includes("summarize") ||
                        content.toLowerCase().includes("find") ||
                        content.toLowerCase().includes("show") ||
                        content.toLowerCase().includes("getsheetinfo");
    
    if (isDataQuery && sheetId) {
      try {
        console.log(`Fetching sheet info for sheet ID: ${sheetId} based on query: "${content}"`);
        const hasAccess = await verifySheetAccess(sheetId);
        if (!hasAccess) {
          throw new Error(`Unable to access sheet with ID: ${sheetId}. Please check your permissions.`);
        }
        try {
          const sheetInfo = await getSheetInfo({ sheetId });
          sheetData = sheetInfo.data;
          if (content.toLowerCase() === "getsheetinfo") {
            const systemResponse: Message = {
              role: "assistant",
              content: `I've retrieved the sheet information. The sheet "${sheetData.sheetName}" has ${sheetData.columns.length} columns and ${sheetData.rows.length} rows.`,
              metadata: {
                id: crypto.randomUUID(),
                type: "ASSISTANT",
                timestamp: new Date().toISOString(),
                sessionId,
                status: "complete"
              }
            };
            await storage.addMessage(sessionId, systemResponse);
          }
          await storage.updateSessionMetadata(sessionId, {
            sheetData: {
              columns: sheetData.columns,
              sampleData: sheetData.rows.slice(0, 5),
              sheetName: sheetData.sheetName,
              totalRows: sheetData.totalRows,
              lastUpdated: new Date().toISOString()
            }
          });
        } catch (sheetError) {
          console.error("Error getting sheet data:", sheetError);
          throw new Error(`Failed to retrieve sheet data: ${sheetError instanceof Error ? sheetError.message : "Unknown error"}`);
        }
      } catch (error) {
        console.error("Error fetching sheet info:", error);
        if (content.toLowerCase() === "getsheetinfo") {
          const errorMessage: Message = {
            role: "assistant",
            content: `I'm sorry, I encountered an error retrieving the sheet information: ${error instanceof Error ? error.message : "Unknown error"}. Please verify the sheet ID and your access permissions.`,
            metadata: {
              id: crypto.randomUUID(),
              type: "ERROR",
              timestamp: new Date().toISOString(),
              sessionId,
              status: "error",
              error: error instanceof Error ? error.message : "Unknown error"
            }
          };
          await storage.addMessage(sessionId, errorMessage);
          return res.status(500).json(errorMessage);
        }
        console.log("Continuing with stored metadata due to error fetching fresh data");
      }
    }

    // Format messages for LLM
    const chatMessages: ChatMessage[] = allMessages.map(msg => ({
      role: msg.role || "user",
      content: msg.content,
      name: msg.name
    }));

    // Integrate LLM context enhancement:
    console.log(`[Context Loading] Loading sheet context for sheetId: ${sheetId}`);
    const defaultSystemContent = `You are a helpful AI assistant that can both analyze AND modify Smartsheet data.

IMPORTANT: You have access to detailed sheet information AND tools to make changes.

Available Tools:
• getSheetInfo - Get full sheet structure and data
• updateCell - Update a single cell value
• addRow - Add new rows to the sheet
• deleteRow - Remove rows from the sheet
• addColumn - Add new columns
• deleteColumn - Remove columns
• filterRows - Search for rows matching criteria
• bulkUpdate - Update multiple rows at once
• getRowById - Get details of a specific row
• updateRow - Update multiple cells in one row

🔑 CRITICAL RULE - Always Use IDs, Never Names:
• ALL tool calls MUST use columnId and rowId (numeric IDs from sheet context)
• NEVER send column titles/names to tools - only use the numeric column IDs
• The sheet context provides both titles and IDs - always use the ID value
• Example: "Priority" column has id: 7234567890123 → use columnId: "7234567890123"
• Example: Row with data has id: 1234567890123 → use rowId: "1234567890123"

When the user asks you to make changes:
1. Use the sheet context below to understand the current structure
2. Identify the correct columnId and rowId from the context (use IDs, not names!)
3. Use the appropriate tool(s) to make the requested changes
4. Confirm what you changed and provide details

When answering questions:
- Reference specific data from the sheet context provided below
- Be specific and detailed in your responses
- If asked what the sheet is for, analyze the column names and sample data
- Always base your answers on the actual sheet data provided

Important: The sheet context below shows the current state. When you use tools to make changes, those changes happen in real-time in Smartsheet.

Sheet ID: ${sheetId}`;
    const systemMessageIndex = chatMessages.findIndex(msg => msg.role === "system");
    const originalSystemContent = systemMessageIndex !== -1 ? chatMessages[systemMessageIndex].content : defaultSystemContent;

    // Use pre-loaded sheet context from session metadata (if available and fresh)
    let sheetContext = "";
    if (sheetId) {
      const session = await storage.getSession(sessionId);
      const sessionMetadata = session?.metadata as Record<string, any> | null;

      if (sessionMetadata?.sheetContext && sessionMetadata?.sheetContextTimestamp) {
        const cacheAge = Date.now() - new Date(sessionMetadata.sheetContextTimestamp).getTime();
        const cacheMaxAge = 5 * 60 * 1000; // 5 minutes

        if (cacheAge < cacheMaxAge) {
          console.log(`[Context Loading] Using pre-loaded sheet context (age: ${Math.round(cacheAge/1000)}s)`);
          sheetContext = sessionMetadata.sheetContext;
        } else {
          console.log(`[Context Loading] Sheet context stale (age: ${Math.round(cacheAge/1000)}s), refreshing...`);
          sheetContext = await loadSheetData(sheetId);
          await storage.updateSessionMetadata(sessionId, {
            sheetContext,
            sheetContextTimestamp: new Date().toISOString()
          });
        }
      } else {
        console.log(`[Context Loading] No pre-loaded context, loading now...`);
        sheetContext = await loadSheetData(sheetId);
        await storage.updateSessionMetadata(sessionId, {
          sheetContext,
          sheetContextTimestamp: new Date().toISOString()
        });
      }
    }

    console.log(`[Context Loading] Sheet context: ${sheetContext ? `${sheetContext.length} chars` : 'EMPTY'}`);
    const enhancedSystemContent = sheetContext ? enhanceSystemPrompt(originalSystemContent, sheetContext) : originalSystemContent;
    console.log(`[Context Loading] System prompt enhanced: ${enhancedSystemContent.length} characters`);
    if (systemMessageIndex !== -1) {
      chatMessages[systemMessageIndex].content = enhancedSystemContent;
    } else {
      chatMessages.unshift({
        role: "system",
        content: enhancedSystemContent,
        name: undefined
      });
    }
    
    // Prune conversation messages to manage context length
    // Increased from 4000 to 8000 to give model more working memory for tool planning
    const prunedMessages = pruneConversationMessages(chatMessages, 8000);

    // Diagnostic logging for context debugging
    const systemMsg = prunedMessages.find(m => m.role === 'system');
    const systemTokenEstimate = systemMsg ? Math.ceil(systemMsg.content.length / 4) : 0;
    const totalTokenEstimate = prunedMessages.reduce((sum, msg) => sum + Math.ceil(msg.content.length / 4), 0);
    console.log(`[CONTEXT_DEBUG] ========== CONTEXT ANALYSIS ==========`);
    console.log(`[CONTEXT_DEBUG] System message tokens: ~${systemTokenEstimate}`);
    console.log(`[CONTEXT_DEBUG] Total estimated tokens: ~${totalTokenEstimate}`);
    console.log(`[CONTEXT_DEBUG] Messages before pruning: ${chatMessages.length}`);
    console.log(`[CONTEXT_DEBUG] Messages after pruning: ${prunedMessages.length}`);
    console.log(`[CONTEXT_DEBUG] Sheet context included: ${sheetContext ? 'YES' : 'NO'}`);
    console.log(`[CONTEXT_DEBUG] Sheet context size: ${sheetContext ? sheetContext.length : 0} chars (~${sheetContext ? Math.ceil(sheetContext.length / 4) : 0} tokens)`);
    console.log(`[CONTEXT_DEBUG] ========================================`);

    // Get AI response with full Smartsheet tool access
    console.log(`[Tool Calling] Enabling ${smartsheetTools.length} Smartsheet tools for AI`);
    const completion = await getChatCompletion({
      messages: prunedMessages,
      tools: smartsheetTools // Enable all Smartsheet manipulation tools
    });

    if (!completion.success) {
      const errorMessage: Message = {
        role: "assistant",
        content: "I'm sorry, I encountered an error processing your request. Please try again later.",
        metadata: {
          id: crypto.randomUUID(),
          type: "ERROR",
          timestamp: new Date().toISOString(),
          sessionId,
          status: "error",
          error: completion.error.message
        }
      };
      await storage.addMessage(sessionId, errorMessage);
      return res.status(500).json(errorMessage);
    }

    // Debug logging for Azure OpenAI response
    console.log('[DEBUG] Full Azure OpenAI response:', JSON.stringify(completion.result, null, 2));
    const assistantMessage = completion.result.choices[0].message;
    console.log('[DEBUG] Assistant message content:', assistantMessage.content);
    console.log('[DEBUG] Content length:', assistantMessage.content?.length || 0);
    console.log('[DEBUG] Finish reason:', completion.result.choices[0].finish_reason);

    if (assistantMessage.tool_calls && assistantMessage.tool_calls.length > 0) {
      console.log(`[TOOL_EXEC] Azure OpenAI requested ${assistantMessage.tool_calls.length} tool call(s)`);
      assistantMessage.tool_calls.forEach((tc, idx) => {
        console.log(`[TOOL_EXEC] Tool ${idx + 1}: ${tc.function.name}`);
        console.log(`[TOOL_EXEC] Raw arguments: ${tc.function.arguments}`);
      });

      const toolResults = await Promise.all(
        assistantMessage.tool_calls.map(async (toolCall, index) => {
          const { name, arguments: argsJson } = toolCall.function;
          console.log(`[TOOL_EXEC] Executing tool ${index + 1}/${assistantMessage.tool_calls!.length}: ${name}`);
          let args;
          try {
            args = JSON.parse(argsJson);
            console.log(`[TOOL_EXEC] Parsed arguments for ${name}:`, JSON.stringify(args, null, 2));
          } catch (parseError) {
            console.error(`[TOOL_EXEC] ❌ Error parsing arguments for tool ${name}:`, parseError);
            console.error(`[TOOL_EXEC] Raw JSON that failed to parse: ${argsJson}`);
            return {
              toolCall,
              result: {
                success: false,
                error: {
                  message: `Invalid JSON in arguments: ${parseError instanceof Error ? parseError.message : String(parseError)}`,
                  code: "INVALID_ARGUMENTS"
                }
              }
            };
          }

          console.log(`[TOOL_EXEC] Calling toolExecutor.executeToolCall(sheetId: ${sheetId}, name: ${name}, args: ${JSON.stringify(args)})`);
          const result = await toolExecutor.executeToolCall(sheetId, name, args);

          if (result.success) {
            console.log(`[TOOL_EXEC] ✓ Tool ${name} succeeded:`, JSON.stringify(result.data, null, 2));

            // Invalidate cached sheet context after write operations
            if (isWriteTool(name)) {
              try {
                await storage.updateSessionMetadata(sessionId, {
                  sheetContextTimestamp: null  // Force reload on next message
                });
                console.log(`[CONTEXT] Invalidated sheet context after write operation: ${name}`);
              } catch (invalidationError) {
                console.error(`[CONTEXT] Failed to invalidate context:`, invalidationError);
                // Continue execution even if invalidation fails
              }
            }
          } else {
            console.error(`[TOOL_EXEC] ✗ Tool ${name} failed:`, result.error);
          }

          return { toolCall, result };
        })
      );
      const toolResultMessages = toolResults.map(({ toolCall, result }) => {
        let content;
        if (result.success) {
          content = JSON.stringify({ status: "success", data: result.data });
        } else {
          content = JSON.stringify({ status: "error", error: result.error?.message || "Unknown error", code: result.error?.code, details: result.error?.details });
        }
        return {
          role: "function",
          name: toolCall.function.name,
          content
        };
      });

      console.log(`[TOOL_EXEC] Summary: ${toolResults.filter(r => r.result.success).length}/${toolResults.length} tools succeeded`);
      console.log(`[TOOL_EXEC] Sending tool results back to AI for follow-up response`);

      const updatedMessages = [
        ...chatMessages,
        { role: assistantMessage.role, content: assistantMessage.content || "" },
        ...toolResultMessages.map(msg => ({ role: msg.role, content: msg.content || "", name: msg.name }))
      ];

      console.log(`[TOOL_EXEC] Making follow-up LLM call with ${updatedMessages.length} messages (including tool results)`);
      const followUpCompletion = await getChatCompletion({ messages: updatedMessages, tools: smartsheetTools });

      if (!followUpCompletion.success) {
        console.error(`[TOOL_EXEC] ❌ Follow-up completion failed:`, followUpCompletion.error);
        console.error(`[TOOL_EXEC] Error details:`, followUpCompletion.details);

        // Don't throw - instead return a helpful message indicating partial success
        // The tools were executed successfully, we just couldn't generate a nice summary
        const toolSummary = toolResults.map(({ toolCall, result }) =>
          `- ${toolCall.function.name}: ${result.success ? 'Success' : 'Failed'}`
        ).join('\n');

        const errorMessage: Message = {
          role: "assistant",
          content: `I executed the following operations:\n${toolSummary}\n\nHowever, I encountered an issue generating a detailed response. The operations may have completed successfully. Please check the sheet to verify the changes.`,
          metadata: {
            id: crypto.randomUUID(),
            type: "ASSISTANT",
            timestamp: new Date().toISOString(),
            sessionId,
            status: "partial_success"
          }
        };

        await storage.addMessage(sessionId, errorMessage);
        console.log(`[TOOL_EXEC] Stored partial success message despite follow-up failure`);

        const clientResponse = {
          ...errorMessage,
          toolResults: toolResults.map(({ toolCall, result }) => ({
            tool: toolCall.function.name,
            success: result.success,
            result: result.success ? result.data : undefined,
            error: result.success ? undefined : result.error?.message
          }))
        };

        return res.json(clientResponse);
      }

      const followUpMessage = followUpCompletion.result.choices[0].message;
      console.log(`[TOOL_EXEC] Follow-up response received: ${followUpMessage.content?.substring(0, 100)}...`);

      const responseMessage: Message = {
        role: "assistant",
        content: followUpMessage.content || "I've processed your request.",
        metadata: {
          id: crypto.randomUUID(),
          type: "ASSISTANT",
          timestamp: new Date().toISOString(),
          sessionId,
          status: "complete"
        }
      };

      await storage.addMessage(sessionId, responseMessage);
      console.log(`[TOOL_EXEC] Response message stored and ready to send to client`);

      const clientResponse = {
        ...responseMessage,
        toolResults: toolResults.map(({ toolCall, result }) => ({
          tool: toolCall.function.name,
          success: result.success,
          result: result.success ? result.data : undefined,
          error: result.success ? undefined : result.error?.message
        }))
      };

      console.log(`[TOOL_EXEC] Sending response to client with ${clientResponse.toolResults.length} tool results`);
      return res.json(clientResponse);
    } else {
      // Check for empty or null content and provide better diagnostics
      let finalContent = assistantMessage.content;

      if (!finalContent || finalContent.trim() === '') {
        console.error('[ERROR] Azure OpenAI returned empty content');
        console.error('[ERROR] Full message object:', JSON.stringify(assistantMessage, null, 2));
        console.error('[ERROR] Finish reason:', completion.result.choices[0].finish_reason);

        const finishReason = completion.result.choices[0].finish_reason;
        finalContent = `I received an empty response from the AI service (finish_reason: ${finishReason}). This might indicate a content filtering issue or model configuration problem. Please try rephrasing your question or check the server logs for more details.`;
      }

      const responseMessage: Message = {
        role: "assistant",
        content: finalContent,
        metadata: {
          id: crypto.randomUUID(),
          type: "ASSISTANT",
          timestamp: new Date().toISOString(),
          sessionId,
          status: "complete"
        }
      };
      await storage.addMessage(sessionId, responseMessage);
      return res.json(responseMessage);
    }
  } catch (error) {
    console.error("Error processing message:", error);
    const errorMessage: Message = {
      role: "assistant",
      content: "I'm sorry, I encountered an error processing your request. Please try again later.",
      metadata: {
        id: crypto.randomUUID(),
        type: "ERROR",
        timestamp: new Date().toISOString(),
        sessionId,
        status: "error",
        error: error instanceof Error ? error.message : "Unknown error"
      }
    };
    try {
      await storage.addMessage(sessionId, errorMessage);
    } catch (storageError) {
      console.error("Error saving error message:", storageError);
    }
    res.status(500).json(errorMessage);
  }
});

// DELETE /api/messages - Clear messages for a session
router.delete("/", async (req, res) => {
  const sessionId = req.query.sessionId as string;
  
  if (!sessionId) {
    return res.status(400).json({
      success: false,
      error: "sessionId is required"
    });
  }

  try {
    await storage.clearMessages(sessionId);
    res.json({
      success: true,
      message: "Messages cleared successfully"
    });
  } catch (error) {
    console.error("Error clearing messages:", error);
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : "Unknown error"
    });
  }
});

export default router;
