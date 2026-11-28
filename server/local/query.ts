import {
  emptyValue,
  querySchema,
  type CellValue,
  type SheetQuery,
  type SheetSnapshot,
} from "../../shared/local.js";

function compare(
  left: CellValue | undefined,
  right: CellValue | undefined,
): number | undefined {
  if (typeof left === "number" && typeof right === "number")
    return left - right;
  if (typeof left === "string" && typeof right === "string")
    return left.localeCompare(right);
  return undefined;
}
export function selectRows(
  snapshot: SheetSnapshot,
  input: Pick<SheetQuery, "conditions" | "rowIds">,
) {
  const query = querySchema.parse(input);
  const columns = new Set(snapshot.columns.map((column) => column.id));
  for (const condition of query.conditions) {
    if (!columns.has(condition.columnId))
      throw new Error("Query references an unknown column ID.");
    if (
      !["empty", "not_empty"].includes(condition.operator) &&
      condition.value === undefined
    )
      throw new Error("This comparison requires a value.");
  }
  const selected = query.rowIds ? new Set(query.rowIds) : undefined;
  if (
    selected &&
    [...selected].some((id) => !snapshot.rows.some((row) => row.id === id))
  )
    throw new Error("Query references an unknown row ID.");
  return snapshot.rows.filter(
    (row) =>
      (!selected || selected.has(row.id)) &&
      query.conditions.every((condition) => {
        const value = row.cells[condition.columnId]?.value;
        switch (condition.operator) {
          case "eq":
            return (value ?? null) === condition.value;
          case "neq":
            return (value ?? null) !== condition.value;
          case "empty":
            return emptyValue(value);
          case "not_empty":
            return !emptyValue(value);
          case "contains":
            return (
              typeof value === "string" &&
              typeof condition.value === "string" &&
              value
                .toLocaleLowerCase()
                .includes(condition.value.toLocaleLowerCase())
            );
          default: {
            const result = compare(value, condition.value);
            if (result === undefined) return false;
            return condition.operator === "gt"
              ? result > 0
              : condition.operator === "gte"
                ? result >= 0
                : condition.operator === "lt"
                  ? result < 0
                  : result <= 0;
          }
        }
      }),
  );
}
export function querySheet(snapshot: SheetSnapshot, input: SheetQuery) {
  const query = querySchema.parse(input);
  const columns = new Set(snapshot.columns.map((column) => column.id));
  if (query.columnIds?.some((id) => !columns.has(id)))
    throw new Error("Projection references an unknown column ID.");
  if (query.columnId && !columns.has(query.columnId))
    throw new Error("Aggregate references an unknown column ID.");
  if (query.aggregate && !snapshot.complete)
    throw new Error("A complete sheet is required for aggregates.");
  if (query.aggregate && query.aggregate !== "count" && !query.columnId)
    throw new Error("Select a numeric column for this aggregate.");
  const matches = selectRows(snapshot, query);
  let aggregate:
    { type: string; value: number | null; numericRows?: number } | undefined;
  if (query.aggregate === "count")
    aggregate = { type: "count", value: matches.length };
  else if (query.aggregate) {
    const aggregateColumn = query.columnId;
    if (!aggregateColumn)
      throw new Error("Select a numeric column for this aggregate.");
    const values = matches
      .map((row) => row.cells[aggregateColumn]?.value)
      .filter((value): value is number => typeof value === "number");
    const value =
      values.length === 0
        ? query.aggregate === "sum"
          ? 0
          : null
        : query.aggregate === "sum"
          ? values.reduce((a, b) => a + b, 0)
          : query.aggregate === "average"
            ? values.reduce((a, b) => a + b, 0) / values.length
            : query.aggregate === "min"
              ? Math.min(...values)
              : Math.max(...values);
    aggregate = { type: query.aggregate, value, numericRows: values.length };
  }
  return {
    sheetId: snapshot.sheetId,
    version: snapshot.version,
    fetchedAt: snapshot.fetchedAt,
    complete: snapshot.complete,
    totalRows: snapshot.totalRows,
    matchedRows: matches.length,
    returnedRows: Math.min(matches.length, query.limit),
    sampled: matches.length > query.limit,
    aggregate,
    rows: matches.slice(0, query.limit).map((row) =>
      query.columnIds
        ? {
            ...row,
            cells: Object.fromEntries(
              query.columnIds.flatMap((id) =>
                row.cells[id] ? [[id, row.cells[id]]] : [],
              ),
            ),
          }
        : row,
    ),
  };
}
