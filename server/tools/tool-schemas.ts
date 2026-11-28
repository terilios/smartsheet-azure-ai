import { type ChatCompletionTool } from "openai/resources/chat/completions";

/**
 * OpenAI function calling tool definitions for Smartsheet operations
 * These tools allow the AI to read and modify Smartsheet data
 * NOTE: sheetId is automatically provided by the system and should NOT be included in tool parameters
 */

export const smartsheetTools: ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "getSheetInfo",
      description: "Get detailed information about the current Smartsheet including its structure, columns, and sample data. Use this to understand what data is in the sheet before making modifications. The sheet ID is automatically provided by the system.",
      parameters: {
        type: "object",
        properties: {},
        required: []
      }
    }
  },
  {
    type: "function",
    function: {
      name: "updateCell",
      description: "Update a single cell value in the current Smartsheet. Use this for making individual cell changes. IMPORTANT: Use the columnId from getSheetInfo, not the column name/title.",
      parameters: {
        type: "object",
        properties: {
          rowId: {
            type: "string",
            description: "The ID of the row containing the cell to update (get from getSheetInfo)"
          },
          columnId: {
            type: "string",
            description: "The ID of the column to update (get from getSheetInfo - use the numeric ID, not the column title)"
          },
          value: {
            description: "The new value for the cell (can be string, number, boolean, etc.)"
          }
        },
        required: ["rowId", "columnId", "value"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "updateRow",
      description: "Update multiple cells in a single row of the current Smartsheet. Use this when you need to update several columns in the same row at once.",
      parameters: {
        type: "object",
        properties: {
          rowId: {
            type: "string",
            description: "The ID of the row to update (get from getSheetInfo)"
          },
          cells: {
            type: "array",
            description: "Array of cell updates to apply to the row",
            items: {
              type: "object",
              properties: {
                columnId: {
                  type: "string",
                  description: "The ID of the column (get from getSheetInfo)"
                },
                value: {
                  description: "The new value for this cell"
                }
              },
              required: ["columnId", "value"]
            }
          }
        },
        required: ["rowId", "cells"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "addRow",
      description: "Add a new row to the current Smartsheet. Use this to create new records. IMPORTANT: You MUST first call getSheetInfo to get the column IDs, then use those column IDs in the cells array.",
      parameters: {
        type: "object",
        properties: {
          cells: {
            type: "array",
            description: "Array of cell values for the new row. Each cell must specify a columnId (get from getSheetInfo) and a value.",
            items: {
              type: "object",
              properties: {
                columnId: {
                  type: "string",
                  description: "The ID of the column (obtain from getSheetInfo)"
                },
                value: {
                  description: "The value for this cell in the new row"
                }
              },
              required: ["columnId", "value"]
            }
          }
        },
        required: ["cells"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "addColumn",
      description: "Add a new column to the current Smartsheet. Use this to expand the sheet structure.",
      parameters: {
        type: "object",
        properties: {
          title: {
            type: "string",
            description: "The title/name for the new column"
          },
          type: {
            type: "string",
            description: "The column type",
            enum: ["TEXT_NUMBER", "DATE", "CHECKBOX", "PICKLIST", "CONTACT_LIST", "TEXT", "NUMBER"]
          },
          options: {
            type: "object",
            description: "Optional configuration for the column",
            properties: {
              index: {
                type: "number",
                description: "Position where the column should be inserted (0-based)"
              },
              validation: {
                type: "boolean",
                description: "Whether to enable validation for the column"
              },
              formula: {
                type: "string",
                description: "Formula for calculated columns"
              },
              picklistOptions: {
                type: "array",
                description: "List of options for PICKLIST columns",
                items: {
                  type: "string"
                }
              }
            }
          }
        },
        required: ["title", "type"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "deleteRow",
      description: "Delete a row from the current Smartsheet. Use this to remove records. This action cannot be undone.",
      parameters: {
        type: "object",
        properties: {
          rowId: {
            type: "string",
            description: "The ID of the row to delete"
          }
        },
        required: ["rowId"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "deleteColumn",
      description: "Delete a column from the current Smartsheet. Use this to remove unused columns. This action cannot be undone and will delete all data in that column.",
      parameters: {
        type: "object",
        properties: {
          columnId: {
            type: "string",
            description: "The ID of the column to delete"
          }
        },
        required: ["columnId"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "getRowById",
      description: "Retrieve a specific row by its ID from the current Smartsheet. Use this to get detailed information about a single row.",
      parameters: {
        type: "object",
        properties: {
          rowId: {
            type: "string",
            description: "The ID of the row to retrieve"
          }
        },
        required: ["rowId"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "filterRows",
      description: "Filter rows in the current Smartsheet based on criteria to find specific data. Use this to search for rows matching certain conditions.",
      parameters: {
        type: "object",
        properties: {
          criteria: {
            type: "array",
            description: "Array of filter conditions to apply",
            items: {
              type: "object",
              properties: {
                columnId: {
                  type: "string",
                  description: "The ID of the column to filter on"
                },
                operator: {
                  type: "string",
                  description: "The comparison operator",
                  enum: ["equals", "contains", "greaterThan", "lessThan", "isEmpty", "isNotEmpty"]
                },
                value: {
                  description: "The value to compare against (not needed for isEmpty/isNotEmpty)"
                }
              },
              required: ["columnId", "operator"]
            }
          }
        },
        required: ["criteria"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "bulkUpdate",
      description: "Update multiple rows at once in the current Smartsheet based on filter criteria. Use this for efficient batch updates.",
      parameters: {
        type: "object",
        properties: {
          criteria: {
            type: "array",
            description: "Filter criteria to select which rows to update",
            items: {
              type: "object",
              properties: {
                columnId: {
                  type: "string",
                  description: "The ID of the column to filter on"
                },
                operator: {
                  type: "string",
                  description: "The comparison operator",
                  enum: ["equals", "contains", "greaterThan", "lessThan", "isEmpty", "isNotEmpty"]
                },
                value: {
                  description: "The value to compare against"
                }
              },
              required: ["columnId", "operator"]
            }
          },
          updates: {
            type: "array",
            description: "The updates to apply to matching rows",
            items: {
              type: "object",
              properties: {
                columnId: {
                  type: "string",
                  description: "The ID or name of the column to update"
                },
                value: {
                  description: "The new value to set"
                }
              },
              required: ["columnId", "value"]
            }
          }
        },
        required: ["criteria", "updates"]
      }
    }
  }
];
