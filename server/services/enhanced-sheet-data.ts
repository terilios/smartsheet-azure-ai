import { storage } from "../storage.js";
import { getSheetInfo, verifySheetAccess } from "../tools/smartsheet.js";
import { serverEventBus, ServerEventType } from "./events.js";
import { enhancedSheetCache } from "./enhanced-cache.js";

/**
 * Enhanced service for managing sheet data updates with event system integration
 */
export class EnhancedSheetDataService {
  private static instance: EnhancedSheetDataService;
  private refreshIntervals: Map<string, NodeJS.Timeout> = new Map();
  private refreshInterval: number = 5 * 60 * 1000; // 5 minutes by default
  private sessionSheetMap: Map<string, string> = new Map(); // sessionId -> sheetId

  private constructor() {
    // Set up event listeners
    this.setupEventListeners();
  }

  /**
   * Set up event listeners for sheet data coordination
   */
  private setupEventListeners() {
    // Listen for session state changes
    serverEventBus.subscribe(ServerEventType.SESSION_STATE_CHANGED, (event) => {
      const { sessionId, state } = event.data;
      
      // If session is closed or in error state, stop refreshing
      if (state === "CLOSED" || state === "ERROR") {
        this.stopPeriodicRefresh(sessionId);
      }
    });

    // Listen for cache invalidation events
    serverEventBus.subscribe(ServerEventType.CACHE_INVALIDATED, (event) => {
      const { sheetId, source } = event.data;
      
      // Don't react to our own events to avoid loops
      if (source === 'sheet-data-service') {
        return;
      }
      
      // Find all sessions using this sheet and refresh their data
      for (const [sessionId, mappedSheetId] of this.sessionSheetMap.entries()) {
        if (mappedSheetId === sheetId) {
          this.loadSheetData(sessionId, sheetId, true)
            .catch(error => {
              console.error(`Error refreshing sheet data after cache invalidation for session ${sessionId}:`, error);
            });
        }
      }
    });
  }

  /**
   * Get the singleton instance of EnhancedSheetDataService
   */
  public static getInstance(): EnhancedSheetDataService {
    if (!EnhancedSheetDataService.instance) {
      EnhancedSheetDataService.instance = new EnhancedSheetDataService();
    }
    return EnhancedSheetDataService.instance;
  }
  /**
   * Set the refresh interval for sheet data updates
   * @param interval Interval in milliseconds
   */
  public setRefreshInterval(interval: number): void {
    this.refreshInterval = interval;
  }

  // Placeholder methods to satisfy usage in setupEventListeners
  private stopPeriodicRefresh(sessionId: string): void {
    const timeout = this.refreshIntervals.get(sessionId);
    if (timeout) {
      clearInterval(timeout);
      this.refreshIntervals.delete(sessionId);
    }
  }

  /**
   * Load sheet data for a session with caching and event coordination
   * @param sessionId The session ID
   * @param sheetId The sheet ID
   * @param force Force refresh even if cached data exists
   */
  private async loadSheetData(sessionId: string, sheetId: string, force: boolean = false): Promise<void> {
    console.log(`Loading sheet data for session ${sessionId}, sheet ${sheetId}, force ${force}`);

    try {
      // Track the session-sheet mapping for cache invalidation
      this.sessionSheetMap.set(sessionId, sheetId);

      // Check if we have cached data and force is not set
      if (!force) {
        const cached = enhancedSheetCache.get(sheetId);
        if (cached) {
          console.log(`Using cached sheet data for sheet ${sheetId}`);

          // Update session metadata with cached data
          await storage.updateSessionMetadata(sessionId, {
            sheetName: cached.sheetName,
            totalRows: cached.totalRows,
            columnsCount: cached.columns.length,
            lastDataLoad: new Date().toISOString(),
            dataSource: 'cache'
          });

          return;
        }
      }

      // Fetch fresh data from Smartsheet API
      console.log(`Fetching fresh sheet data from API for sheet ${sheetId}`);
      const sheetInfo = await getSheetInfo({ sheetId });

      // Cache the data
      enhancedSheetCache.set(sheetId, sheetInfo.data);

      // Update session metadata
      await storage.updateSessionMetadata(sessionId, {
        sheetName: sheetInfo.data.sheetName,
        totalRows: sheetInfo.data.totalRows,
        columnsCount: sheetInfo.data.columns.length,
        lastDataLoad: new Date().toISOString(),
        dataSource: 'api'
      });

      // Publish event for successful load
      serverEventBus.publish(ServerEventType.SHEET_DATA_LOADED, {
        sessionId,
        sheetId,
        sheetName: sheetInfo.data.sheetName,
        timestamp: new Date().toISOString()
      });

      console.log(`Sheet data loaded successfully for sheet ${sheetId}: ${sheetInfo.data.sheetName}`);
    } catch (error: any) {
      console.error(`Error loading sheet data for session ${sessionId}:`, error);

      // Update session with error state
      await storage.updateSessionMetadata(sessionId, {
        lastDataLoadError: error.message,
        lastDataLoadAttempt: new Date().toISOString()
      });

      // Publish error event
      serverEventBus.publish(ServerEventType.SHEET_DATA_LOAD_ERROR, {
        sessionId,
        sheetId,
        error: error.message,
        timestamp: new Date().toISOString()
      });

      throw error;
    }
  }

  /**
   * Initiate loading of sheet data for a session
   * @param sessionId The session ID
   * @param sheetId The sheet ID
   * @returns Promise<boolean> indicating success
   */
  public async initiateSheetDataLoad(sessionId: string, sheetId: string): Promise<boolean> {
    try {
      await this.loadSheetData(sessionId, sheetId, false);
      return true;
    } catch (error) {
      console.error(`Failed to load sheet data for session ${sessionId}:`, error);
      return false;
    }
  }

  /**
   * Start periodic refresh of sheet data for a session
   * @param sessionId The session ID
   * @param sheetId The sheet ID
   */
  public startPeriodicRefresh(sessionId: string, sheetId: string): void {
    // Stop any existing refresh for this session
    this.stopPeriodicRefresh(sessionId);

    console.log(`Starting periodic refresh for session ${sessionId}, sheet ${sheetId}`);

    // Set up periodic refresh
    const interval = setInterval(async () => {
      try {
        console.log(`Periodic refresh triggered for session ${sessionId}, sheet ${sheetId}`);
        await this.loadSheetData(sessionId, sheetId, true);
      } catch (error) {
        console.error(`Error in periodic refresh for session ${sessionId}:`, error);
      }
    }, this.refreshInterval);

    this.refreshIntervals.set(sessionId, interval);
  }

  /**
   * Stop all periodic refreshes and clear session mappings
   */
  public stopAllRefreshes(): void {
    console.log(`Stopping all periodic refreshes (${this.refreshIntervals.size} active)`);

    for (const timeout of this.refreshIntervals.values()) {
      clearInterval(timeout);
    }

    this.refreshIntervals.clear();
    this.sessionSheetMap.clear();
  }

  /**
   * Get the current number of active refreshes
   */
  public getActiveRefreshCount(): number {
    return this.refreshIntervals.size;
  }

  /**
   * Invalidate cache for a specific sheet and trigger reload for all active sessions
   * @param sheetId The sheet ID to invalidate
   */
  public async invalidateSheetCache(sheetId: string): Promise<void> {
    console.log(`Invalidating cache for sheet ${sheetId}`);

    // Clear from cache
    enhancedSheetCache.delete(sheetId);

    // Publish cache invalidation event
    serverEventBus.publish(ServerEventType.CACHE_INVALIDATED, {
      sheetId,
      source: 'sheet-data-service',
      timestamp: new Date().toISOString()
    });

    // Reload data for all sessions using this sheet
    const reloadPromises: Promise<void>[] = [];

    for (const [sessionId, mappedSheetId] of this.sessionSheetMap.entries()) {
      if (mappedSheetId === sheetId) {
        reloadPromises.push(
          this.loadSheetData(sessionId, sheetId, true)
            .catch(error => {
              console.error(`Error reloading sheet data for session ${sessionId}:`, error);
            })
        );
      }
    }

    await Promise.all(reloadPromises);
  }
}

// Export singleton instance
export const enhancedSheetDataService = EnhancedSheetDataService.getInstance();
