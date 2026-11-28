import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { keys, problemText, request, schemas } from "./api";

type Props = {
  sheetId: string;
  enabled: boolean;
  onProposed: (id?: string) => void;
  onProblem: (message: string) => void;
};
export default function ChatPanel({
  sheetId,
  enabled,
  onProposed,
  onProblem,
}: Props) {
  const client = useQueryClient();
  const [conversationId, setConversationId] = useState("");
  const [draft, setDraft] = useState("");
  const bottom = useRef<HTMLDivElement>(null);
  const conversations = useQuery({
    queryKey: keys.conversations(sheetId),
    queryFn: () =>
      request(
        `/conversations?sheetId=${encodeURIComponent(sheetId)}`,
        schemas.conversations,
      ),
  });
  const activeId = conversationId || conversations.data?.[0]?.id || "";
  const messages = useQuery({
    queryKey: keys.messages(activeId),
    queryFn: () =>
      request(`/conversations/${activeId}/messages`, schemas.messages),
    enabled: !!activeId,
  });
  const create = useMutation({
    mutationFn: () =>
      request("/conversations", schemas.conversation, "POST", { sheetId }),
    onSuccess: (conversation) => {
      setConversationId(conversation.id);
      void client.invalidateQueries({ queryKey: keys.conversations(sheetId) });
    },
    onError: (error) => onProblem(problemText(error)),
  });
  const send = useMutation({
    mutationFn: async (content: string) => {
      let id = activeId;
      if (!id) {
        const conversation = await request(
          "/conversations",
          schemas.conversation,
          "POST",
          { sheetId },
        );
        id = conversation.id;
        setConversationId(id);
        await client.invalidateQueries({
          queryKey: keys.conversations(sheetId),
        });
      }
      const message = await request(
        `/conversations/${id}/messages`,
        schemas.message,
        "POST",
        { content },
      );
      return { message, id };
    },
    onSuccess: ({ message, id }) => {
      setDraft("");
      void client.invalidateQueries({ queryKey: keys.messages(id) });
      void client.invalidateQueries({ queryKey: keys.operations(sheetId) });
      if (message.operationIds?.length) onProposed(message.operationIds[0]);
    },
    onError: (error) => {
      onProblem(problemText(error));
      if (activeId)
        void client.invalidateQueries({ queryKey: keys.messages(activeId) });
    },
  });
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "nearest" });
  }, [messages.data, send.isPending]);
  const queryError = conversations.error ?? messages.error;
  return (
    <section className="chat-panel" aria-label="Sheet assistant">
      <div className="panel-toolbar">
        <label>
          Conversation
          <select
            aria-label="Conversation"
            value={activeId}
            onChange={(event) => setConversationId(event.target.value)}
          >
            <option value="" disabled>
              No conversation yet
            </option>
            {conversations.data?.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title} ({new Date(item.createdAt).toLocaleDateString()})
              </option>
            ))}
          </select>
        </label>
        <button
          className="secondary"
          disabled={create.isPending || send.isPending}
          onClick={() => create.mutate()}
        >
          New chat
        </button>
      </div>
      {queryError && (
        <p role="alert" className="error-notice">
          {problemText(queryError)}{" "}
          <button
            className="quiet"
            onClick={() => {
              void conversations.refetch();
              void messages.refetch();
            }}
          >
            Retry
          </button>
        </p>
      )}
      <div
        className="messages"
        role="log"
        aria-label="Conversation messages"
        aria-live="polite"
      >
        {messages.isLoading && <p className="muted">Loading conversation...</p>}
        {!messages.data?.length && !messages.isLoading && (
          <div className="chat-empty">
            <div className="assistant-symbol" aria-hidden="true">
              C
            </div>
            <h2>Work with your sheet.</h2>
            <p>
              Ask a question, find matching rows, or describe a change. Proposed
              edits appear in Review before anything is written.
            </p>
            <div className="suggestions">
              {[
                "How many rows are in this sheet?",
                "Show the columns and their types.",
              ].map((text) => (
                <button
                  className="secondary"
                  key={text}
                  onClick={() => setDraft(text)}
                >
                  {text}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.data?.map((message) => (
          <article key={message.id} className={`message ${message.role}`}>
            <div className="message-heading">
              <strong>{message.role === "user" ? "You" : "Assistant"}</strong>
              <time dateTime={message.createdAt}>
                {new Date(message.createdAt).toLocaleTimeString([], {
                  hour: "numeric",
                  minute: "2-digit",
                })}
              </time>
            </div>
            <div className="message-content">{message.content}</div>
            {message.operationIds?.map((id) => (
              <button
                className="secondary"
                key={id}
                onClick={() => onProposed(id)}
              >
                Review proposed changes
              </button>
            ))}
          </article>
        ))}
        {send.isPending && (
          <article className="message assistant">
            <strong>Assistant</strong>
            <p className="muted">
              Reading the sheet and preparing a response...
            </p>
          </article>
        )}
        <div ref={bottom} />
      </div>
      <form
        className="chat-composer"
        onSubmit={(event) => {
          event.preventDefault();
          if (draft.trim()) send.mutate(draft.trim());
        }}
      >
        <label htmlFor="chat-message">Message</label>
        <textarea
          id="chat-message"
          placeholder="Ask about this sheet or describe a change..."
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          disabled={!enabled || send.isPending}
          rows={3}
        />
        <div>
          <span>
            {enabled
              ? "AI changes always require your approval."
              : "Configure Azure OpenAI to use the assistant."}
          </span>
          <button
            type="submit"
            disabled={!enabled || !draft.trim() || send.isPending}
          >
            {send.isPending ? "Working..." : "Send message"}
          </button>
        </div>
      </form>
    </section>
  );
}
