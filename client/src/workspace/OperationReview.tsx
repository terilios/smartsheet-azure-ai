import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  CellValue,
  Change,
  OperationPlan,
  SheetSnapshot,
} from "../../../shared/local";
import {
  keys,
  labelStatus,
  problemText,
  request,
  schemas,
  valueText,
} from "./api";
import Modal from "./Modal";

type Props = {
  sheet: SheetSnapshot;
  operations: OperationPlan[];
  selectedId: string;
  onSelect: (id: string) => void;
  onRun: (id: string) => void;
  onProblem: (message: string) => void;
};
function location(
  change: Change,
  sheet: SheetSnapshot,
  operation: OperationPlan,
): string {
  if (change.kind === "updateCell")
    return `Row ${sheet.rows.find((row) => row.id === change.rowId)?.rowNumber ?? change.rowId} / ${sheet.columns.find((column) => column.id === change.columnId)?.title ?? operation.changes.filter((item): item is Extract<Change, { kind: "addColumn" }> => item.kind === "addColumn").find((item) => item.temporaryId === change.columnId)?.title ?? change.columnId}`;
  if (change.kind === "deleteRow")
    return `Row ${change.before.rowNumber} (${change.rowId})`;
  if (change.kind === "deleteColumn") return change.before.title;
  if (change.kind === "addColumn") return change.title;
  return "New row";
}
function before(change: Change): unknown {
  if (change.kind === "updateCell") return change.before;
  if (change.kind === "deleteRow") return change.before.cells;
  if (change.kind === "deleteColumn") return change.before;
  return null;
}
function after(change: Change): unknown {
  if (change.kind === "updateCell") return change.after;
  if (change.kind === "addRow") return change.cells;
  if (change.kind === "addColumn")
    return { title: change.title, type: change.type, options: change.options };
  return "(deleted)";
}
function Preview({
  operation,
  sheet,
  onRun,
  onProblem,
}: {
  operation: OperationPlan;
  sheet: SheetSnapshot;
  onRun: (id: string) => void;
  onProblem: (message: string) => void;
}) {
  const client = useQueryClient();
  const [page, setPage] = useState(0);
  const [changes, setChanges] = useState(operation.changes);
  const [dirty, setDirty] = useState(false);
  const [edit, setEdit] = useState<{ index: number; text: string } | null>(
    null,
  );
  const lastPage = Math.max(0, Math.ceil(changes.length / 100) - 1);
  const currentPage = Math.min(page, lastPage);
  const editable = operation.status === "draft";
  const approve = useMutation({
    mutationFn: () =>
      request(`/operations/${operation.id}/approve`, schemas.run, "POST", {
        revision: operation.revision,
      }),
    onSuccess: (run) => {
      void client.invalidateQueries({
        queryKey: keys.operations(sheet.sheetId),
      });
      void client.invalidateQueries({ queryKey: keys.runs(sheet.sheetId) });
      onRun(run.id);
    },
    onError: (error) => onProblem(problemText(error)),
  });
  const save = useMutation({
    mutationFn: () =>
      request(`/operations/${operation.id}`, schemas.operation, "PATCH", {
        revision: operation.revision,
        title: operation.title,
        changes,
      }),
    onSuccess: () => {
      void client.invalidateQueries({
        queryKey: keys.operations(sheet.sheetId),
      });
    },
    onError: (error) => onProblem(problemText(error)),
  });
  const saveCell = () => {
    if (!edit) return;
    const current = changes[edit.index];
    if (current?.kind !== "updateCell") return;
    let value: CellValue = edit.text === "" ? null : edit.text;
    if (typeof current.after === "boolean") {
      if (!["true", "false"].includes(edit.text)) {
        onProblem("Enter true or false for this checkbox value.");
        return;
      }
      value = edit.text === "true";
    } else if (typeof current.after === "number" && edit.text !== "") {
      value = Number(edit.text);
      if (!Number.isFinite(value)) {
        onProblem("Enter a valid number.");
        return;
      }
    }
    setChanges(
      changes.map((change, index) =>
        index === edit.index ? { ...current, after: value } : change,
      ),
    );
    setDirty(true);
    setEdit(null);
  };
  const affectedRows =
    new Set(
      changes.flatMap((change) => ("rowId" in change ? [change.rowId] : [])),
    ).size + changes.filter((change) => change.kind === "addRow").length;
  return (
    <div className="operation-preview">
      <div className="run-heading">
        <h3>{operation.title}</h3>
        <span className={`status status-${operation.status}`}>
          {labelStatus(operation.status)}
        </span>
      </div>
      <p className="muted">
        Revision {operation.revision}. {changes.length.toLocaleString()} changes
        across {affectedRows.toLocaleString()} existing or new rows.
      </p>
      <p className="field-help">
        {editable
          ? "Only these exact changes can be approved. Source and target values are checked again before writing."
          : `This revision is ${labelStatus(operation.status)}. Its recorded changes remain available below.`}
      </p>
      {dirty && (
        <p role="status" className="warning-notice">
          Preview edited. Save this revision before approving.
        </p>
      )}
      <div className="change-list" aria-label="Proposed changes">
        {changes
          .slice(currentPage * 100, currentPage * 100 + 100)
          .map((change, localIndex) => {
            const index = currentPage * 100 + localIndex;
            return (
              <article className="change-entry" key={index}>
                <div className="change-heading">
                  <strong>{location(change, sheet, operation)}</strong>
                  <span>
                    {change.kind
                      .replace(/([a-z])([A-Z])/g, "$1 $2")
                      .toLowerCase()}
                  </span>
                </div>
                <div className="change-values">
                  <div>
                    <span>Before</span>
                    <pre>{valueText(before(change))}</pre>
                  </div>
                  <div>
                    <span>After</span>
                    <pre>{valueText(after(change))}</pre>
                  </div>
                </div>
                {editable && (
                  <div className="change-actions">
                    {change.kind === "updateCell" && (
                      <button
                        className="quiet"
                        aria-label={`Edit proposed value ${index + 1}`}
                        disabled={approve.isPending || save.isPending}
                        onClick={() =>
                          setEdit({
                            index,
                            text:
                              change.after === null ? "" : String(change.after),
                          })
                        }
                      >
                        Edit result
                      </button>
                    )}
                    <button
                      className="quiet"
                      aria-label={`Exclude change ${index + 1}`}
                      disabled={approve.isPending || save.isPending}
                      onClick={() => {
                        setChanges(
                          changes.filter((_, position) => position !== index),
                        );
                        setDirty(true);
                      }}
                    >
                      Exclude change
                    </button>
                  </div>
                )}
              </article>
            );
          })}
      </div>
      {!changes.length && (
        <p className="inline-empty">
          There are no proposed changes in this revision.
        </p>
      )}
      <div className="pagination">
        <button
          className="quiet"
          disabled={currentPage === 0}
          onClick={() => setPage(currentPage - 1)}
        >
          Previous changes
        </button>
        <span>
          Page {currentPage + 1} of {lastPage + 1}
        </span>
        <button
          className="quiet"
          disabled={currentPage === lastPage}
          onClick={() => setPage(currentPage + 1)}
        >
          Next changes
        </button>
      </div>
      {editable && (
        <div className="approval-actions">
          {dirty && (
            <>
              <button
                className="secondary"
                disabled={save.isPending || approve.isPending}
                onClick={() => {
                  setChanges(operation.changes);
                  setDirty(false);
                }}
              >
                Discard preview edits
              </button>
              <button
                disabled={
                  !changes.length || save.isPending || approve.isPending
                }
                onClick={() => save.mutate()}
              >
                {save.isPending ? "Saving revision..." : "Save revised preview"}
              </button>
            </>
          )}
          <button
            disabled={
              dirty ||
              !!edit ||
              !changes.length ||
              approve.isPending ||
              save.isPending
            }
            onClick={() => approve.mutate()}
          >
            {approve.isPending
              ? "Starting approved run..."
              : `Approve ${changes.length.toLocaleString()} changes`}
          </button>
        </div>
      )}
      {edit && (
        <Modal titleId="result-title" onClose={() => setEdit(null)}>
          <h2 id="result-title">Edit proposed result</h2>
          <label>
            Proposed value
            <textarea
              autoFocus
              aria-label="Proposed value"
              value={edit.text}
              onChange={(event) =>
                setEdit({ ...edit, text: event.target.value })
              }
              rows={5}
            />
          </label>
          <p className="field-help">
            Changing a result requires saving a new revision.
          </p>
          <div className="dialog-actions">
            <button className="secondary" onClick={() => setEdit(null)}>
              Cancel
            </button>
            <button onClick={saveCell}>Use edited result</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
export default function OperationReview({
  sheet,
  operations,
  selectedId,
  onSelect,
  onRun,
  onProblem,
}: Props) {
  const requested = operations.find((item) => item.id === selectedId);
  if (selectedId && !requested)
    return (
      <section className="review-panel">
        <div className="panel-intro">
          <h2>Loading proposed changes...</h2>
        </div>
      </section>
    );
  const operation =
    requested ??
    operations.find((item) => item.status === "draft") ??
    operations[0];
  return (
    <section className="review-panel" aria-label="Review proposed changes">
      <div className="panel-intro">
        <h2>Review before writing</h2>
        <p>
          Generated results are proposals until you approve a specific revision.
        </p>
      </div>
      {!operations.length ? (
        <div className="inline-empty">
          No proposed changes yet. Ask the assistant to make a change or
          generate a batch.
        </div>
      ) : (
        <>
          <label className="operation-select">
            Proposed operation
            <select
              aria-label="Proposed operation"
              value={operation?.id ?? ""}
              onChange={(event) => onSelect(event.target.value)}
            >
              {operations.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title} (revision {item.revision},{" "}
                  {labelStatus(item.status)})
                </option>
              ))}
            </select>
          </label>
          {operation && (
            <Preview
              key={`${operation.id}:${operation.revision}`}
              operation={operation}
              sheet={sheet}
              onRun={onRun}
              onProblem={onProblem}
            />
          )}
        </>
      )}
    </section>
  );
}
