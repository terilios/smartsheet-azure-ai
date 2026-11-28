import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { BatchConfig, SheetSnapshot } from "../../../shared/local";
import { keys, request, schemas, problemText } from "./api";

type OutputType = BatchConfig["targets"][number]["type"];
type NewTarget = {
  key: number;
  title: string;
  type: OutputType;
  options: string;
};
const outputTypes: OutputType[] = [
  "TEXT_NUMBER",
  "CHECKBOX",
  "DATE",
  "PICKLIST",
];
type Props = {
  sheet: SheetSnapshot;
  selected: Set<string>;
  enabled: boolean;
  onRun: (id: string) => void;
  onProblem: (message: string) => void;
};
export default function BatchPanel({
  sheet,
  selected,
  enabled,
  onRun,
  onProblem,
}: Props) {
  const client = useQueryClient();
  const [sources, setSources] = useState<string[]>([]);
  const [targets, setTargets] = useState<string[]>([]);
  const [newTargets, setNewTargets] = useState<NewTarget[]>([]);
  const [prompt, setPrompt] = useState("");
  const [presetName, setPresetName] = useState("");
  const [overwrite, setOverwrite] = useState(false);
  const [rowScope, setRowScope] = useState<"all" | "selected">("all");
  const presets = useQuery({
    queryKey: ["presets"],
    queryFn: () => request("/presets", schemas.presets),
  });
  const rowIds =
    rowScope === "selected"
      ? sheet.rows.filter((row) => selected.has(row.id)).map((row) => row.id)
      : sheet.rows.map((row) => row.id);
  const toggle = (ids: string[], id: string) =>
    ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id];
  const generate = useMutation({
    mutationFn: (sample: boolean) => {
      const config: BatchConfig = {
        sheetId: sheet.sheetId,
        sourceColumnIds: sources,
        rowIds,
        prompt,
        overwrite,
        sample,
        targets: [
          ...sheet.columns
            .filter((column) => targets.includes(column.id))
            .map((column) => {
              const type = outputTypes.find((value) => value === column.type);
              if (!type)
                throw new Error(
                  `The ${column.title} column cannot receive generated values.`,
                );
              return {
                columnId: column.id,
                title: column.title,
                type,
                options: column.options,
              };
            }),
          ...newTargets.map((column) => ({
            title: column.title.trim(),
            type: column.type,
            ...(column.type === "PICKLIST"
              ? {
                  options: column.options
                    .split("\n")
                    .map((value) => value.trim())
                    .filter(Boolean),
                }
              : {}),
          })),
        ],
      };
      return request("/runs", schemas.run, "POST", config);
    },
    onSuccess: (run) => {
      void client.invalidateQueries({ queryKey: keys.runs(sheet.sheetId) });
      onRun(run.id);
    },
    onError: (error) => onProblem(problemText(error)),
  });
  const savePreset = useMutation({
    mutationFn: () =>
      request("/presets", schemas.preset, "POST", {
        name: presetName.trim(),
        prompt: prompt.trim(),
      }),
    onSuccess: () => {
      setPresetName("");
      void client.invalidateQueries({ queryKey: ["presets"] });
    },
    onError: (error) => onProblem(problemText(error)),
  });
  const valid =
    enabled &&
    !!sources.length &&
    !!(targets.length + newTargets.length) &&
    newTargets.every(
      (target) =>
        target.title.trim() &&
        (target.type !== "PICKLIST" || target.options.trim()),
    ) &&
    !!rowIds.length &&
    !!prompt.trim() &&
    sheet.complete;
  return (
    <section className="batch-panel" aria-label="Batch AI processing">
      <div className="panel-intro">
        <h2>Generate across rows</h2>
        <p>
          Choose inputs and outputs, generate results, then review the exact
          changes before writing.
        </p>
      </div>
      <div className="batch-form">
        <fieldset>
          <legend>Rows to process</legend>
          <div className="radio-group">
            <label>
              <input
                type="radio"
                name="rowScope"
                value="all"
                checked={rowScope === "all"}
                onChange={() => setRowScope("all")}
              />
              All {sheet.rows.length.toLocaleString()} rows
            </label>
            <label>
              <input
                type="radio"
                name="rowScope"
                value="selected"
                checked={rowScope === "selected"}
                onChange={() => setRowScope("selected")}
              />
              Selected rows ({selected.size.toLocaleString()})
            </label>
          </div>
        </fieldset>
        <fieldset>
          <legend>Input columns</legend>
          <div className="column-choices">
            {sheet.columns.map((column) => (
              <label key={column.id}>
                <input
                  type="checkbox"
                  aria-label={`Input ${column.title}`}
                  checked={sources.includes(column.id)}
                  onChange={() => setSources(toggle(sources, column.id))}
                />
                {column.title}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend>Output columns</legend>
          <div className="column-choices">
            {sheet.columns.map((column) => {
              const writable =
                !column.locked &&
                !column.formula &&
                !column.systemColumnType &&
                outputTypes.some((type) => type === column.type);
              return (
                <label key={column.id} className={!writable ? "muted" : ""}>
                  <input
                    type="checkbox"
                    aria-label={`Output ${column.title}`}
                    checked={targets.includes(column.id)}
                    disabled={!writable}
                    onChange={() => setTargets(toggle(targets, column.id))}
                  />
                  {column.title}
                  {!writable && <small>Read only</small>}
                </label>
              );
            })}
          </div>
          {newTargets.map((target, index) => (
            <div className="new-output" key={target.key}>
              <div className="form-row">
                <label>
                  New column name
                  <input
                    aria-label={`New output ${index + 1} name`}
                    placeholder="AI result"
                    value={target.title}
                    onChange={(event) =>
                      setNewTargets(
                        newTargets.map((item) =>
                          item.key === target.key
                            ? { ...item, title: event.target.value }
                            : item,
                        ),
                      )
                    }
                  />
                </label>
                <label>
                  Type
                  <select
                    aria-label={`New output ${index + 1} type`}
                    value={target.type}
                    onChange={(event) => {
                      const type = outputTypes.find(
                        (value) => value === event.target.value,
                      );
                      if (type)
                        setNewTargets(
                          newTargets.map((item) =>
                            item.key === target.key ? { ...item, type } : item,
                          ),
                        );
                    }}
                  >
                    {outputTypes.map((type) => (
                      <option key={type} value={type}>
                        {type.toLowerCase().replaceAll("_", " ")}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="quiet"
                  aria-label={`Remove output ${index + 1}`}
                  onClick={() =>
                    setNewTargets(
                      newTargets.filter((item) => item.key !== target.key),
                    )
                  }
                >
                  Remove
                </button>
              </div>
              {target.type === "PICKLIST" && (
                <label>
                  Picklist options, one per line
                  <textarea
                    aria-label={`New output ${index + 1} options`}
                    value={target.options}
                    onChange={(event) =>
                      setNewTargets(
                        newTargets.map((item) =>
                          item.key === target.key
                            ? { ...item, options: event.target.value }
                            : item,
                        ),
                      )
                    }
                  />
                </label>
              )}
            </div>
          ))}
          <button
            className="quiet"
            onClick={() =>
              setNewTargets([
                ...newTargets,
                {
                  key: Date.now(),
                  title: "",
                  type: "TEXT_NUMBER",
                  options: "",
                },
              ])
            }
          >
            Add new output column
          </button>
        </fieldset>
        <label>
          Saved prompt
          <select
            aria-label="Saved prompt"
            defaultValue=""
            onChange={(event) => {
              const preset = presets.data?.find(
                (item) => item.id === event.target.value,
              );
              if (preset) setPrompt(preset.prompt);
            }}
          >
            <option value="">Choose a saved prompt</option>
            {presets.data?.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.name}
              </option>
            ))}
          </select>
        </label>
        {presets.error && (
          <p role="alert" className="error-notice">
            {problemText(presets.error)}
          </p>
        )}
        <label>
          Instructions for each row
          <textarea
            aria-label="Instructions for each row"
            rows={5}
            placeholder="For each row, summarize the selected inputs in one sentence..."
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
          />
        </label>
        <div className="preset-save">
          <label>
            Save prompt as
            <input
              aria-label="Prompt preset name"
              value={presetName}
              placeholder="Short summary"
              onChange={(event) => setPresetName(event.target.value)}
            />
          </label>
          <button
            className="secondary"
            disabled={
              !prompt.trim() || !presetName.trim() || savePreset.isPending
            }
            onClick={() => savePreset.mutate()}
          >
            Save prompt
          </button>
        </div>
        <label className="checkbox-line">
          <input
            type="checkbox"
            checked={overwrite}
            onChange={(event) => setOverwrite(event.target.checked)}
          />
          Overwrite existing target values
        </label>
        <p className="field-help">
          {overwrite
            ? "Existing values will be included in the before/after preview."
            : "Filled targets are left unchanged. Empty targets receive proposed results."}
        </p>
        {!sheet.complete && (
          <p role="alert" className="error-notice">
            The sheet was not fully retrieved. Refresh before generating a
            complete run.
          </p>
        )}
        {!enabled && (
          <p className="field-help">
            Configure Azure OpenAI to generate results.
          </p>
        )}
        <div className="batch-actions">
          <button
            className="secondary"
            disabled={!valid || generate.isPending}
            onClick={() => generate.mutate(true)}
          >
            Generate sample (up to 5 rows)
          </button>
          <button
            disabled={!valid || generate.isPending}
            onClick={() => generate.mutate(false)}
          >
            {generate.isPending
              ? "Starting..."
              : `Generate ${rowIds.length.toLocaleString()} rows`}
          </button>
        </div>
        <p className="field-help">
          Generation does not write to Smartsheet. Review and approve the result
          in Review.
        </p>
      </div>
    </section>
  );
}
