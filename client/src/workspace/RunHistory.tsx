import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Run } from "../../../shared/local";
import {
  request,
  schemas,
  keys,
  isWorking,
  labelStatus,
  problemText,
} from "./api";

type Props = {
  sheetId: string;
  runs: Run[];
  selectedRunId: string;
  onSelect: (id: string) => void;
  onReview: (id: string) => void;
  onProblem: (message: string) => void;
};
export default function RunHistory({
  sheetId,
  runs,
  selectedRunId,
  onSelect,
  onReview,
  onProblem,
}: Props) {
  const client = useQueryClient();
  const [page, setPage] = useState(0);
  const activeId = runs.some((run) => run.id === selectedRunId)
    ? selectedRunId
    : runs[0]?.id || "";
  const detail = useQuery({
    queryKey: keys.run(activeId),
    queryFn: () => request(`/runs/${activeId}`, schemas.runDetail),
    enabled: !!activeId,
    refetchInterval: (query) =>
      isWorking(query.state.data?.run.status ?? "") ? 1500 : false,
  });
  const command = useMutation({
    mutationFn: (action: "pause" | "resume" | "cancel") =>
      request(`/runs/${activeId}/${action}`, schemas.run, "POST", {}),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: keys.runs(sheetId) });
      void client.invalidateQueries({ queryKey: keys.run(activeId) });
    },
    onError: (error) => onProblem(problemText(error)),
  });
  const run = detail.data?.run;
  const operation = detail.data?.operation;
  const rows = detail.data?.rows ?? [];
  const lastPage = Math.max(0, Math.ceil(rows.length / 100) - 1);
  const currentPage = Math.min(page, lastPage);
  const counts = rows.reduce<Record<string, number>>(
    (result, row) => ({
      ...result,
      [row.status]: (result[row.status] ?? 0) + 1,
    }),
    {},
  );
  return (
    <section className="run-panel" aria-label="Run history">
      <div className="panel-intro">
        <h2>Run history</h2>
        <p>
          Progress and verified outcomes stay available after reconnecting or
          restarting.
        </p>
      </div>
      {!runs.length && (
        <div className="inline-empty">
          No runs yet. Generate a batch or approve a proposed change to start.
        </div>
      )}
      {!!runs.length && (
        <label className="run-select">
          Run
          <select
            aria-label="Run"
            value={activeId}
            onChange={(event) => {
              onSelect(event.target.value);
              setPage(0);
            }}
          >
            {runs.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title} ({labelStatus(item.status)})
              </option>
            ))}
          </select>
        </label>
      )}
      {detail.error && (
        <p role="alert" className="error-notice">
          {problemText(detail.error)}{" "}
          <button className="quiet" onClick={() => void detail.refetch()}>
            Retry
          </button>
        </p>
      )}
      {run && (
        <div className="run-detail">
          <div className="run-heading">
            <h3>{run.title}</h3>
            <span className={`status status-${run.status}`}>
              {labelStatus(run.status)}
            </span>
          </div>
          <p className="muted">
            {run.phase === "generation"
              ? "Generating proposed values"
              : "Applying approved changes"}
          </p>
          <progress
            aria-label="Run progress"
            max={Math.max(1, run.total)}
            value={run.processed}
          />
          <p className="progress-copy">
            {run.processed.toLocaleString()} of {run.total.toLocaleString()}{" "}
            items processed; {run.succeeded.toLocaleString()} succeeded;{" "}
            {run.failed.toLocaleString()} failed
          </p>
          <div className="outcome-counts">
            {Object.entries(counts).map(([status, count]) => (
              <span key={status}>
                {labelStatus(status)}: <strong>{count.toLocaleString()}</strong>
              </span>
            ))}
          </div>
          {run.error && (
            <p role="alert" className="error-notice">
              {run.error}
            </p>
          )}
          <div className="run-actions">
            {isWorking(run.status) && (
              <button
                className="secondary"
                disabled={command.isPending}
                onClick={() => command.mutate("pause")}
              >
                Pause run
              </button>
            )}
            {run.status === "paused" && (
              <button
                disabled={command.isPending}
                onClick={() => command.mutate("resume")}
              >
                Resume run
              </button>
            )}
            {run.status !== "paused" &&
              run.phase === "generation" &&
              (["partial", "failed"].includes(run.status) ||
                (run.status === "awaiting_approval" && run.failed > 0)) && (
                <button
                  disabled={command.isPending}
                  onClick={() => command.mutate("resume")}
                >
                  Retry failed rows
                </button>
              )}
            {run.phase === "application" &&
              ["partial", "failed"].includes(run.status) && (
                <button
                  disabled={command.isPending}
                  onClick={() => command.mutate("resume")}
                >
                  Resume and reconcile
                </button>
              )}
            {[
              "queued",
              "generating",
              "applying",
              "paused",
              "awaiting_approval",
            ].includes(run.status) && (
              <button
                className="danger-secondary"
                disabled={command.isPending}
                onClick={() => command.mutate("cancel")}
              >
                Cancel run
              </button>
            )}
            {operation && (
              <button
                className="secondary"
                onClick={() => onReview(operation.id)}
              >
                Review changes
              </button>
            )}
          </div>
          {run.status === "cancelled" && (
            <p className="field-help">
              Further work stopped. Any changes already applied remain in the
              sheet.
            </p>
          )}
          {!!rows.length && (
            <>
              <div className="run-results">
                <table>
                  <thead>
                    <tr>
                      <th>Row ID</th>
                      <th>Outcome</th>
                      <th>Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows
                      .slice(currentPage * 100, currentPage * 100 + 100)
                      .map((row) => (
                        <tr key={row.id}>
                          <td className="identifier">{row.rowId}</td>
                          <td>
                            <span className={`status status-${row.status}`}>
                              {labelStatus(row.status)}
                            </span>
                          </td>
                          <td>
                            {row.error ||
                              `${row.changes.length} proposed change${row.changes.length === 1 ? "" : "s"}`}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
              <div className="pagination">
                <button
                  className="quiet"
                  disabled={currentPage === 0}
                  onClick={() => setPage(currentPage - 1)}
                >
                  Previous results
                </button>
                <span>
                  Page {currentPage + 1} of {lastPage + 1}
                </span>
                <button
                  className="quiet"
                  disabled={currentPage === lastPage}
                  onClick={() => setPage(currentPage + 1)}
                >
                  Next results
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
