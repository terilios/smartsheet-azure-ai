import { DEFAULT_USER_ID } from "../migrations/0001_add_users.js";
import { v4 as uuidv4 } from "uuid";
import { db, pool } from "./db.js";
import { eq, and, desc } from "drizzle-orm";

// Import the latest schema with all migrations applied
import { updatedSessionsWithState as chatSessions } from "../migrations/0003_add_session_state.js";
import { messages as messagesTable } from "../migrations/0000_initial.js";

/**
 * Database-backed storage for sessions and messages.
 * Replaces the previous in-memory implementation with PostgreSQL persistence.
 */
export const storage = {
  /**
   * Creates a new chat session.
   * Uses the provided userId, or falls back to the DEFAULT_USER_ID if missing.
   */
  async createSession(userId: string, sheetId: string, state: string): Promise<string> {
    // Ensure a valid user ID by falling back to the default user if necessary.
    const validUserId = userId || DEFAULT_USER_ID;
    const sessionId = uuidv4();

    await db.insert(chatSessions).values({
      id: sessionId,
      userId: validUserId,
      sheetId,
      state,
      createdAt: new Date(),
      updatedAt: new Date(),
      metadata: {}
    });

    return sessionId;
  },

  /**
   * Retrieves a session by its ID.
   */
  async getSession(sessionId: string) {
    const results = await db
      .select()
      .from(chatSessions)
      .where(eq(chatSessions.id, sessionId))
      .limit(1);

    return results[0] || null;
  },

  /**
   * Updates the state of an existing session.
   */
  async updateSessionState(sessionId: string, state: string, errorMessage?: string): Promise<void> {
    await db
      .update(chatSessions)
      .set({
        state,
        error: errorMessage || null,
        updatedAt: new Date()
      })
      .where(eq(chatSessions.id, sessionId));
  },

  /**
   * Retrieves all sessions for a given user.
   */
  async getSessionsByUser(userId: string) {
    const results = await db
      .select()
      .from(chatSessions)
      .where(eq(chatSessions.userId, userId))
      .orderBy(desc(chatSessions.updatedAt));

    return results;
  },

  /**
   * Retrieves all messages for the given session.
   */
  async getMessages(sessionId: string): Promise<any[]> {
    const results = await db
      .select()
      .from(messagesTable)
      .where(eq(messagesTable.sessionId, sessionId))
      .orderBy(messagesTable.timestamp);

    return results;
  },

  /**
   * Adds a message to the given session.
   */
  async addMessage(sessionId: string, message: any): Promise<void> {
    const messageId = message.id || uuidv4();

    await db.insert(messagesTable).values({
      id: messageId,
      sessionId,
      role: message.role,
      content: message.content,
      timestamp: message.timestamp ? new Date(message.timestamp) : new Date(),
      metadata: message.metadata || null
    });
  },

  /**
   * Updates session metadata by merging existing metadata with new entries.
   */
  async updateSessionMetadata(sessionId: string, metadata: any): Promise<void> {
    // First, retrieve the current session to get existing metadata
    const session = await this.getSession(sessionId);

    if (session) {
      // Ensure session.metadata is an object before spreading
      const currentMetadata = typeof session.metadata === 'object' && session.metadata !== null
        ? session.metadata as Record<string, any>
        : {};

      const updatedMetadata = { ...currentMetadata, ...metadata };

      await db
        .update(chatSessions)
        .set({
          metadata: updatedMetadata,
          updatedAt: new Date()
        })
        .where(eq(chatSessions.id, sessionId));
    }
  },

  /**
   * Clears all messages for the given session.
   */
  async clearMessages(sessionId: string): Promise<void> {
    await db
      .delete(messagesTable)
      .where(eq(messagesTable.sessionId, sessionId));
  }
};
