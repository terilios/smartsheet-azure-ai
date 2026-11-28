import { useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type {
  CellValue,
  SheetColumn,
  SheetRow,
  SheetSnapshot,
} from "../../../shared/local";
import { request, schemas, problemText, valueText } from "./api";
import Modal from "./Modal";

type Props = {
  sheet: SheetSnapshot;
  selected: Set<string>;
  onSelected: (ids: Set<string>) => void;
  onSaved: () => void;
  onProblem: (message: string) => void;
};
function parseValue(
  text: string,
  original: CellValue,
  column: SheetColumn,
): CellValue {
  if (column.type === "CHECKBOX") return text === "true";
  if (text === "") return null;
  if (typeof original === "number") {
    const numeric = Number(text);
    if (!Number.isFinite(numeric)) throw new Error("Enter a valid number.");
    return numeric;
  }
  return text;
}
export default function SheetGrid({
  sheet,
  selected,
  onSelected,
  onSaved,
  onProblem,
}: Props) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [editing, setEditing] = useState<{
    row: SheetRow;
    column: SheetColumn;
  } | null>(null);
  const [value, setValue] = useState("");
  const filtered = useMemo(() => {
    const term = search.trim().toLocaleLowerCase();
    if (!term) return sheet.rows;
    return sheet.rows.filter((row) =>
      Object.values(row.cells).some((cell) =>
        String(cell.displayValue ?? cell.value ?? "")
          .toLocaleLowerCase()
          .includes(term),
      ),
    );
  }, [sheet, search]);
  const lastPage = Math.max(0, Math.ceil(filtered.length / 100) - 1);
  const currentPage = Math.min(page, lastPage);
  const visible = filtered.slice(currentPage * 100, currentPage * 100 + 100);
  const writable = !["VIEWER", "COMMENTER", "NONE"].includes(sheet.accessLevel);
  const save = useMutation({
    mutationFn: async () => {
      if (!editing) throw new Error("Select a cell first.");
      return request("/manual", schemas.run, "POST", {
        sheetId: sheet.sheetId,
        rowId: editing.row.id,
        columnId: editing.column.id,
        before: editing.row.cells[editing.column.id]?.value ?? null,
        value: parseValue(
          value,
          editing.row.cells[editing.column.id]?.value ?? null,
          editing.column,
        ),
      });
    },
    onSuccess: () => {
      setEditing(null);
      onSaved();
    },
    onError: (error) => onProblem(problemText(error)),
  });
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onSelected(next);
  };
  const edit = (row: SheetRow, column: SheetColumn) => {
    setEditing({ row, column });
    setValue(String(row.cells[column.id]?.value ?? ""));
  };
  return (
    <section className="sheet-pane" aria-label="Sheet data">
      <div className="sheet-toolbar">
        <label className="search-label">
          <span>Search sheet</span>
          <input
            type="search"
            aria-label="Search sheet"
            placeholder="Find a value in any column"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(0);
            }}
          />
        </label>
        <div className="selection-actions">
          <span>{selected.size.toLocaleString()} selected</span>
          <button
            className="quiet"
            onClick={() => onSelected(new Set(filtered.map((row) => row.id)))}
          >
            Select matching rows
          </button>
          <button
            className="quiet"
            onClick={() => onSelected(new Set())}
            disabled={!selected.size}
          >
            Clear selection
          </button>
        </div>
      </div>
      <div className="table-scroll">
        <table className="sheet-table">
          <thead>
            <tr>
              <th className="selection-column">
                <input
                  type="checkbox"
                  aria-label="Select visible rows"
                  checked={
                    visible.length > 0 &&
                    visible.every((row) => selected.has(row.id))
                  }
                  onChange={(event) => {
                    const next = new Set(selected);
                    visible.forEach((row) =>
                      event.target.checked
                        ? next.add(row.id)
                        : next.delete(row.id),
                    );
                    onSelected(next);
                  }}
                />
              </th>
              <th className="row-number">Row</th>
              {sheet.columns.map((column) => (
                <th key={column.id}>
                  <span>{column.title}</span>
                  <small>
                    {column.type.toLowerCase().replaceAll("_", " ")}
                  </small>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => (
              <tr
                key={row.id}
                className={selected.has(row.id) ? "selected-row" : ""}
              >
                <td className="selection-column">
                  <input
                    type="checkbox"
                    aria-label={`Select row ${row.rowNumber}`}
                    checked={selected.has(row.id)}
                    onChange={() => toggle(row.id)}
                  />
                </td>
                <td className="row-number" title={`Row ID ${row.id}`}>
                  {row.rowNumber}
                </td>
                {sheet.columns.map((column) => {
                  const cell = row.cells[column.id];
                  const editable =
                    writable &&
                    !row.locked &&
                    !column.locked &&
                    !column.systemColumnType &&
                    !column.formula &&
                    !cell?.formula &&
                    !cell?.objectValue;
                  const display =
                    cell?.displayValue ??
                    (cell?.value === null || cell?.value === undefined
                      ? ""
                      : String(cell.value));
                  return (
                    <td
                      key={column.id}
                      title={
                        cell?.formula ? `Formula: ${cell.formula}` : display
                      }
                    >
                      {editable ? (
                        <button
                          className="cell-button"
                          aria-label={`Edit ${column.title}, row ${row.rowNumber}`}
                          onClick={() => edit(row, column)}
                        >
                          {display || <span className="empty-cell">Empty</span>}
                        </button>
                      ) : (
                        <span className="cell-text">{display}</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {filtered.length === 0 && (
          <div className="inline-empty">
            {search ? "No rows match this search." : "This sheet has no rows."}
          </div>
        )}
      </div>
      <footer className="table-footer">
        <span>
          {filtered.length.toLocaleString()} of{" "}
          {sheet.totalRows.toLocaleString()} rows
          {!sheet.complete ? " (incomplete retrieval)" : ""}
        </span>
        <div className="pagination">
          <button
            className="quiet"
            onClick={() => setPage(currentPage - 1)}
            disabled={currentPage === 0}
          >
            Previous
          </button>
          <span>
            Page {currentPage + 1} of {lastPage + 1}
          </span>
          <button
            className="quiet"
            onClick={() => setPage(currentPage + 1)}
            disabled={currentPage === lastPage}
          >
            Next
          </button>
        </div>
      </footer>
      {editing && (
        <Modal
          titleId="edit-title"
          onClose={() => {
            if (!save.isPending) setEditing(null);
          }}
        >
          <h2 id="edit-title">Edit {editing.column.title}</h2>
          <p>
            Row {editing.row.rowNumber}. Current value:{" "}
            {valueText(editing.row.cells[editing.column.id]?.value)}
          </p>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              save.mutate();
            }}
          >
            <label>
              New value
              {editing.column.type === "CHECKBOX" ? (
                <select
                  autoFocus
                  aria-label="New value"
                  value={value || "false"}
                  onChange={(event) => setValue(event.target.value)}
                >
                  <option value="false">False</option>
                  <option value="true">True</option>
                </select>
              ) : editing.column.type === "PICKLIST" &&
                editing.column.options?.length ? (
                <select
                  autoFocus
                  aria-label="New value"
                  value={value}
                  onChange={(event) => setValue(event.target.value)}
                >
                  <option value="">Empty</option>
                  {editing.column.options.map((option) => (
                    <option key={option}>{option}</option>
                  ))}
                </select>
              ) : (
                <input
                  autoFocus
                  type={editing.column.type === "DATE" ? "date" : "text"}
                  aria-label="New value"
                  value={value}
                  onChange={(event) => setValue(event.target.value)}
                />
              )}
            </label>
            <div className="dialog-actions">
              <button
                type="button"
                className="secondary"
                disabled={save.isPending}
                onClick={() => setEditing(null)}
              >
                Cancel
              </button>
              <button type="submit" disabled={save.isPending}>
                {save.isPending ? "Saving..." : "Save cell"}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}
