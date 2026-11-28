import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { parseSheetReference } from "../../../shared/local";
import { keys, request, schemas, problemText, isWorking } from "./api";
import SheetGrid from "./SheetGrid";
import ChatPanel from "./ChatPanel";
import BatchPanel from "./BatchPanel";
import OperationReview from "./OperationReview";
import RunHistory from "./RunHistory";

type Tab = "chat" | "batch" | "review" | "runs";
const tabs: { id: Tab; label: string }[] = [
  { id: "chat", label: "Assistant" },
  { id: "batch", label: "Batch AI" },
  { id: "review", label: "Review" },
  { id: "runs", label: "Runs" },
];
export default function Workspace() {
  const client = useQueryClient();
  const [sheetId, setSheetId] = useState("");
  const activeSheet = useRef(sheetId);
  activeSheet.current = sheetId;
  const [reference, setReference] = useState("");
  const [selected, setSelected] = useState(new Set<string>());
  const [tab, setTab] = useState<Tab>("chat");
  const [operationId, setOperationId] = useState("");
  const [runId, setRunId] = useState("");
  const [problem, setProblem] = useState("");
  const seenRuns = useRef(new Map<string, string>());
  const config = useQuery({
    queryKey: ["config"],
    queryFn: () => request("/config", schemas.diagnostics),
  });
  const sheets = useQuery({
    queryKey: ["sheets"],
    queryFn: () => request("/sheets", schemas.sheets),
    enabled: config.data?.smartsheet === true,
  });
  const sheet = useQuery({
    queryKey: keys.sheet(sheetId),
    queryFn: () =>
      request(`/sheets/${encodeURIComponent(sheetId)}`, schemas.sheet),
    enabled: !!sheetId,
  });
  const runs = useQuery({
    queryKey: keys.runs(sheetId),
    queryFn: () =>
      request(`/runs?sheetId=${encodeURIComponent(sheetId)}`, schemas.runs),
    enabled: !!sheetId,
    refetchInterval: (query) =>
      query.state.data?.some((run) => isWorking(run.status)) ? 1500 : false,
  });
  const operations = useQuery({
    queryKey: keys.operations(sheetId),
    queryFn: () =>
      request(
        `/operations?sheetId=${encodeURIComponent(sheetId)}`,
        schemas.operations,
      ),
    enabled: !!sheetId,
  });
  const open = useMutation({
    mutationFn: (value: string) =>
      request(
        `/sheets/${encodeURIComponent(parseSheetReference(value))}`,
        schemas.sheet,
      ),
    onSuccess: (data) => {
      activeSheet.current = data.sheetId;
      client.setQueryData(keys.sheet(data.sheetId), data);
      setSheetId(data.sheetId);
      setReference(data.sheetId);
      setSelected(new Set());
      setOperationId("");
      setRunId("");
      setProblem("");
    },
    onError: (error) => setProblem(problemText(error)),
  });
  useEffect(() => {
    for (const run of runs.data ?? []) {
      const state = `${run.status}:${run.phase}`;
      if (seenRuns.current.get(run.id) === state) continue;
      seenRuns.current.set(run.id, state);
      void client.invalidateQueries({ queryKey: keys.run(run.id) });
      void client.invalidateQueries({ queryKey: keys.operations(sheetId) });
      if (run.phase === "application" && !isWorking(run.status)) {
        void client.invalidateQueries({ queryKey: keys.sheet(sheetId) });
        void client.invalidateQueries({ queryKey: ["messages"] });
      }
    }
  }, [runs.data, sheetId, client]);
  const onRun = (id: string) => {
    if (activeSheet.current !== sheetId) return;
    setRunId(id);
    setTab("runs");
    void client.invalidateQueries({ queryKey: keys.runs(sheetId) });
  };
  const onReview = (id?: string) => {
    if (activeSheet.current !== sheetId) return;
    if (id) setOperationId(id);
    setTab("review");
    void client.invalidateQueries({ queryKey: keys.operations(sheetId) });
  };
  const onSaved = () => {
    if (activeSheet.current !== sheetId) return;
    void client.invalidateQueries({ queryKey: keys.runs(sheetId) });
    void client.invalidateQueries({ queryKey: keys.sheet(sheetId) });
    void client.invalidateQueries({ queryKey: ["messages"] });
  };
  const onProblem = (message: string) => {
    if (activeSheet.current === sheetId) setProblem(message);
  };
  const drafts =
    operations.data?.filter((operation) => operation.status === "draft")
      .length ?? 0;
  const activeRuns =
    runs.data?.filter((run) => isWorking(run.status)).length ?? 0;
  const error = config.error ?? sheet.error ?? runs.error ?? operations.error;
  return (
    <div className="application">
      <header className="app-header">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <div>
            <h1>ChatSheetAI</h1>
            <span>Local sheet workspace</span>
          </div>
        </div>
        <div className="connection-state">
          <span
            className={`connection-dot ${config.data?.smartsheet && config.data.azure ? "ready" : ""}`}
          />
          {config.isLoading
            ? "Checking connections"
            : config.data?.smartsheet && config.data.azure
              ? "Connections configured"
              : "Setup needed"}
          {config.data?.deployment && <small>{config.data.deployment}</small>}
        </div>
      </header>
      <section className="sheet-picker" aria-label="Open a sheet">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            open.mutate(reference);
          }}
        >
          <label htmlFor="sheet-reference">Sheet ID or URL</label>
          <div className="sheet-picker-input">
            <input
              id="sheet-reference"
              value={reference}
              placeholder="Paste a sheet ID or Smartsheet URL"
              onChange={(event) => setReference(event.target.value)}
            />
            <button
              type="submit"
              disabled={!reference.trim() || open.isPending}
            >
              {open.isPending ? "Opening..." : "Open sheet"}
            </button>
          </div>
        </form>
        <label className="available-sheets">
          Or choose a sheet
          <select
            aria-label="Available sheets"
            value={sheetId}
            disabled={
              sheets.isLoading || !sheets.data?.length || open.isPending
            }
            onChange={(event) => {
              if (event.target.value) open.mutate(event.target.value);
            }}
          >
            <option value="">
              {sheets.isLoading
                ? "Loading available sheets..."
                : "Choose an accessible sheet"}
            </option>
            {sheets.data?.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <button
          className="quiet"
          aria-label="Reload available sheets"
          onClick={() => {
            void sheets.refetch();
            void config.refetch();
          }}
        >
          Reload list
        </button>
      </section>
      {(problem || error || sheets.error) && (
        <div role="alert" className="global-notice error-notice">
          <span>{problem || problemText(error ?? sheets.error)}</span>
          <button
            className="quiet"
            onClick={() => {
              setProblem("");
              void client.invalidateQueries();
            }}
          >
            Retry
          </button>
        </div>
      )}
      {config.data && (!config.data.smartsheet || !config.data.azure) && (
        <section className="setup-notice" aria-label="Connection setup">
          <h2>Finish connection setup</h2>
          <p>
            {!config.data.smartsheet &&
              "Configure the Smartsheet access token. "}
            {!config.data.azure &&
              "Configure the Azure endpoint, deployment, and API key. "}
            Restart the local application after changing its server
            configuration.
          </p>
        </section>
      )}
      {!sheet.data ? (
        <main className="welcome">
          <div className="welcome-illustration" aria-hidden="true">
            <div />
            <div />
            <div />
            <div />
            <div />
            <div />
          </div>
          <h2>Your sheet. A clearer way to work.</h2>
          <p>
            Open a Smartsheet to ask questions, prepare changes, or apply an AI
            prompt across rows.
          </p>
          <div className="welcome-workflow">
            <span>Read and explore</span>
            <span>Generate a preview</span>
            <span>Approve exact changes</span>
          </div>
        </main>
      ) : (
        <main className="workspace" key={sheet.data.sheetId}>
          <div className="workspace-heading">
            <div>
              <h2>{sheet.data.name}</h2>
              <p>
                {sheet.data.totalRows.toLocaleString()} rows /{" "}
                {sheet.data.columns.length} columns{" "}
                <span className="freshness">
                  Retrieved{" "}
                  {new Date(sheet.data.fetchedAt).toLocaleTimeString([], {
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </span>
              </p>
            </div>
            <div className="heading-actions">
              {sheet.data.permalink && (
                <a href={sheet.data.permalink} target="_blank" rel="noreferrer">
                  Open in Smartsheet
                </a>
              )}
              <button
                className="secondary"
                disabled={sheet.isFetching}
                onClick={() => void sheet.refetch()}
              >
                {sheet.isFetching ? "Refreshing..." : "Refresh sheet"}
              </button>
            </div>
          </div>
          <div className="workspace-panes">
            <SheetGrid
              sheet={sheet.data}
              selected={selected}
              onSelected={setSelected}
              onSaved={onSaved}
              onProblem={onProblem}
            />
            <aside className="assistant-pane">
              <nav className="workspace-tabs" aria-label="Workspace tools">
                {tabs.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={tab === item.id}
                    className={tab === item.id ? "active" : ""}
                    onClick={() => setTab(item.id)}
                  >
                    {item.label}
                    {item.id === "review" && drafts > 0 && (
                      <span className="count-badge">{drafts}</span>
                    )}
                    {item.id === "runs" && activeRuns > 0 && (
                      <span className="count-badge">{activeRuns}</span>
                    )}
                  </button>
                ))}
              </nav>
              <div className="tool-panel">
                <div className="tool-view" hidden={tab !== "chat"}>
                  <ChatPanel
                    sheetId={sheetId}
                    enabled={config.data?.azure === true}
                    onProposed={onReview}
                    onProblem={onProblem}
                  />
                </div>
                <div className="tool-view" hidden={tab !== "batch"}>
                  <BatchPanel
                    sheet={sheet.data}
                    selected={selected}
                    enabled={config.data?.azure === true}
                    onRun={onRun}
                    onProblem={onProblem}
                  />
                </div>
                <div className="tool-view" hidden={tab !== "review"}>
                  <OperationReview
                    sheet={sheet.data}
                    operations={operations.data ?? []}
                    selectedId={operationId}
                    onSelect={setOperationId}
                    onRun={onRun}
                    onProblem={onProblem}
                  />
                </div>
                <div className="tool-view" hidden={tab !== "runs"}>
                  <RunHistory
                    sheetId={sheetId}
                    runs={runs.data ?? []}
                    selectedRunId={runId}
                    onSelect={setRunId}
                    onReview={onReview}
                    onProblem={onProblem}
                  />
                </div>
              </div>
            </aside>
          </div>
        </main>
      )}
      <footer className="app-footer">
        <span>Smartsheet remains the source of truth.</span>
        <span>Saved conversations and run history stay on this Mac.</span>
      </footer>
    </div>
  );
}
