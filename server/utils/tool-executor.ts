import {
  executeToolWithRetry,
  ToolResult,
  ToolErrorCode,
  createToolError,
  createToolSuccess
} from './tool-retry';
import {
  getSheetInfo,
  updateCell,
  addColumn,
  deleteColumn,
  updateColumn,
  getRowById,
  deleteRow,
  addRow,
  updateRow,
  filterRows,
  bulkUpdate,
  type FilterCriteria
} from "../tools/smartsheet.js";
import { WebSocketService } from "../services/websocket.js";

/**
 * ToolExecutor class for handling tool calls with standardized error handling and retry logic
 */
export class ToolExecutor {
  /**
   * Execute a tool call with standardized error handling and retry logic
   */
  async executeToolCall(sheetId: string, name: string, args: any): Promise<ToolResult> {
    console.log(`[TOOL_EXECUTOR] ========== EXECUTING TOOL: ${name} ==========`);
    console.log(`[TOOL_EXECUTOR] Sheet ID: ${sheetId}`);
    console.log(`[TOOL_EXECUTOR] Arguments:`, JSON.stringify(args, null, 2));

    // Enhanced logging for destructive operations
    if (['deleteRow', 'deleteColumn', 'bulkUpdate'].includes(name)) {
      console.warn(`[DESTRUCTIVE_OP] ⚠️  ${name.toUpperCase()} operation requested`);
      console.warn(`[DESTRUCTIVE_OP] Sheet: ${sheetId}`);
      console.warn(`[DESTRUCTIVE_OP] Args:`, JSON.stringify(args, null, 2));

      // Warn about bulk deletions
      if (name === 'bulkUpdate' && args.criteria) {
        console.warn(`[DESTRUCTIVE_OP] ⚠️  BULK UPDATE - May affect multiple rows based on criteria`);
      }
    }

    try {
      let result: ToolResult;

      switch (name) {
        case "getColumnData":
          console.log(`[TOOL_EXECUTOR] Matched case: getColumnData`);
          result = await this.executeGetColumnData(sheetId, args);
          break;
        case "updateCell":
          console.log(`[TOOL_EXECUTOR] Matched case: updateCell`);
          result = await this.executeUpdateCell(sheetId, args);
          break;
        case "addColumn":
          console.log(`[TOOL_EXECUTOR] Matched case: addColumn`);
          result = await this.executeAddColumn(sheetId, args);
          break;
        case "deleteColumn":
          console.log(`[TOOL_EXECUTOR] Matched case: deleteColumn`);
          result = await this.executeDeleteColumn(sheetId, args);
          break;
        case "updateColumn":
          console.log(`[TOOL_EXECUTOR] Matched case: updateColumn`);
          result = await this.executeUpdateColumn(sheetId, args);
          break;
        case "getRowById":
          console.log(`[TOOL_EXECUTOR] Matched case: getRowById`);
          result = await this.executeGetRowById(sheetId, args);
          break;
        case "deleteRow":
          console.log(`[TOOL_EXECUTOR] Matched case: deleteRow`);
          result = await this.executeDeleteRow(sheetId, args);
          break;
        case "addRow":
          console.log(`[TOOL_EXECUTOR] Matched case: addRow`);
          result = await this.executeAddRow(sheetId, args);
          break;
        case "filterRows":
          console.log(`[TOOL_EXECUTOR] Matched case: filterRows`);
          result = await this.executeFilterRows(sheetId, args);
          break;
        case "bulkUpdate":
          console.log(`[TOOL_EXECUTOR] Matched case: bulkUpdate`);
          result = await this.executeBulkUpdate(sheetId, args);
          break;
        case "getSheetInfo":
          console.log(`[TOOL_EXECUTOR] Matched case: getSheetInfo`);
          result = await this.executeGetSheetInfo(sheetId, args);
          break;
        case "updateRow":
          console.log(`[TOOL_EXECUTOR] Matched case: updateRow`);
          result = await this.executeUpdateRow(sheetId, args);
          break;
        default:
          console.error(`[TOOL_EXECUTOR] ❌ Unknown tool name: ${name}`);
          result = createToolError(
            `Unknown tool: ${name}`,
            ToolErrorCode.INVALID_ARGUMENTS
          );
          break;
      }

      if (result.success) {
        console.log(`[TOOL_EXECUTOR] ✓ Tool ${name} completed successfully`);
        console.log(`[TOOL_EXECUTOR] Result data:`, JSON.stringify(result.data, null, 2));

        // Enhanced confirmation for destructive operations
        if (['deleteRow', 'deleteColumn', 'bulkUpdate'].includes(name)) {
          console.warn(`[DESTRUCTIVE_OP] ✓ ${name.toUpperCase()} completed successfully`);
          if (name === 'deleteRow') {
            console.warn(`[DESTRUCTIVE_OP] Deleted row ID: ${args.rowId}`);
          } else if (name === 'deleteColumn') {
            console.warn(`[DESTRUCTIVE_OP] Deleted column ID: ${args.columnId}`);
          } else if (name === 'bulkUpdate') {
            console.warn(`[DESTRUCTIVE_OP] Bulk update completed - check result for affected row count`);
          }
        }
      } else {
        console.error(`[TOOL_EXECUTOR] ✗ Tool ${name} failed`);
        console.error(`[TOOL_EXECUTOR] Error:`, result.error);
      }

      console.log(`[TOOL_EXECUTOR] ========== TOOL EXECUTION COMPLETE ==========`);
      return result;

    } catch (error) {
      console.error(`[TOOL_EXECUTOR] ❌ EXCEPTION during tool ${name} execution:`, error);
      console.error(`[TOOL_EXECUTOR] Error stack:`, error instanceof Error ? error.stack : 'No stack trace');
      const errorResult = createToolError(
        error instanceof Error ? error.message : String(error),
        ToolErrorCode.UNKNOWN_ERROR,
        error
      );
      console.log(`[TOOL_EXECUTOR] ========== TOOL EXECUTION FAILED ==========`);
      return errorResult;
    }
  }
  
  /**
   * Validate required arguments for a tool call
   */
  private validateArgs(args: any, requiredArgs: string[]): ToolResult | null {
    for (const arg of requiredArgs) {
      if (args[arg] === undefined) {
        return createToolError(
          `Missing required argument: ${arg}`,
          ToolErrorCode.INVALID_ARGUMENTS
        );
      }
    }
    return null;
  }
  
  /**
   * Execute getColumnData tool with retry logic
   */
  private async executeGetColumnData(sheetId: string, args: { columnName: string }): Promise<ToolResult> {
    // Validate arguments
    const validationError = this.validateArgs(args, ['columnName']);
    if (validationError) return validationError;
    
    return await executeToolWithRetry(async () => {
      // Get sheet info to find column ID
      const sheetInfo = await getSheetInfo({ sheetId });
      const column = sheetInfo.data.columns.find((col: any) => col.title === args.columnName);
      
      if (!column) {
        throw new Error(`Column "${args.columnName}" not found in sheet`);
      }
      
      // Extract column data from rows
      const values = sheetInfo.data.rows.map((row: any) => row[args.columnName]);
      
      return {
        columnName: args.columnName,
        columnId: column.id,
        values
      };
    }, 'getColumnData');
  }
  
  /**
   * Execute updateCell tool with retry logic
   */
  private async executeUpdateCell(sheetId: string, args: { rowId: string | number, columnId: string | number, value: any }): Promise<ToolResult> {
    // Validate arguments
    const validationError = this.validateArgs(args, ['rowId', 'columnId', 'value']);
    if (validationError) return validationError;

    const result = await executeToolWithRetry(async () => {
      return await updateCell(sheetId, args.rowId, args.columnId, args.value);
    }, 'updateCell');

    if (result.success) {
      // Notify clients of the update via WebSocket
      try {
        const wsService = WebSocketService.getInstance();
        // Note: WebSocket expects columnId for consistency
        wsService.broadcastCellUpdate(sheetId, args.rowId, args.columnId, args.value);
      } catch (wsError) {
        console.error("Error broadcasting cell update:", wsError);
        // Continue even if WebSocket notification fails
      }
    }

    return result;
  }
  
  /**
   * Execute addColumn tool with retry logic
   */
  private async executeAddColumn(sheetId: string, args: { title: string, type: string, options?: any }): Promise<ToolResult> {
    // Validate arguments
    const validationError = this.validateArgs(args, ['title', 'type']);
    if (validationError) return validationError;
    
    return await executeToolWithRetry(async () => {
      return await addColumn(sheetId, args.title, args.type as any, args.options);
    }, 'addColumn');
  }
  
  /**
   * Execute deleteColumn tool with retry logic
   */
  private async executeDeleteColumn(sheetId: string, args: { columnId: string }): Promise<ToolResult> {
    // Validate arguments
    const validationError = this.validateArgs(args, ['columnId']);
    if (validationError) return validationError;
    
    return await executeToolWithRetry(async () => {
      return await deleteColumn(sheetId, args.columnId);
    }, 'deleteColumn');
  }
  
  /**
   * Execute updateColumn tool with retry logic
   */
  private async executeUpdateColumn(sheetId: string, args: { columnId: string, updates: any }): Promise<ToolResult> {
    // Validate arguments
    const validationError = this.validateArgs(args, ['columnId', 'updates']);
    if (validationError) return validationError;
    
    return await executeToolWithRetry(async () => {
      return await updateColumn(sheetId, args.columnId, args.updates);
    }, 'updateColumn');
  }
  
  /**
   * Execute getRowById tool with retry logic
   */
  private async executeGetRowById(sheetId: string, args: { rowId: string }): Promise<ToolResult> {
    // Validate arguments
    const validationError = this.validateArgs(args, ['rowId']);
    if (validationError) return validationError;
    
    return await executeToolWithRetry(async () => {
      return await getRowById(sheetId, args.rowId);
    }, 'getRowById');
  }
  
  /**
   * Execute deleteRow tool with retry logic
   */
  private async executeDeleteRow(sheetId: string, args: { rowId: string }): Promise<ToolResult> {
    // Validate arguments
    const validationError = this.validateArgs(args, ['rowId']);
    if (validationError) return validationError;
    
    return await executeToolWithRetry(async () => {
      return await deleteRow(sheetId, args.rowId);
    }, 'deleteRow');
  }
  
  /**
   * Execute addRow tool with retry logic
   */
  private async executeAddRow(sheetId: string, args: { cells: { columnId: string | number, value: any }[] }): Promise<ToolResult> {
    console.log(`[TOOL_EXECUTOR:addRow] Validating arguments...`);
    console.log(`[TOOL_EXECUTOR:addRow] Cells array:`, JSON.stringify(args.cells, null, 2));

    // Validate arguments
    const validationError = this.validateArgs(args, ['cells']);
    if (validationError) {
      console.error(`[TOOL_EXECUTOR:addRow] ❌ Validation failed:`, validationError);
      return validationError;
    }

    console.log(`[TOOL_EXECUTOR:addRow] ✓ Validation passed`);
    console.log(`[TOOL_EXECUTOR:addRow] Calling addRow with ${args.cells.length} cell(s)`);

    const result = await executeToolWithRetry(async () => {
      return await addRow(sheetId, args.cells);
    }, 'addRow');

    if (result.success) {
      console.log(`[TOOL_EXECUTOR:addRow] ✓ addRow completed successfully`);
    } else {
      console.error(`[TOOL_EXECUTOR:addRow] ✗ addRow failed:`, result.error);
    }

    return result;
  }
  
  /**
   * Execute filterRows tool with retry logic
   */
  private async executeFilterRows(sheetId: string, args: { criteria: FilterCriteria[] }): Promise<ToolResult> {
    // Validate arguments
    const validationError = this.validateArgs(args, ['criteria']);
    if (validationError) return validationError;
    
    return await executeToolWithRetry(async () => {
      return await filterRows(sheetId, args.criteria);
    }, 'filterRows');
  }
  
  /**
   * Execute bulkUpdate tool with retry logic
   */
  private async executeBulkUpdate(sheetId: string, args: { criteria: FilterCriteria[], updates: { columnId: string, value: any }[] }): Promise<ToolResult> {
    // Validate arguments
    const validationError = this.validateArgs(args, ['criteria', 'updates']);
    if (validationError) return validationError;

    return await executeToolWithRetry(async () => {
      return await bulkUpdate(sheetId, args.criteria, args.updates);
    }, 'bulkUpdate');
  }

  /**
   * Execute getSheetInfo tool with retry logic
   */
  private async executeGetSheetInfo(sheetId: string, args: {}): Promise<ToolResult> {
    console.log(`[TOOL_EXECUTOR:getSheetInfo] Getting sheet info for sheet: ${sheetId}`);

    return await executeToolWithRetry(async () => {
      return await getSheetInfo({ sheetId });
    }, 'getSheetInfo');
  }

  /**
   * Execute updateRow tool with retry logic
   */
  private async executeUpdateRow(sheetId: string, args: { rowId: string | number, cells: { columnId: string | number, value: any }[] }): Promise<ToolResult> {
    console.log(`[TOOL_EXECUTOR:updateRow] Validating arguments...`);
    console.log(`[TOOL_EXECUTOR:updateRow] Row ID: ${args.rowId}`);
    console.log(`[TOOL_EXECUTOR:updateRow] Cells:`, JSON.stringify(args.cells, null, 2));

    // Validate arguments
    const validationError = this.validateArgs(args, ['rowId', 'cells']);
    if (validationError) {
      console.error(`[TOOL_EXECUTOR:updateRow] ❌ Validation failed:`, validationError);
      return validationError;
    }

    console.log(`[TOOL_EXECUTOR:updateRow] ✓ Validation passed`);
    console.log(`[TOOL_EXECUTOR:updateRow] Calling updateRow...`);

    const result = await executeToolWithRetry(async () => {
      return await updateRow(sheetId, args.rowId, args.cells);
    }, 'updateRow');

    if (result.success) {
      console.log(`[TOOL_EXECUTOR:updateRow] ✓ updateRow completed successfully`);
    } else {
      console.error(`[TOOL_EXECUTOR:updateRow] ✗ updateRow failed:`, result.error);
    }

    return result;
  }
}

// Export singleton instance
export const toolExecutor = new ToolExecutor();