# Architecture

Plumb is an Electron app made of four parts. Each can import only itself and `src/shared`, and ESLint enforces that.

| Part | Folder | Runs as | Job |
| --- | --- | --- | --- |
| Screens | `src/renderer` | Sandboxed web page | React pages. Reaches the computer only through `window.plumb` and `/api`. |
| Bridge | `src/preload` | Beside the page | Offers the few functions in `src/shared/desktop.ts`. |
| Shell | `src/main` | Electron main process | Window, tray, menu, settings, encrypted secrets. Starts and restarts the engine. |
| Engine | `src/engine` | Separate Node process | Database, importing, cleaning, statistics, AI, streams, alerts. Doesn't import Electron. |

```
screens ── plumb://app/api/… ──▶ shell ── private pipe + secret ──▶ engine ──▶ DuckDB
   │                               ▲                                  │
   └──── window.plumb (bridge) ────┘ ◀──── progress, live updates ────┘
                                                                      ▲
                          data pipelines ── 127.0.0.1:4780/ingest ────┘  (only with an HTTP stream)
```

## Why the engine is a separate process

A long import or query never freezes the window, and a crash in native code doesn't take the app down. The shell restarts the engine up to three times. On quit, it waits for the engine to save and close the database.

## How a request travels

1. A screen calls `fetch("/api/datasets")`. The page's address is `plumb://app`, a scheme that exists only inside the app.
2. `src/main/protocol.ts` passes `/api/` requests to the engine over a named pipe, or a Unix socket on macOS and Linux. Bodies stream both ways, and cancelling a request in the page stops the work in the engine.
3. `src/engine/http/private-server.ts` checks the launch secret. `src/engine/http/router.ts` then finds the handler in `src/engine/routes`.

`/internal/` routes are for the shell only. The protocol handler never forwards them.

## How files are imported

Screens can't name a file. The user picks or drops files, the bridge asks Electron for their real paths, and only those paths go to the engine. A `File` object made by page code has no path, so it's refused.

- **Up to 50 MB, and Excel, JSON and SQLite:** `ingest/parse.ts` reads the file, `ingest/clean.ts` cleans it and `ingest/ingest.ts` stores it.
- **CSV, TSV and JSON Lines over 50 MB:** `ingest/large.ts` copies the file as UTF-8 into a private import folder and picks column types from the first 50,000 rows. DuckDB then loads it, and the same cleaning rules run as SQL. The copy is deleted afterwards.

Both paths must give the same result. When you change a cleaning rule, change it in both; `tests/large.test.ts` compares them. Importing never calls the AI.

## How SQL is contained

`storage/db.ts` opens DuckDB with external access off, except for the import folder, and then locks the configuration so no SQL can change it. Any SQL the app didn't write itself must go through `safeQuery`, which allows a single `SELECT`, refuses file functions, and stops after 30 seconds.

## How AI services plug in

`src/engine/ai/providers` has one adapter for each kind of API: Anthropic, OpenAI's Responses API, OpenAI-compatible chat completions, and Ollama. Each implements the small `Provider` interface in `types.ts`, and nothing outside that folder knows which one is in use.

Chats are stored as `Turn`s, which any adapter can turn into its own messages. An assistant turn also keeps the service's original message, because some hold signed reasoning that must be sent back unchanged. It is replayed only to the same service, model and prompt. Any other gets a plain version, which is what lets a chat switch models.

To add a service that speaks one of these formats, add it to `src/shared/ai-providers.ts` and to `connect()` in `src/engine/ai/client.ts`.

## What the AI sees

`ai/context.ts` limits what is sent whatever the table size: at most 40 tables, 80 columns and a few rows. `privacy/` replaces personal values with tokens before anything leaves the computer, and puts them back in the SQL and answers that return.

## Where things are kept

In Electron's per-user data folder:

- `workspace/`: the database, plus one small JSON file for each chat, dashboard, metric, alert and stream, and `privacy.key`
- `settings.json`: preferences, and secrets encrypted by the operating system
- `logs/plumb.log`: errors only, for problem reports
