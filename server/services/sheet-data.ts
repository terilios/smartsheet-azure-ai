import { getSheetInfo as getSheetInfoFromAPI } from '../tools/smartsheet.js';
import { storage } from '../storage.js';

/**
 * Get sheet information using the real Smartsheet API
 * Returns formatted sheet data with columns and rows
 */
export async function getSheetInfo({ sheetId }: { sheetId: string }): Promise<any> {
  try {
    console.log(`Fetching real sheet data for sheet ID: ${sheetId}`);

    // Call the real Smartsheet API
    const sheetData = await getSheetInfoFromAPI({ sheetId });

    console.log(`Successfully retrieved sheet: ${sheetData.data.sheetName}`);
    console.log(`  - Columns: ${sheetData.data.columns.length}`);
    console.log(`  - Rows: ${sheetData.data.rows.length}`);

    return sheetData;
  } catch (error: any) {
    console.error(`Error fetching sheet data for sheet ${sheetId}:`, error);
    throw new Error(`Failed to fetch sheet data: ${error.message || 'Unknown error'}`);
  }
}

/**
 * Load sheet data and update session metadata with sheet information
 */
export async function loadSheetData(sessionId: string, sheetId: string): Promise<boolean> {
  try {
    console.log(`Loading sheet data for session ${sessionId}, sheet ${sheetId}`);

    const sheetInfo = await getSheetInfo({ sheetId });

    // Update session metadata with sheet information
    await storage.updateSessionMetadata(sessionId, {
      sheetName: sheetInfo.data.sheetName,
      totalRows: sheetInfo.data.totalRows,
      columnsCount: sheetInfo.data.columns.length,
      lastDataLoad: new Date().toISOString()
    });

    console.log(`Sheet data loaded successfully for sheet ${sheetId}: ${sheetInfo.data.sheetName}`);
    return true;
  } catch (error: any) {
    console.error("Error in loadSheetData:", error);

    // Update session with error state
    try {
      await storage.updateSessionMetadata(sessionId, {
        lastDataLoadError: error.message,
        lastDataLoadAttempt: new Date().toISOString()
      });
    } catch (metadataError) {
      console.error("Error updating session metadata:", metadataError);
    }

    return false;
  }
}

const refreshIntervals = new Map<string, NodeJS.Timeout>();

/**
 * Start periodic refresh of sheet data for a session
 * Refreshes every 5 minutes to keep data current
 */
export function startPeriodicRefresh(sessionId: string, sheetId: string): void {
  // Clear existing interval if any
  if (refreshIntervals.has(sessionId)) {
    clearInterval(refreshIntervals.get(sessionId)!);
  }

  console.log(`Starting periodic refresh for session ${sessionId}, sheet ${sheetId}`);

  // Periodically refresh sheet data every 5 minutes (300000 ms)
  const interval = setInterval(async () => {
    try {
      console.log(`Periodic refresh triggered for sheet ${sheetId}`);
      const sheetInfo = await getSheetInfo({ sheetId });

      // Update session metadata with fresh sheet data
      await storage.updateSessionMetadata(sessionId, {
        sheetName: sheetInfo.data.sheetName,
        totalRows: sheetInfo.data.totalRows,
        columnsCount: sheetInfo.data.columns.length,
        lastDataLoad: new Date().toISOString()
      });

      console.log(`Periodic refresh completed for sheet ${sheetId}: ${sheetInfo.data.sheetName}`);
    } catch (err: any) {
      console.error("Error in periodic sheet data refresh:", err);

      // Update session metadata with error information
      try {
        await storage.updateSessionMetadata(sessionId, {
          lastDataLoadError: err.message,
          lastDataLoadAttempt: new Date().toISOString()
        });
      } catch (metadataError) {
        console.error("Error updating session metadata during refresh error:", metadataError);
      }
    }
  }, 300000); // 5 minutes

  refreshIntervals.set(sessionId, interval);
}

/**
 * Stop all periodic refreshes
 * Should be called during server shutdown
 */
export function stopAllRefreshes(): void {
  console.log(`Stopping all periodic refreshes (${refreshIntervals.size} active)`);
  for (const interval of refreshIntervals.values()) {
    clearInterval(interval);
  }
  refreshIntervals.clear();
}

/**
 * Stop periodic refresh for a specific session
 */
export function stopRefresh(sessionId: string): void {
  if (refreshIntervals.has(sessionId)) {
    console.log(`Stopping periodic refresh for session ${sessionId}`);
    clearInterval(refreshIntervals.get(sessionId)!);
    refreshIntervals.delete(sessionId);
  }
}

/**
 * Get the count of active periodic refreshes
 */
export function getActiveRefreshCount(): number {
  return refreshIntervals.size;
}

export const sheetDataService = {
  getSheetInfo,
  loadSheetData,
  startPeriodicRefresh,
  stopRefresh,
  stopAllRefreshes,
  getActiveRefreshCount
};
