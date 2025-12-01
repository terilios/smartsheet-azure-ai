import axios from "axios";
import { useEffect, useState, useCallback } from "react";

// Key used for storing the session in localStorage (unified with smartsheet-context)
const SESSION_ID_KEY = "smartsheet_session";

export function getSessionId(): string | null {
  const stored = localStorage.getItem(SESSION_ID_KEY);
  if (!stored) return null;
  try {
    const parsed = JSON.parse(stored);
    return parsed.sessionId || null;
  } catch {
    return null;
  }
}

export function setSessionId(sessionId: string): void {
  // Preserve existing sheetId if present
  const stored = localStorage.getItem(SESSION_ID_KEY);
  let sheetId = null;
  if (stored) {
    try {
      const parsed = JSON.parse(stored);
      sheetId = parsed.sheetId;
    } catch {
      // Ignore parse errors
    }
  }
  localStorage.setItem(SESSION_ID_KEY, JSON.stringify({ sheetId, sessionId }));
}

/**
 * Check if the current session is valid by querying the server.
 */
async function validateSessionApi(): Promise<boolean> {
  const sessionId = getSessionId();
  console.log(`[SESSION] validateSessionApi called`);
  console.log(`[SESSION] Session ID from localStorage: ${sessionId || 'NULL'}`);

  if (sessionId) {
    try {
      console.log(`[SESSION] Calling GET /api/sessions/${sessionId}...`);
      const response = await axios.get(`/api/sessions/${sessionId}`);
      console.log(`[SESSION] Response status: ${response.status}`);
      console.log(`[SESSION] Response data:`, response.data);

      const isValid = response.data.valid !== false;
      console.log(`[SESSION] Session validity: ${isValid}`);
      return isValid;
    } catch (error) {
      console.error("[SESSION] ❌ Error validating session via API:", error);
      if (axios.isAxiosError(error)) {
        console.error(`[SESSION] Axios error - Status: ${error.response?.status}`);
        console.error(`[SESSION] Axios error - Data:`, error.response?.data);
      }

      console.warn(`[SESSION] ⚠️  CLEARING INVALID SESSION from localStorage`);
      console.trace('[SESSION] Stack trace for localStorage clear:');
      // Clear the session but preserve sheetId for potential recreation
      const stored = localStorage.getItem(SESSION_ID_KEY);
      if (stored) {
        try {
          const parsed = JSON.parse(stored);
          if (parsed.sheetId) {
            // Keep sheetId, clear sessionId
            localStorage.setItem(SESSION_ID_KEY, JSON.stringify({ sheetId: parsed.sheetId, sessionId: null }));
            console.log(`[SESSION] Preserved sheetId: ${parsed.sheetId}`);
          } else {
            localStorage.removeItem(SESSION_ID_KEY);
          }
        } catch {
          localStorage.removeItem(SESSION_ID_KEY);
        }
      }
      return false;
    }
  }

  console.log(`[SESSION] No session ID found, returning false`);
  return false;
}

/**
 * Create a new session by calling the server.
 */
async function createSession(sheetId: string): Promise<string | null> {
  console.log(`[SESSION] createSession called with sheetId: ${sheetId}`);

  try {
    console.log(`[SESSION] Posting to /api/sessions...`);
    const newSessionResponse = await axios.post("/api/sessions", { sheetId });
    console.log(`[SESSION] Response status: ${newSessionResponse.status}`);
    console.log(`[SESSION] Response data:`, newSessionResponse.data);

    const newSessionId = newSessionResponse.data.sessionId;
    if (newSessionId) {
      console.log(`[SESSION] ✓ New session created: ${newSessionId}`);
      // Store both sheetId and sessionId in unified format
      localStorage.setItem(SESSION_ID_KEY, JSON.stringify({ sheetId, sessionId: newSessionId }));
      return newSessionId;
    } else {
      console.warn(`[SESSION] ⚠️  Response did not contain sessionId`);
    }
  } catch (error) {
    console.error("[SESSION] ❌ Error creating new session:", error);
    if (axios.isAxiosError(error)) {
      console.error(`[SESSION] Axios error - Status: ${error.response?.status}`);
      console.error(`[SESSION] Axios error - Data:`, error.response?.data);
    }
  }
  return null;
}

/**
 * Custom React hook that provides session validation and management state.
 */
export function useSessionValidator() {
  const [isValid, setIsValid] = useState<boolean>(false);
  const [isValidating, setIsValidating] = useState<boolean>(true);
  const [hasSheetData, setHasSheetData] = useState<boolean>(false);

  const validateSession = useCallback(async (): Promise<boolean> => {
    setIsValidating(true);
    const valid = await validateSessionApi();
    setIsValid(valid);
    setIsValidating(false);
    return valid;
  }, []);

  const recreateSession = useCallback(async (sheetId: string): Promise<string | null> => {
    if (!sheetId) {
      console.error("Cannot recreate session without sheetId");
      return null;
    }
    const newSession = await createSession(sheetId);
    if (newSession) {
      setIsValid(true);
      return newSession;
    }
    return null;
  }, []);

  const recoverSession = useCallback(async (): Promise<boolean> => {
    // Dummy recovery: in a real implementation, this would load sheet data into the session.
    setHasSheetData(true);
    return true;
  }, []);

  useEffect(() => {
    // On mount, validate session.
    validateSession().catch((error) => {
      console.error("Session validation failed:", error);
    });
    // Assume that sheet data is loaded from elsewhere; set default to true for now.
    setHasSheetData(true);
  }, [validateSession]);

  return { isValid, isValidating, hasSheetData, validateSession, recreateSession, recoverSession };
}
