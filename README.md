# ChatSheetAI

A local workspace for asking questions about Smartsheet data and applying AI prompts across rows through your configured Azure OpenAI deployment.

## Run locally

Requires Node.js 22.12 or later.

```bash
npm ci
cp server/.env.sample server/.env
# Fill in the server configuration using your existing approved credentials.
npm run dev
```

Open [ChatSheetAI](http://127.0.0.1:3000). The application listens only on loopback. UI and API share one origin. Configuration status remains visible when credentials are missing.

Existing server environment-variable names remain supported. `AZURE_OPENAI_ENDPOINT` is also accepted for the endpoint, and `AZURE_OPENAI_MODEL` for the deployment when `AZURE_OPENAI_DEPLOYMENT` is absent. Legacy deployment endpoints and `/openai/v1/` endpoints are supported. `CHATSHEET_ENV_FILE` optionally points to an existing server configuration file without copying it. Never put credentials in frontend environment variables.

For a built local release:

```bash
npm run build
npm start
```

No PostgreSQL, Redis, Docker, LiteLLM, cloud deployment, or organization sign-in is needed.

## Work with a sheet

Choose an accessible sheet or paste its ID or URL. Search, paginate, select rows, and edit typed cells. New conversations retain the selected sheet and earlier history.

Chat reads current data and uses deterministic full-sheet filters and aggregates. AI changes become exact previews, not immediate writes. Review before/after values and approve the current revision to apply them. Direct cell saves are explicit human actions and use the same executor.

For batch processing, select rows and source/output columns, write or load a prompt, and generate a sample or full preview. Empty targets are filled by default; overwriting existing values is opt-in. Generated values can be edited before approval. A changed preview requires fresh approval. New target columns are created only during approved execution.

Run history retains generation, application, conflicts, failures, and uncertain outcomes. Pause and cancel stop scheduling further work; an in-flight request may still complete. Cancellation does not roll back applied changes. Interrupted runs pause on restart for explicit resume and reconciliation. Uncertain creations are never blindly replayed.

## Local data and recovery

SQLite stores conversations, presets, approvals, and per-row checkpoints outside the checkout, by default at `~/Library/Application Support/ChatSheetAI/chatsheet.sqlite` on macOS. `CHATSHEET_DATA_FILE` overrides this location. Run one application instance per database. Stop the application before backing up its database and any accompanying WAL/SHM files.

The original PostgreSQL database is not opened or migrated. Historical source and design documents remain for reference. Active entrypoints are `server/local/index.ts`, `client/src/workspace/`, and `shared/local.ts`.

Smartsheet remains authoritative. Writes are serialized per sheet, checked against preview inputs, and verified afterward. Concurrent external edits can still race with a write. The app reports observed conflicts and uncertain outcomes rather than claiming exactly-once or atomic execution across Smartsheet calls.

The operator has confirmed that the encrypted laptop and configured Smartsheet and Azure endpoints are approved for this use, with applicable BAAs validated.

## Verify

```bash
npm run check
npm test
npm run build
npx playwright install chromium
npm run test:e2e
npm audit
```

Automated acceptance uses synthetic data and isolated SQLite databases, including a 5,000-row run. Browser tests use a dedicated fixture server, not live credentials.

`npm run test:live` uses the same server configuration as the application, including `CHATSHEET_ENV_FILE`. It creates one disposable synthetic sheet, generates and approves a result through Azure and the executor, verifies the write, and deletes only that fixture. It exits without contacting either service when configuration is missing. Existing sheets are never selected by this script.
