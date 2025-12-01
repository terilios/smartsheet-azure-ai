import React, { useEffect, useState, useRef } from "react";
import { useSessionValidator } from "@/lib/session-validator";
import { useSmartsheet } from "@/lib/smartsheet-context";
import { useToast } from "@/hooks/use-toast";
import SheetViewer from "@/components/smartsheet/sheet-viewer";
import { type SheetError } from "@/lib/types";

const SmartsheetFrame = () => {
  const { currentSessionId, setCurrentSessionId, sheetData, isLoading: sheetLoading, error: sheetError, refreshSheetData } = useSmartsheet();
  const { toast } = useToast();
  const { validateSession, recreateSession } = useSessionValidator();
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string>("");
  const sessionAttemptedRef = useRef<boolean>(false);

  useEffect(() => {
    let isMounted = true;
    
    async function ensureSession() {
      // If we already have a session, no need to do anything
      if (currentSessionId) {
        if (isMounted) setLoading(false);
        return;
      }
      
      // Prevent infinite loop by only attempting to create a session once
      if (sessionAttemptedRef.current) {
        if (isMounted) setLoading(false);
        return;
      }
      
      sessionAttemptedRef.current = true;
      
      try {
        // If there's no session id, validate (which will create one if missing)
        const valid = await validateSession();
        if (!isMounted) return;
        
        if (!valid) {
          // Try to recreate session if not valid
          // We need to get the sheet ID from somewhere if it's not in the session
          // Since this component relies on context, if session is invalid, we might need to prompt user
          // But we can try to use the one from context if available
          if (sheetData && sheetData.sheetId) {
             const newSession = await recreateSession(sheetData.sheetId);
             if (!isMounted) return;
             
             if (newSession) {
               setCurrentSessionId(newSession);
             } else {
               setError("Failed to create a valid session.");
             }
          } else {
             // No sheet ID available to recreate session
             // Check if we can get it from local storage or url? 
             // For now, just set error
             // Actually, don't set error immediately, let the user enter ID
             // setError("Session expired. Please reload the sheet.");
             setLoading(false);
          }
        }
      } catch (err) {
        if (!isMounted) return;
        console.error("Error ensuring session:", err);
        setError("Error ensuring session.");
      } finally {
        if (isMounted) setLoading(false);
      }
    }
    ensureSession();
    
    return () => { isMounted = false; };
  }, [validateSession, recreateSession, setCurrentSessionId, currentSessionId, sheetData]);

  if (loading) return <div>Loading session...</div>;
  if (error) {
    toast({
      title: "Session Error",
      description: error,
      variant: "destructive"
    });
    return <div>Error: {error}</div>;
  }

  // Create a proper SheetError object if we have an error string
  const errorObj = error ?
    Object.assign(new Error(error), { name: 'SessionError' }) as SheetError :
    null;

  return (
    <div className="h-full">
      <SheetViewer
        data={sheetData || undefined}
        isLoading={loading || sheetLoading}
        error={sheetError || errorObj}
        onRetry={refreshSheetData}
        sessionId={currentSessionId}
      />
    </div>
  );
};

export default SmartsheetFrame;
