# Features

## Multi-Database Adapters

Studio connects to PostgreSQL, MySQL, and SQLite through a unified adapter contract, so the same UI works across supported engines.
Each adapter handles introspection, querying, inserts, updates, and deletes while exposing capabilities that drive conditional UI behavior.

## PostgreSQL SSL Connection Parameters

PostgreSQL connection strings can carry the standard libpq SSL parameters `sslrootcert`, `sslcert`, `sslkey`, `sslpassword`, and `sslmode`, so Studio hosts can connect to TLS-protected databases such as managed Postgres with custom CAs or mutual TLS.
The `createPostgresJSConnectionConfig` helper in `@prisma/studio-core/data/postgresjs` consumes these parameters client-side — reading certificate files from disk and mapping the mode to TLS verification behavior — and strips the SSL file parameters (`sslrootcert`, `sslcert`, `sslkey`, `sslpassword`), plus any accompanying `sslmode`, from the connection string so postgres.js does not forward them to the server as runtime configuration parameters.
A standalone `sslmode` without SSL file parameters is left in the connection string for postgres.js, which consumes it natively; only `uselibpqcompat` with a value other than `true` rewrites it, as described below.
Connection strings written for node-postgres often carry `uselibpqcompat` (for example `?sslmode=require&uselibpqcompat=true`). The helper removes it from the connection string, because the server would reject it as an unknown setting. With `uselibpqcompat=true`, `sslmode` keeps the meanings Studio already uses. With any other value, Studio follows node-postgres: every mode except `disable`, and SSL file parameters without `sslmode`, verify the certificate and the host name. The meanings Studio uses without the flag follow libpq for `require` and `verify-full`: `require` encrypts without verifying the server certificate unless `sslrootcert` is given (then it checks the chain, as `verify-ca`), where node-postgres would verify the certificate and the host name, and `verify-full` verifies both; use `verify-full` (with `sslrootcert` for a private CA) to verify. `verify-ca` checks the certificate chain only when `sslrootcert` is given; without it, the system trust store is used and the host name is checked too, whether or not client certificate parameters are given. Text after `#` is the URL fragment, as in postgres.js, which ignores it; `ssl`, `sslmode`, the SSL file parameters and `uselibpqcompat` written there are refused with an error instead of being dropped. Query parameters that neither the helper nor postgres.js uses, such as `application_name` or `options=-c search_path=...`, still reach the server as settings.

## Live Introspection and Schema Discovery

Studio introspects connected databases to build schemas, tables, columns, relationships, filter operators, timezone metadata, and the name of the connected database.
This gives users an accurate live model of the database and keeps table navigation grounded in current structure.
A fresh Studio mount performs this discovery once, while actual adapter or database-availability changes invalidate cached metadata and load it again.
Introspection is refreshable, not frozen: cached schema is allowed to go stale and is re-introspected when the user returns to Studio (window focus), when the user clicks "Refresh schema", or when a row write fails with a PostgreSQL type-mismatch error.
The MySQL adapter detects MariaDB servers via `select version()` and switches to a MariaDB-compatible tables query that returns one row per column and groups the result on the client, so introspection works on all supported MariaDB versions where `json_arrayagg` or JSON casts are unavailable and cannot be truncated by `group_concat_max_len`.

## Deployable Prisma Postgres Demo

The local `ppg-dev` demo can be packaged into a Compute-ready artifact instead of requiring the repo checkout at runtime.
The deploy builder precompiles the browser JS/CSS, injects those assets into the bundled server, copies Prisma Dev's PGlite runtime assets into the bundle with stable filenames, and bundles the Prisma Streams worker into `touch/` so the Compute artifact can boot and keep WAL-to-stream syncing alive outside the repo checkout.
The same demo entrypoint can also run against external development infrastructure through `pnpm demo:ppg -- --database-url <postgres-url> --streams-server-url <streams-url>`, or in streams-only mode through `pnpm demo:ppg -- --streams-server-url <streams-url>`. In those modes, Studio keeps serving the local shell and `/api/streams` proxy, but skips local Prisma Dev startup, local Streams startup, WAL wiring, and local seeding so you can point the demo at an already-running backend stack.

## OrcaRouter Demo AI Provider

The `ppg-dev` demo can route all Studio AI flows (table filtering, SQL generation, SQL result visualization, and Query Insights recommendations) through OrcaRouter's OpenAI-compatible endpoint by setting `ORCAROUTER_API_KEY`.
OrcaRouter exposes a provider/model namespace across many models behind one endpoint, and when both `ANTHROPIC_API_KEY` and `ORCAROUTER_API_KEY` are present the demo prefers OrcaRouter.
The shared `llm` hook contract is unchanged, so the rest of the demo and the embeddable Studio surface are unaffected.

## Streams-Only Studio Shell

Studio can run without a database connection when a Streams server is configured, which makes it usable as a focused event-log and stream-search tool.
In that mode the shell hides schema selection, table navigation, and database-only views, defaults into the stream view, and keeps all Streams browsing, search, aggregation, and live/tail behavior working through the normal `/api/streams` proxy.

## Temporal Workbench

Studio can optionally connect to a Temporal server (`slate-temporal-next` or standard Temporal servers like `temporal server start-dev`) via a same-origin gRPC BFF configured through `temporalUrl`, adding a `Temporal` service to the sidebar with a namespace picker, the views `Workflow Types`, `Workflows` (with `Needs Attention` and built-in and saved workflow views beneath it), `Schedules`, `Task Queues`, `Workers` (when pollers are reported), and (when Admin HTTP is enabled) `Cluster & Shards`.
The Workflows Grid and Execution Debugger provide Visibility search, live status count pills with icon-differentiated states, inline row expansion, confirmed bulk actions, cross-surface links to Streams and Tables, a failure/retry diagnostic strip, synchronized Gantt timeline, grouped spans or raw history events, Replay JSON export, a live Query/Signal/Update inspector, and a Start / Clone & Re-run sheet.
Schedules add multi-select bulk pause (with shared maintenance note), bulk resume/trigger/delete, upcoming fire previews, and a visual backfill runner that previews exact matching times before firing; Task Queues expose live pollers or transparent synthesized queue health with sticky-queue reset; and Cluster & Shards surfaces live `slate-temporal-next` readiness, SlateDB storage/compaction, shard load, TTL-bounded admission overrides, shard handoff, and sampled traces.
The Workflows search field takes a Temporal List Filter or plain text: pasting a workflow ID, a run ID or the start of a workflow type finds the matching workflows without any filter syntax, and an invalid filter shows the server's message at once.
Workflow rows and status counts load as separate requests, so the list appears at once on servers where counting a large namespace takes seconds, and a failed workflow names its root cause (for example the declined card behind a failed Activity) instead of only the wrapping failure.
Every Temporal screen shows the active namespace, and actions that stop, delete, or start work in bulk (terminate, cancel, delete, bulk trigger, backfill, closing an admission class) ask for confirmation and name what they affect. Raw history events show decoded payloads, and the Workflows keyboard shortcuts (`j`/`k`, Space, Enter, `/`) leave Space and Enter to whichever button or field has focus.

## Temporal Workflow Sorting and Paging

The Workflows grid sorts by Status, Type, Workflow ID, Task Queue, Started, Ended, Duration, or Events (Run ID, Memo, and Search Attribute columns are not sortable) and pages through every match, with 50, 100 or 250 rows per page and a "Rows 51–100 of 6,012" counter.
In the Workflows grid, j and k move the cursor, the right arrow opens the cursor row's fold-out and the left arrow or Escape closes it. While a fold-out is open, j and k move it to the next run, so the runs' input, result and steps can be read one after another. The fold-out shows input and result as the same field list as the run screen.
Temporal servers sort by at most one fixed order, so Studio's BFF reads every matching run (up to 10,000), sorts them, and keeps the result for a few seconds; above that limit the grid says so and lists the runs in the server's order.
The default order depends on the server: standard Temporal servers report `open-first`, which the grid uses without a sort arrow, while `slate-temporal-next` reports `newest-first` (by start time) when visibility records are present (or when no Admin URL is configured to probe) and `workflow-id` when the admin probe finds no visibility records (in which case the grid defaults to sorting by Start Time descending). An explicit sort is part of the URL, and Type and Workflow ID are separate columns.

## Temporal Attention

The Attention view lists the running workflows that will not finish without help: Workflow Tasks that keep failing, tasks that no Worker picks up, Activities that are retrying (with attempt count, last error and next attempt), and runs that have lasted longer than the greater of three times the 95th-percentile duration and that baseline plus 60 seconds, computed from `Completed` and `ContinuedAsNew` runs of their type (at least 20 such runs). It also lists the failures of the last hour.
No Temporal filter can find these, so the BFF describes up to the 150 oldest running workflows and caches the answer for at least 30 seconds (longer when the previous fetch was slow). The sidebar shows the count.

## Temporal One-Click Queries, Signals and Updates

The workflow page asks the Worker which Queries, Signals and Updates the workflow handles, and shows each as a row with its description. A Query runs in one click and shows its result inline; a Signal or an Update asks for its arguments first.
Inputs, results, outputs and memos show as lists of fields, with nested objects indented and folded past two levels; the copy button still copies the JSON. A button at the right end of the run header closes the side panel, so the timeline and history views take the full width; the browser remembers the choice. The status in the header shows the workflow's summary and current details text when hovered. The panel also has a Stack tab with the call stack, and falls back to a name field when no Worker answers.

## Temporal Timeline

The workflow page draws every Activity, Timer, Child Workflow, Signal and Update on one time axis. "Shorten idle time" gives a long stretch in which nothing happens a small fixed width, so one 30-minute Timer no longer turns every Activity into a dot.
The timeline zooms (buttons, or Ctrl or Cmd with the wheel), filters by kind, resizes by its lower edge, lets you set the width of the name column by dragging its edge (or with the arrow keys on it; a double-click restores the automatic width), shows the time an Activity waited or spent on earlier attempts as a thin line, and shows a Child Workflow's own spans inline when its row is expanded.
Every sleep of a run that sleeps between short Activities is shortened, and a bar that crosses a shortened stretch is striped there. Moving the pointer over the bars shows the exact time under it and a card with the span's start, duration, attempts and failure.

## Temporal Search Field Autocomplete

The Workflows search field completes a List Filter while the user types: "Ta" offers `TaskQueue = ""`, and Tab writes it with the cursor inside the quotes.
There it offers the values it knows: the Task Queues and Workflow Types of the namespace with their counts, the statuses, and time presets. After a complete comparison it offers AND and OR.
When no suggestion is highlighted, Enter runs the search as typed, so plain text and pasted IDs work as before; after selecting a suggestion with an arrow key, Enter accepts that suggestion instead of running the search.

## Temporal Status Presets and Recent Filters

The row of status presets above the Workflows grid stays the same under every filter: it always shows every status with the count of the whole namespace, and marks the preset that the current filter matches.
Any other filter or search shows as one more selected item to the right of the presets, with its number of matches. That item opens the last ten filters the user ran, so an earlier filter is one click away.

## Temporal Start Workflow Form

Workflow Type and Task Queue are fields with a list of the known values: typing narrows the list, and a value that is not in it stays allowed, with a note that no run uses it yet. Choosing a type fills in the Task Queue its runs use, a Workflow ID, and the input of its newest completed run.
The input editor completes keys and values from the inputs of the ten newest runs of the type, and a menu holds those inputs whole. Notes under the editor name a key that every recent run passes and this input lacks, and a key that no recent run passes.
Cmd+Enter or Ctrl+Enter starts the run. A field the user changed is never filled in again.

## Temporal Run Path

The header of a run is a path from the general to the particular: the Workflow Type, the Workflow ID, and the run. The type opens its diagram, the Workflow ID opens the Runs tab when the ID has several runs, and the run opens a list of the runs of the ID to move to another one. A workflow has one link, the same wherever it was opened from, and the left menu marks Workflows while one is open. Before the path, two arrows (and the j and k keys) open the previous and next row of the list the workflow was opened from. It says "2 of 3" for a run of several. Beside the path, the status shows how long the run took and when it closed; hovering it shows how the run ended (the start of its result, or its failure), its Type, Queue, times and history size. The actions menu clones the run and starts it again, opens the parent run, and searches in Streams and Tables.
The Related tab shows the parent, this run and its Child Workflows as a tree. Where there is nothing, it says so in a sentence.

## Temporal Workflows and Runs

A Workflow ID names one business object, such as an order or a subscription, and can have many runs: one per retry, cron tick or continue-as-new. The left menu lists Workflows, with Needs Attention and the saved views beneath it; a Workflow ID is found by pasting it in the search or the command palette.
A workflow page shows its latest run, or the run its link pins. When the ID has several runs, a Runs tab lists them newest first, numbered from the oldest, with a filter by status. A chain of more than 100 runs is counted and filtered by the server and shown in pages.

## Temporal Timers and the Run Diagram

A Timer is named by its length ("Timer 5m 50s") in the timeline, the span list and the diagrams. An open Timer's row counts down the time it has left, and its details show the length, the time it fires, a progress bar, and what recent runs of the type do before and after it.
The run screen has a Diagram tab: the diagram of the run's Workflow Type with this run marked on it. The steps and arrows the run took stand out, the others are faint, and the step the run is at says so, with the time a Timer has left. The steps that can come next have a dashed border and say how many recent runs went there.
A stepper beside the Grouped Spans, Raw Events and Diagram tabs steps through the run's history, with buttons, a slider and the arrow keys, and every view follows it: the timeline marks the step's span, Grouped Spans opens its row, Raw Events marks its events with a coloured left border, and the Diagram shows the run as it was when that step started, scrolling the step into view. The line under the Diagram has small Input and Output buttons that show the step's data in a popover. Clicking a span on the timeline or a step on the diagram moves the stepper there. An info button beside the tabs explains the Diagram, links to the type's own diagram and redraws it from more runs.

## Temporal Failure Panel

A failure of a Workflow or of a step shows what failed (the failure type and its message), where the user's own code threw it (the function, file and line from the stack trace), and why the server did not retry. The stack trace is behind one button, as a list of frames in which library code is fainter than the user's code.
Studio does not have the Worker's source, so it names the file and line and does not show the code.

## Temporal Query Status

While the Workflows grid waits for a filter, a search, a sort, a page or a refresh, its refresh button is a status: it says whether the server loads the rows or counts the matches, and for how long.
When the query ends, the button shows for a moment how long it took. A failed query leaves a button that runs it again.

## Temporal Run Preview in the Workflows Grid

Unfolding a row of the Workflows grid shows what the run did without leaving the list: its steps on a small timeline, its input, and its result, failure, retrying Activity or what it waits on.
An Activity that a loop ran 20 times is one step with its count and 20 marks. The row also has the run ID, the start and close times, the history size, links to the previous and next run, and the memo.

## Temporal Run Chains and Related Workflows

A workflow that continued as new, was retried or runs on a cron lists its previous and next run in the run menu of the header. The Related tab shows the root, parent, current run, and Child Workflows this run started with their status; other runs of the same Workflow ID are in the Runs tab.

## Temporal Codec Server Support

Applications that compress or encrypt their payloads need a Codec Server to make them readable. When the host configures one, Studio's BFF decodes a run's history, memo, pending Activities, Query results and Update results through it, and encodes arguments typed in Studio.
Without one, or when the Codec Server fails, the workflow page says how many payloads are encoded or what went wrong, and shows each as an encoded payload with its encoding and size.

## Temporal Saved Views

A Workflows search can be saved under a name with one click. Saved views appear in the sidebar after the built-in Running, Failed and Timed Out views, keep their sort, and can be deleted there.
They are stored in the browser (20 at most); a view is shared by copying the page's link, because the URL holds the whole search.

## Temporal Time Formats

Every time on the Temporal screens can be shown as relative ("5m ago"), local, or UTC. The choice is one control, applies everywhere, and is remembered; the tooltip always shows all three.

## Temporal Search in the Command Palette

Typing in the command palette finds workflows by workflow ID, run ID or type, and schedules by ID, in the open namespace. Selecting one opens it.

## Temporal Task Queues

Task Queues lists the queues of the namespace with exact counts of running and failed workflows when all runs fit in Studio's copy. Retrying Activity counts come from the Attention check, which describes at most 150 running workflows, so a retrying Activity outside that sample can be missing even when all runs fit in the copy. It discovers Activity-only queues (with their Activity Types and pending Activities) from sampled runs and their workflow histories, so an Activity-only queue outside that sample can be missing.
On servers that report them it also shows the Workers polling each queue, and it says so when the server does not.
In a namespace with more runs than Studio copies, it counts the running runs only. The running counts are exact while the namespace has 10,000 or fewer running runs; above that limit, they come from the first 1,000 running runs, and the screen says so. The failed and total counts stay empty. Each count links to the same runs in Workflows.

## Temporal Workflow Type Diagrams

Workflow Types draws one diagram per Workflow Type: the Activities, Timers and Child Workflows that its runs take, top to bottom, with an arrow where one step followed another and the number of runs that went that way. Temporal stores no definition of a Workflow, so Studio draws the diagram from up to 40 sampled run histories chosen by status-balanced and progress-based selection (`pickTypeMapSample` reserves slots for every status, progressed open runs, and a balance of recent closed and open runs, so older runs can displace newer ones and diagram counts reflect that sample rather than strictly the 40 newest runs). An info button beside the type's name in the header explains this, counts the sampled runs by status, says when the diagram was drawn, and redraws it from more runs: 100, then 200. The header's refresh button redraws it now, and "View All N Runs" opens the type's runs in Workflows.
A step is named by the summary the Workflow code gave it (the SDK's `summary` option), so one Activity Type used for four business steps draws four steps. Signals and Updates are listed on the step a run was waiting at when they arrived, not drawn as steps. A result field such as `status` with a few values splits the Completed end, such as "resolved" and "abandoned". When the sampled runs ran on several versions of the code (Worker Build IDs), the diagram draws the newest, and the info button draws the others.
Each step shows how many runs are at it now, in how many it failed or was retried, and its median duration. Selecting a step lists those runs; a run's Workflow Type name links to its diagram.

## Temporal Browser History

Opening a run or a schedule adds an entry to the browser history, and so does closing one. The browser's Back button returns from a run to the list it was opened from, with its filter.

## Temporal Shard Health

Cluster & Shards names the load state of the server and of each shard (`ok`, `busy`, `shedding`, `overworked`, `critical`, `fault`), says in a sentence what the state means for requests, and lists the measurements the server gives as its cause.
`busy` is shown as information, not as a warning: a busy shard refuses no requests.

## Temporal Bulk Actions on Every Match

After selecting every row of a page, one click selects every running workflow that matches the search. Signal, cancel and terminate then run as a background job with a progress bar, a failure list and a Stop button.
The job acts on up to 10,000 matches, counts every workflow it could not change, and retains and displays up to the first 20 failed workflow entries.

## Temporal Filter Builder and Grid Columns

The Filter button builds a search from rows of attribute, operator and value, with suggestions for workflow types, task queues, statuses and time ranges, for people who do not know the List Filter syntax. Custom Search Attributes are offered where the server has them.
The Columns menu chooses the grid's columns, including any memo field or Search Attribute found on the rows, and every column resizes by dragging its header edge. The browser remembers both.

## Temporal Event History Tools

Raw events can be filtered by event type, and the page's link always points at the open event, so one event can be shared. "Download Replay JSON" writes the history in the form SDK replayers and the Temporal CLI read.
"Open a history file" shows a downloaded history, from Studio, the Temporal CLI or the Temporal UI, with the same timeline and spans and without any connection to the server it ran on.

## Temporal Reset, Activity Pause and Workflow Pause

On servers that support them, a workflow can be reset to any completed Workflow Task (from the event or the actions menu), a pending Activity can be paused, unpaused or reset to its first attempt, and a workflow can be paused and resumed.
Studio hides each control on a server that does not have the feature.

## Temporal Workflow Task Failure and Non-Determinism Diagnostics

When a workflow is stuck on a failing or timed-out Workflow Task, the Execution Debugger decodes `WorkflowTaskFailed` and `WorkflowTaskTimedOut` events into a dedicated top-of-run diagnostic callout so operators do not have to hunt through raw history events.
It names the plain-English failure cause, highlights Worker Build ID drift (`previousBuildId → workerBuildId`), provides a one-click jump to the referenced event ID, and offers a copyable Vitest `Worker.runReplayHistory` snippet to reproduce the failure locally.

## Temporal Unified In-Run Payload and Error Search

Operators can search across a run's Workflow Input, Result, Memo, Grouped Spans, and Raw Events from one search bar with zero additional network requests.
Matches automatically unfold nested payload trees along unambiguous paths, highlight matching text with `<mark>`, highlight affected spans on the timeline, and support `Prev`/`Next` stepping as well as jumping straight to an exact event ID.

## Temporal Deep Run Comparison

Every run (Running, Completed, Failed, or Timed Out) can be compared against the previous run in its chain, sibling runs of the same Workflow ID, recent completed runs of the same type, or any pasted Run ID so regressions stand out immediately.
Comparison aligns steps with Longest Common Subsequence (LCS) matching plus bounded resynchronization for long histories, and recursively diffs JSON paths across workflow input, result, memo, Worker Build ID, and per-step input, output, error cause chains, and timing deltas.

## Temporal Fingerprinted Incident Clustering in Attention

Needs Attention automatically groups duplicate failures into fingerprinted incident clusters by normalizing volatile tokens such as UUIDs, numbers, hex IDs, IP addresses, and timestamps, preventing a single broken deploy from flooding the list.
Each cluster shows distinct affected run counts, real root-cause errors extracted from `CLOSE_EVENT` history, `Thrown in` user source frames, one-click `Open Sample` and `Open in Workflows` actions, a `Select Cluster` action when the cluster has running or paused runs, and a `Grouped | Flat` toggle.

## Temporal Bidirectional Database and Streams Correlation

Studio correlates scalar workflow payload fields and `workflowId` prefixes against the introspected database schema (UUID, integer, or compact text primary keys and foreign-key aliases) so engineers can jump straight from a workflow to its underlying database rows.
Matches render as inline database chips inside `TemporalPayloadView` and in a "Correlated Data & Streams" section in the Related tab; conversely, selecting a row in a database Table view offers a one-click "Find Workflows for selected row" action.

## Temporal Per-Run and Cluster Action Economics

To help operators understand Temporal Cloud cost drivers and history limits without leaving Studio, the run status hover card shows estimated billable Temporal Actions, top payload byte hotspots, Worker Build ID, and Continue-As-New headroom warnings.
Cluster & Shards adds a **Usage & Action Economics** table backed by `GET /v1/cluster/usage` (from `slate-temporal-next` `/v1/usage`), aggregating per-namespace actions, active and retained storage GB-hours, and reference Temporal Cloud list-price equivalents.

## Temporal Full-Fidelity Clone and Codegen Snippets

Cloning a workflow preserves its Memo and Execution/Run timeouts so re-running a production execution stays faithful to the original configuration.
The Execution Debugger actions menu also generates copyable, shell-safe Temporal CLI start commands, TypeScript SDK `client.workflow.start` snippets (including configured timeouts), and ESM-safe Vitest `Worker.runReplayHistory` test scaffolds.

## Temporal Namespace Configuration Popover

Clicking the info button beside the Namespace selector opens a compact configuration popover so operators can verify namespace settings without switching to the CLI.
It displays namespace state, description, retention period, blob and memo size limits, and whether Workflow Updates are supported.

## Temporal High-Scale BFF and UI Hardening

To keep Studio responsive against large Temporal namespaces and high-volume clusters, the BFF splits Visibility traffic across dedicated concurrency lanes (`list: 4`, `count: 2`, `backgroundList: 1`), gates sorting with `O(1)` count checks, surfaces `>100,000` scan-limit indicators, and fast-paths exact plain-text `WorkflowId` probes.
It also uses `open-first` default ordering for `slate-temporal-next` Visibility records, delta live history tailing, streaming full Replay JSON downloads for truncated histories (`GET /v1/namespaces/:ns/workflows/:wfId/runs/:runId/history.json`), chunked Codec Server batches (`<=250` payloads / `<=4 MiB`), lazy cached Schedule describes, neutral `"unknown"` health with backlog age and add/dispatch rates for unsampled Task Queues, and server-ID-keyed Cluster sparklines that remain reachable even when `/readyz` returns HTTP 503.

## Temporal Schedule Editing

A schedule can be edited in the same form that creates one: cadence, time zone, catch-up window, overlap policy, workflow, arguments and notes. Studio sends the change with the schedule's conflict token, so a change made elsewhere in the meantime is not overwritten.
Cron schedules show their cron expression on every server, and a link or the command palette can open one schedule.

## Temporal Workers, Deployments and Nexus

The Workers view lists the Worker processes polling the namespace with the task queues each one serves, the Worker Deployments with their current and ramping version, and the Nexus Endpoints with their target.
Each list says so when the server does not offer it, and the view is hidden on servers that do not report Workers.

## Local Streams Development Override

Studio's local development workflow can temporarily replace the published npm `@prisma/dev` package with the sibling source package from `../team-expansion/dev/server`, while also swapping its `@prisma/streams-local` dependency over to a built local Streams checkout.
That override stays opt-in, rebuilds from the sibling repos by default, and can be reverted without rewriting the tracked lockfile, so experimental Prisma Dev and Durable Streams work can stay local to one Studio checkout.

## Hosted Demo and Branch Previews

Pushing `main` publishes the stable seeded Studio demo; other branches deploy isolated Prisma Composer environments in the `studio` Compute project, with one service, `studio.demo`, whose topology Composer publishes to Prisma Console.
The exact Git branch name identifies each preview. GitHub OIDC supplies deployment credentials, and preview pushes update sticky URL comments on already-open PRs after the public demo passes its startup check.
The hosted demo starts a seeded in-memory database over direct TCP and disables Streams so it can run with Compute's read-only home directory; the source demo includes Streams.
CI verifies startup before reporting a URL. The Git connection removes deleted-branch previews, and Composer maps port 8080 without adding deployment dependencies to the published library.

## Introspection Recovery and Retry

Startup introspection failures show retryable diagnostics in both the sidebar and the main table panel instead of pretending the database has no tables.
Studio keeps the last successful schema snapshot visible when a refresh fails, disables automatic retry loops for introspection, and falls back to `UTC` when PostgreSQL or MySQL timezone metadata is unavailable but table metadata succeeded.

## Refreshable Schema

Studio re-introspects the database schema when the user returns to the window, and a dedicated "Refresh schema" toolbar button (next to "Refresh table") triggers an explicit refresh with a loading state and tooltip.
All refresh paths share one React Query key and a single `refreshIntrospection` helper, so the toolbar button, the write-error self-heal path, and window-focus refetch all invalidate the same cached introspection and refetch the active observer.

## Refresh Table Feedback and Errors

Clicking "Refresh table" gives immediate feedback: the button spins and stays disabled for the entire refresh, covering both the schema re-introspection and the row refetch it performs, so the UI always reacts the moment the action starts.
When a refresh fails, the last successfully loaded rows stay visible in the grid and an inline notice above it explains what failed — the adapter error message, its source, and a preview of the failed SQL — with a Retry action.

## Self-Healing Editor on Type-Mismatch Write Errors

When an insert or update fails with a PostgreSQL type-mismatch error (SQLSTATE `42804` datatype_mismatch or `22P02` invalid_text_representation), Studio invalidates cached introspection and refetches so the cell editor re-renders with the correct column type.
The original error is still surfaced to the user via the normal operation-error toast and Console; the self-heal only additionally triggers a background schema refresh.

## Cell Editor DB Type Label

The cell editor popover shows the DB column type Studio believes the column has (for example "type: varchar"), with a tooltip explaining what to do if it no longer matches the live schema.
This makes schema drift visible to the user instead of producing a silently wrong widget, and it stays accurate once the refresh/self-heal paths reload introspection.

## URL-Driven Navigation and Deep Linking

View, schema, table, filter, sort, pagination, and row-search state are encoded in URL hash parameters.
Users can share links into a precise Studio state, and stale params are resolved back to valid schema/table defaults.

## One Data Service at a Time in the Sidebar

Studio can be connected to a database, a Streams server, and a Temporal server at once, and the sidebar shows one of them at a time, so one service's long list never pushes another service's items off screen.
Every service uses the same sidebar structure: a scope picker (schema or namespace), its fixed views, and its scrolling object list where applicable (tables or streams; Temporal nests its built-in and saved workflow views under `Workflows`). Only the object list scrolls.
A switcher row above the zones appears only when two or more services are connected, so a session with one service looks like a tool built for that service. The switcher shows icons and labels when they fit, then labels only, then icons with a label on the open service.
The database service is named after the connected engine (Postgres, MySQL, or SQLite), and the Temporal service shows a dot while workflows have failed and another service is open.

## Links Between Data Services

Every location in every service is one URL, so a link can lead from any service to any other: a workflow links to its stream events and table rows, and a table links to its change history in Streams.
Following such a link, or pasting it into a new tab, opens the target service in the sidebar and scrolls its list to the target without moving the rest of the sidebar.
Studio remembers the last location of each service for the session. Switching to another service and back returns to the same table, stream, or workflow run, and the browser Back button returns across services too.

## Connected Database Label

People run Studio against local, dev, staging and production databases, often in several tabs at once, so the sidebar names the database each tab is connected to under a `Database` heading above the schema picker (`template1 · localhost:51214`, database name first so it survives truncation), with the full cleaned label, engine and the database's own name in a tooltip that opens on hover or keyboard focus.
The name comes from introspection at no extra cost (`current_database()` on PostgreSQL, `database()` on MySQL, the file name on SQLite), and embedders can pass a `databaseLabel` such as a host and port or a Console project and branch, which takes priority because many databases share a name like `postgres`.
Labels never show credentials: `formatDatabaseLabel` reduces connection URLs and key=value connection strings (`Host=db;Password=…`) to `host:port/database`, and cuts other text at the first secret: a `password`, `pass`, `pw`, `secret`, `token`, `auth`, `key`, `credentials`, `access_key` or `api_key` key, a user-name key, a `Bearer` token, or a keyless token such as a JWT (the format of Prisma API keys); invisible and look-alike characters can't hide a secret, labels without secrets are shown exactly as written (emoji, full-width letters and every script intact, minus direction overrides), and labels over 2,000 characters are dropped, both on the embedder's server and again inside Studio.
Embedders that own their page can pass `documentTitle` to put the database in the browser tab title, database name first (`template1 · localhost:51214 · Prisma Studio`) so narrow tabs still show the part that differs; the previous title comes back when Studio unmounts.

## Sidebar Schema and Table Navigation

The sidebar provides schema switching and active-table navigation so users can move through large databases quickly.
Table-name metadata is normalized into local TanStack DB state and queried live for responsive list rendering.
Only the table and stream lists scroll: the schema switcher and Studio views stay in place above them. Names too long for the sidebar end in an ellipsis and show in full on hover.

## Resizable Sidebar

The sidebar width is user-resizable from a drag handle on its right edge, so long table and stream names can be shown in full instead of being cut off at a fixed width.
The handle also supports keyboard resizing (`ArrowLeft` / `ArrowRight`, plus `Home` / `End` for the extremes), and the width is clamped to a 192px minimum and a 520px maximum, additionally capped at 60% of the viewport width on narrow screens, so both the sidebar and the main content stay usable.
The chosen width is persisted in local Studio UI state, so it survives navigation and reopening Studio; the default width is unchanged until the user resizes.

## Sidebar Table Name Search

Table filtering is available inline in the Tables header, so search is there when needed without permanent UI clutter.
The field opens and closes with keyboard-friendly behavior, filters table names in real time from local state, and supports `ArrowUp` / `ArrowDown` plus `Enter` to choose a table without leaving the keyboard.
The same hover affordance also exposes a refresh action next to search, so users can reload schema and table metadata from the sidebar header without permanently spending space on extra controls.
Choosing a filtered table, whether by `Enter` or mouse click, closes the search field and hands focus to the table grid so users can continue scrolling the new result set immediately.

## Sidebar Streams Navigation

Studio can optionally connect to a Prisma Streams server alongside the database connection and show a `Streams` service in the sidebar, with the stream list as its object list.
The list reuses the same compact navigation shell as table browsing, loads live stream names from the configured Streams base URL, and disappears entirely when Studio is embedded without Streams configured.
Streams also reuse the same inline filter disclosure as tables, so the `Streams` header can open an in-place search field with the same keyboard flow, real-time local filtering, and `ArrowUp` / `ArrowDown` plus `Enter` selection behavior instead of introducing a second sidebar filtering pattern.
That shared hover affordance also adds a stream-list refresh button beside search, so the current Streams server can be queried again on demand without opening the field first or adding permanent chrome to the sidebar header.

## Prisma WAL Table History

When Studio discovers a `prisma-wal` stream, the table header adds a history button beside refresh so users can jump straight from table browsing into the WAL event log for that table.
With no row selected, the button opens `prisma-wal` filtered to `table:"schema.table"`. With exactly one selected row on a single-column primary key, it narrows further to `table:"schema.table" AND key:"value"` so users can inspect one row's change history without hand-writing the stream query.
When that deep link lands on a `state-protocol` WAL stream, the stream view also shows a compact scope banner so the current table or row history stays obvious even if the raw search string is collapsed.

## Stream Event Browsing

Selecting a stream opens a dedicated event log view in the main pane instead of the table grid.
The view uses TanStack DB-backed infinite scroll to load the newest events first, shows summary columns for time, key, indexed fields, preview text, and payload size, and lets users expand one event at a time to inspect the full formatted content.
For `evlog` streams, the preview column summarizes request-shaped events as readable request lines such as `GET /product/acme-mug`, adding status and diagnostic text for failures or warning/error events while keeping the full JSON available in the expanded row.
For `otel-traces` streams, preview text summarizes spans from semantic OTEL fields, including request path, service, duration, and error status when available, so trace rows can be scanned without opening raw span JSON.
When a stream advertises a search schema with a primary timestamp field, the event log uses that configured timestamp for the row time column before falling back to legacy timestamp field names. This keeps schema-driven streams like GH Archive from showing `Unknown time` even when their canonical timestamp lives under a non-legacy field such as `eventTime`.
The stream chrome now mirrors the table view more closely: the header is reserved for controls, while a fixed footer summary box shows the latest event count and total logical payload bytes in human-readable units.
That footer count uses grouped digits like `12,345 events`, while the byte total stays compact by scaling units such as `MB` and `GB` instead of showing a raw comma-separated byte count.
That footer summary uses tabular numerals, so values stay visually stable as digits change without making the whole control cluster wobble on every `8` to `9` style update.
When a stream declares a routing key, the header adds a routing-key selector beside search even if the stream has no search schema. The selector opens a prefix-filtered, virtualized infinite list backed by `GET /v1/stream/{name}/_routing_keys`, keeps its own selected-key state, and expands its closed trigger to show the active key inline so the current filter stays visible.
When a key is selected, the same pill also exposes a hover-only `X` clear affordance in the trigger itself, so the duplicate selected-key row does not need to reappear inside the popover.
On streams that also expose an exact searchable field bound to the same routing-key pointer, Studio composes the selected key into the effective `_search` query so routing-key filtering and search still share one filtered event view. On streams without that search support, Studio instead applies the selected key on the normal stream read path.
That standalone keyed browse now restarts from the beginning of the stream whenever you pick a key, instead of reusing whatever near-head cursor the unfiltered stream was already showing. Studio follows the Streams `Stream-Next-Offset` cursor forward from `offset=-1`, so choosing an older key no longer lands on an empty tail window just because the key’s matching events are further back in history.
Because that plain keyed read path still does not expose routing-key-aware hidden-new-event counts, Studio also suppresses the `_details` live/tail long-poll loop as soon as the resolved stream descriptor proves the selected key is using the non-search browse path. That avoids booting a stream of hot metadata requests that cannot actually change the keyed result view.
If that standalone keyed read path yields no rows in the newest loaded window, Studio stops the automatic viewport-fill loop and shows a routing-key-specific empty state instead of repeatedly widening the read window in the background while looking broken.
Studio still treats `_routing_keys` as a best-effort browse surface whenever the server reports incomplete lexicon coverage, but that operator-facing lexicon status now stays in the Stream diagnostics popover instead of adding extra status copy inside the routing-key picker itself.
That same header also exposes URL-backed `Paused`, `Live`, and `Tail` modes, with `Tail` as the default. `Paused` stops background polling entirely, `Live` keeps the current hidden-new-events flow with the centered `new events` button, and `Tail` automatically reveals arriving rows, highlights them, and keeps the newest events pinned in view while you stay at the head of the stream.
When new rows arrive quickly on a very large stream, Tail now grows the visible window only by the newly revealed batch instead of switching to a full-history fetch, and it waits for the first event window to render before auto-revealing more rows so the list does not get trapped on the loading skeleton.
The footer jump buttons use the same shared tooltip treatment as the rest of Studio, so hovering the edge controls explains that they jump to the beginning or end of the visible stream history without introducing extra permanent labels.
On the active stream page, Studio now reuses the stream summary already embedded in `GET /v1/stream/{name}/_details`, so the footer count, byte total, and reveal logic no longer need a second `/v1/streams` polling loop just to track `epoch` and `next_offset`.
Studio keeps those follow controls compact, adds hover explanations for each mode, writes the active follow mode into the hash for deep-linking, and uses `_details` ETag long polling while a stream is actively following so live and tail updates arrive without the old 100ms metadata poll loop. That long-poll loop now stays alive across ETag updates instead of restarting itself on every successful wake, which avoids the noisy client-side canceled requests that used to appear between real `_details` refreshes.
Older-history loading stays on the same infinite-scroll surface, and the footer adds jump-to-start / jump-to-end controls so you can move between the oldest and newest visible ends without losing the anchored stream chrome.
Clicking the footer summary now opens a diagnostics popover above it, reusing the same long-polled `_details` descriptor instead of adding another stream-management request. That panel separates logical payload size from physical cost signals, breaks object storage into segments, index files, exact runs, routing runs, routing-key lexicon files, and manifest/meta bytes, and shows the matching retained-local-storage buckets plus node-local object-store request counters.
The remote and local storage sections now use compact collapsible ledger boxes instead of wide card grids, so users can scan the totals at a glance and expand the detailed accounting only when they need the breakdown.
The same popover also splits search coverage from run accelerators, so users can tell whether bundled companions are fully accelerating search right now and whether cross-segment run indexes, including the routing-key lexicon family used for alphabetical key listing, are caught up, backfilling, or simply waiting for the next full 16-segment span. Local retained-data totals also avoid double-counting the pending tail by treating it as a breakdown of retained WAL rather than a second additive bucket, and the local cache ledger now includes companion-cache bytes plus any routing-key lexicon cache bytes so the visible row totals line up with the Streams-reported local total. Request accounting uses the same compact ledger style with explicit `GET`, `HEAD`, and `LIST` rows rolling up into `Reads total`, separate `Puts total`, and a final request total for the current Streams node. The segment artifact row also includes a `Ready for upload` sub-line that shows how many local segments exist beyond the uploaded segment count. The `Segment data` row in object storage now also shows `Average segment size` in MB and `Average segment compression`, with each metric falling back to `Unavailable` when there are no uploaded segment objects to derive from.
When the Streams server also advertises node-wide cache limits through `GET /v1/server/_details`, Studio annotates the local cache rows with faint shared-cap labels such as `(512 MiB cap)` instead of pretending those limits belong to one stream. Segment and companion caches show those caps inline, while Routing and Exact caches share one centered disk-cache cap marker across both rows because they draw from the same server-side run-cache budget.
When Streams does not expose a meaningful lag duration for a coverage or accelerator row, Studio simply omits that lag text instead of rendering distracting placeholders like `Unavailable behind`.

## Stream Request Observability

When the active stream profile is `evlog` or `otel-traces`, expanded event rows can open a request details sheet from a correlated request ID, trace ID, or span ID.
Studio uses the active stream details' explicit `observability.request` descriptor to pair event and trace streams, instead of guessing from the first opposite-profile stream.
The sheet calls the Streams `POST /v1/observe/request` endpoint through Studio's `/api/streams` proxy, keeps the lookup in the URL hash as `streamObserve`, and renders a merged timeline, trace waterfall, primary evlog event, root-cause fields, service calls, span errors, source stream labels, and partial-result warnings from the single response.
If only one observability stream is available, the sheet still opens and explains the missing event or trace side instead of presenting an empty result as complete.
The local `ppg-dev` demo now seeds paired `app-events` and `app-traces` streams with realistic successes, failures, slow requests, event-only requests, trace-only requests, and deeper multi-service production-style traces, then appends fresh correlated requests on a timer so request details, Tail mode, and refresh behavior can be validated against a live local Streams server. `pnpm demo:ppg:seed-scale -- --streams-url <url>` appends deterministic scale data for local performance checks.

## Stream Search and Match Highlighting

When a stream advertises search capability in its `_details` descriptor, Studio reuses the same compact expandable search control used by tables instead of introducing a separate stream-only search box.
In the stream header, that control sits with the left-side stream actions and expands across the remaining header width, so filtering stays close to the aggregation toggle without squeezing into a tiny fixed field.
When the field is open, a small trailing close button sits inside the input so you can collapse the expanded search state directly from the active field.
Running a search swaps the event log over to the Streams `_search` endpoint, resets the visible list, and keeps infinite scroll paginating chronologically through filtered results instead of mixing searched and unsearched windows. When no filter is active, the stream view stays on the normal read endpoint so unfiltered browsing keeps the cheaper path.
Incomplete fielded queries such as `metric:` stay local in the search box until they become valid Streams search syntax, and incomplete field-name prefixes such as `met` also stay local when they are clearly on the way to a field suggestion like `metric:`. Accepting a suggestion no longer leaks that partial prefix into the URL or `_search`, so Studio does not briefly filter the stream on half-written syntax while you are still composing a clause. When the local query is invalid, the search control shows the exact syntax problem directly under the field instead of failing silently, and typed fields such as numeric aggregates can explain the accepted value forms right in that inline error.
The same search box also offers context-aware suggestions while you type. Opening the field now shows starter field clauses immediately, field-name prefixes complete into valid field clauses, incomplete fielded clauses suggest recent values from event rows already seen for that stream, and a completed clause followed by whitespace suggests boolean operators for building the next clause. Those value suggestions keep drawing from remembered rows for the active stream, so they remain useful even when the currently visible filtered result set is empty.
Field suggestions also show a friendly field-type label such as `string`, `number`, `boolean`, or `date`, so a clause like `unit:` reads as a string field instead of opaque search-engine metadata. Value suggestions can also show related metadata from the loaded rows, such as `unit: bytes`, which helps distinguish metrics-style dimensions without opening an event first.
The inline suggestion panel stays above the sticky stream header, sizes to its content instead of stretching across the whole view, and caps itself at 100 suggestions so broad fields remain usable without becoming a giant overlay. While it is open, background stream refreshes no longer reshuffle the list under your cursor, and keyboard navigation keeps one active row highlighted and scrolled into view.
Filtered infinite scroll now uses append-order search pagination and only shows the `Reached the beginning of the stream` message after the server has actually confirmed there are no older matching events left.
Stream search no longer asks Streams for `track_total_hits` at all. Studio now uses the normal `total` object returned by `_search`, which keeps the client aligned with the current Streams search contract while still supporting filtered progress, hidden-new-match counts, and jump-to-beginning behavior.
While a search is active, the footer summary switches from `events + bytes` to search progress, showing how many matching rows are currently loaded plus how far Studio has scanned back through the stream to find them. That scan depth is pinned to the currently revealed filtered snapshot, so passive `Live` and `Tail` checks do not make the number drift upward unless the visible filtered window actually changes, while the total stream event count in the same footer can still keep advancing with the live head. Once the filtered result set is exhausted, that progress still resolves to the full stream size so the footer and the `Reached the beginning of the stream` message agree instead of undercounting the last unmatched tail. That same summary box adds a subtle fill proportional to scanned coverage, and only the user-triggered infinite-scroll fetch path adds a brief neutral loading pulse so background follow-mode refreshes do not look like manual pagination work.
`Live` and `Tail` continue to work against that active filter, so newly matching events are discovered and revealed without dropping back to raw stream-head behavior.
When `Tail` pins the filtered list back to the newest matching events, that programmatic scroll no longer triggers older-page loading. Older filtered history still grows only when you actually scroll toward the bottom yourself.
That filtered follow logic also keeps a separate notion of the currently revealed matching head, so `Tail` can append only genuinely new matching events without suddenly pulling in older filtered pages just because the exact match total changed.
When you open a matching event, Studio highlights the matched fields and values inside the expanded JSON payload with the same yellow search treatment used in the table view, but only for the open row so large logs stay responsive. Unfielded searches highlight the matching value text without also painting every default-field name, and wildcard clauses such as `tieredstore.ingest.queue.*` highlight the matched prefix inside the expanded JSON value.

## Stream Aggregation Rollups

When a stream advertises search rollups, Studio adds an icon-only aggregation toggle in the stream header so users can inspect rollup data without leaving the event log without spending header width on a live count pill.
The aggregation strip groups cards by the rollup's primary dimension, so metrics like `process.rss.bytes` render under their real names instead of generic measure labels, and the secondary label prefers the metric unit when Streams exposes one.
For standard unit families such as bytes and durations, Studio auto-picks the most readable unit for the current value and lets you override it from the card itself.
Quick controls cover `5 minutes`, `1 hour`, and `12 hours`, and a small popover exposes longer presets, an `All` range for whole-stream history, plus an exact absolute range.
That custom range editor keeps a local draft while you type, so rerenders from the surrounding stream page do not snap the inputs back underneath you.
The absolute editor also uses separate date and time inputs instead of the browser's bulky `datetime-local` control, which keeps year editing stable and avoids the overlapping native control chrome that looked out of place next to the rest of Studio.
The aggregation strip's open state and active range are also shareable through the URL hash, but the `aggregations` flag only appears while the strip is open and the range is only kept in the hash alongside that open flag.
Aggregation refresh now follows the main stream mode instead of a separate toggle, but only while the strip is actually open: `Paused` freezes the metrics band, while `Live` and `Tail` keep an open aggregation strip current without spending background `_aggregate` requests when the strip is closed.
If a metric exposes multiple summary statistics such as `Average`, `P95`, or `P99`, the primary selector opens a small menu and any extra enabled statistics stack as additional cards in the same metric column with plain-text secondary labels.
Those unit and statistic preferences are treated as user-authored state in Studio's TanStack DB-backed UI store, so they survive range switches and returning to the same stream instead of being reset by whichever aggregate payload happened to load last.
Cards keep a fixed width inside their own horizontal scroller, the header toggle upgrades from raw rollup count to the real visible aggregation count once data loads, and only the event log itself scrolls so the surrounding stream chrome stays anchored.

## Schema Visualizer

Studio includes a schema graph view with table nodes, column metadata, and detected foreign-key relationships labeled as 1:1 or 1:n.
The visualizer now runs ELK auto-layout with component-aware spacing so disconnected tables do not collapse into the same visual band, and orthogonal step edges leave clearer corridors between nodes.
Dragged node positions are remembered in localStorage-backed UI state scoped per schema, so a manual arrangement survives leaving the visualizer, switching views, and full page reloads; tables without a remembered position (for example newly created ones) fall back to ELK auto-layout. A header-level `Reset layout` action re-applies the current ELK baseline and forgets the stored manual placement.
Users can pan/zoom, inspect key and nullable markers, and jump from a node directly to that table’s data view.

## Query Insights

Embedders can optionally provide live query snapshots through Studio's BFF bridge, and Studio shows them in a dedicated `Queries` view directly under the schema visualizer.
The view plots live query throughput and average latency from recent snapshot rows and successive snapshot updates, defaulting to the most recent 5 minutes with quick switches for 1 minute, 15 minutes, and 1 hour. The chart summary and query list follow the selected time window, including row execution and rows-returned counters, while historical first-snapshot rows render as latency context points instead of fake throughput spikes or cumulative totals. Live throughput points use one-second buckets at the query's observed time, live lines stay connected across short bursts, long unmeasured gaps break into separate segments, isolated samples render as points, and hovering the plot shows exact readings.
Users can filter by touched table, sort by operational signals, and open a detail sheet for SQL, metrics, query metadata, and optional recommendations. The detail sheet includes compact copy actions for the original SQL and the full recommendation payload, so users can move either into an editor, issue, or follow-up prompt without manually selecting long text.
The table and recommendation text label returned-row volume as `Rows Returned`; optional provider read-work estimates stay separate so rows returned are not described as reads.
When Studio's shared `llm` hook is available, the query table adds an Analysis column that analyzes newly observed query groups in the background, one at a time, and stops automatic work after the first five groups. Rows show a running indicator, a manual Analyze action, and a completed all-good, info, or warning icon; the detail sheet uses the same analysis queue for manual recommendations. Without that hook, the AI analysis UI is hidden.
If an embedder does not provide query insights, Studio hides the `Queries` menu item and stale `view=queries` URLs fall back to the normal default view.

## Migrations View

When the connected database carries Prisma ORM 8's migration ledger with at least one migration of the project or its extensions, Studio shows a `Migrations` item in the main navigation; databases without a ledger table, or whose ledger holds only the Prisma contract space's own migrations (`_prisma`), never see the entry. Those internal migrations are never listed. Studio reads the ledger from `prisma`, the schema Prisma ORM 8.0 keeps for its own tables, and falls back to `prisma_contract`, its name in the ORM 8 release candidates, so databases last changed by a release candidate keep their history; `prisma` wins when both hold a ledger. An application's own schema named `prisma` is ignored unless its `ledger` table has Prisma's `migration_hash` and `destination_core_hash` columns.
The view lists every applied migration newest-first — name, apply time, operation count, a destructive-change marker, and compact `+`/`−`/`~` chips summarizing what each migration did to models, fields, enums, and indexes.
Selecting a migration renders a visual, UML-style diff on a pan/zoom canvas built from the contracts Prisma records alongside the ledger (a content-addressed store joined onto each migration's origin/destination hashes): added models appear as green cards, removed models red with strikethrough, changed models amber with per-field detail rows (type, nullability, and default transitions rendered as before → after), plus enum cards and relation edges; untouched neighbor models render dimmed for context, and an `All models` toggle expands the canvas to the migration's full schema, including unchanged enums.
A model only turns amber when its own table changed (fields or indexes); gaining a back-relation whose foreign key lives in the other table keeps the model dimmed while the new relation edge is emphasized instead.
Switching between migrations morphs the canvas rather than rebuilding it: surviving model cards glide to their new layout positions and the camera refits over ~500ms, so stepping through adjacent migrations reads as one continuous story.
Collapsible detail panels show the executed SQL (per-operation class and exact statements) and a Prisma-schema-style diff of the migration — a unified, color-coded line diff of the before/after schema with long unchanged runs collapsed into click-to-expand folds — and the split between canvas and panel is resizable from a drag handle. The migration header floats over the canvas top edge so the diagram gets the full content height. The selected migration is tracked in the URL so views can be shared and revisited.
A migration whose contract is not available (Prisma stored none, for example because the project turned `db.ledgerContracts` off, or the stored one cannot be read) keeps its place in the list and its SQL panel, and the canvas shows one neutral line instead of a diff: "This migration's contract is not available, so its schema change cannot be shown." Studio never draws a missing contract as every model removed or added, and decides this per migration, so the other migrations keep their diffs.

## Data Grid Browsing

Table data is shown in a grid with server-backed pagination, filtered-row counts, loading feedback, and explicit empty states.
The footer keeps the infinite-scroll switch, page navigation, a page jump field, and a fixed rows-per-page dropdown in one compact control group, so users can either turn on lazy-loading, jump directly to a page, or switch page density from a known preset without leaving the grid. With infinite scroll on, rows load by scrolling instead of by page, so the footer drops the page controls and keeps the switch, in the same place, next to the row count; turning infinite scroll off brings the page controls back. In a narrow window, where the footer wraps onto two lines, the page controls sit on the top line and the switch and row count on the bottom line, so the switch stays in place there too. The "Infinite scroll" label always stays on one line; when the line is too short for the full row count, the count ends in an ellipsis and shows its exact value in a tooltip on hover, on a tap, or when reached with Tab, as long as part of the number is still visible. A count squeezed to nothing or pushed past the card's edge is skipped by Tab, so Tab never lands on something you can't see; a count that already has focus when it shrinks or fits again keeps it until you move on, so focus doesn't jump to the page.
Rows-per-page and infinite-scroll preferences persist across tables through local storage, while the known filtered-row count keeps the footer stable during page transitions for the same filtered result set. Infinite scroll preloads before the hard bottom edge, always appends in fixed 25-row chunks regardless of the paginated page-size setting, keeps filling tall viewports until the grid is actually scrollable, and appends new rows in place without snapping the grid back to the top.
Row editing, deletion, and insertion operate on the same loaded row window the grid displays, so with infinite scroll enabled staged cell edits save correctly even for rows loaded beyond the first 25-row batch.
Rapid sort and filter changes keep the latest request authoritative, and superseded table reads are aborted so a slower older result cannot overwrite the visible grid.
Wide tables virtualize their non-pinned columns so only the columns near the viewport are mounted. The virtualization window follows horizontal scrolling synchronously and grid re-renders only happen when the set of mounted columns actually changes, which keeps horizontal scrolling smooth, makes the last column reachable, and lets cell focus changes reveal off-screen columns without fighting user-initiated scrolling.

## Table Row Count Display

The grid footer shows the total number of rows in the current result set as a muted, thousands-separated label (for example `4,725 rows`), so users can gauge table size at a glance without paging to the end.
The label uses the same filtered count that drives pagination, so it reflects active filters and row search, and it stays exact for counts beyond JavaScript's safe integer range. When the adapter cannot count rows, the label is hidden instead of showing a misleading number.

## PostgreSQL Stored Temporal Values

When Studio reads PostgreSQL data through the `postgres.js` executor, `date` and `timestamp without time zone` values are normalized back to their stored wall-clock values before they reach the grid.
This keeps table cells, copies, and other row-backed UI surfaces from drifting with the host machine timezone, so a stored PostgreSQL timestamp is shown as the value that was actually written.
Values outside the JavaScript `Date` range, such as `infinity`, `-infinity` and BC dates, keep their exact Postgres text, so one of them can never blank a table or break a SQL query. You can type them into the cell editor, and date filters accept `infinity` and `-infinity` with any comparison operator.

## NaN and Infinity Shown as Stored

PostgreSQL `real` and `double precision` columns can hold `NaN`, `Infinity` and `-Infinity`. Studio shows them as exactly that text in the table view and the SQL view, never as NULL, so a special value can't be mistaken for missing data.
Query results travel to the browser as JSON, which has no NaN or Infinity, so the `postgres.js` executor keeps these values as their Postgres text, the same way `numeric` values already arrive. Finite values are unchanged. Editing another column of such a row writes only that column, so the special value stays stored, and copying such a cell and pasting it elsewhere saves the same value.

## Binary Values Shown as Hex

Binary columns (PostgreSQL `bytea`, the MySQL/MariaDB `blob` and `binary` family, and SQLite `BLOB`) show their bytes as `\x`-prefixed hex, like `\x48656c6c6f`, in the table view; SQL query results keep the value as the driver delivers it. That is the same form psql and pgAdmin use, so values can be compared directly, and it is lossless.
Long values are cut short in the cell with the total byte count. Cell, range and row copies carry the full hex, as do CSV and Markdown selection exports; JSON export keeps the raw Buffer JSON, so scripts get the machine-readable form. Studio decides by the column type, so a JSON column that merely contains a Buffer-shaped object is shown as JSON. The hex formatting is display-only: editing other columns of the row leaves the bytes untouched.
Editing a binary cell shows the same `\x` hex, every byte of it, and saves exactly the bytes typed: `\x` followed by two hex digits per byte (`\x` alone is no bytes). Anything else, such as plain text, is rejected with a message before anything is staged, so the editor never writes text into the column as bytes, and opening and closing it without a change writes nothing. Empty cells of a SQLite column declared without a type, and of a `bit` column, keep the text editor, as do cells holding text.

Pasting into a binary cell follows the same rule: wherever the cell editor takes `\x` hex, a paste does too. Pasted `\x` hex is staged as exactly those bytes; any other text is not pasted into that cell, and one message names the column and says how to write bytes; when other cells were pasted, the same message says how many rows were staged, so a separate confirmation never covers it. The rest of a pasted range still applies, the same way read-only cells are skipped, and a copied NULL cell pastes as it always has.

## Command Palette

`Cmd/Ctrl+K` opens a compact Studio command palette that immediately focuses search and filters available actions as you type.
A quiet `Commands ⌘K` row (`Ctrl K` off macOS) is pinned to the bottom of the sidebar, so people who don't know the shortcut can find the palette and learn it; clicking it opens the palette.
In table view it surfaces context-aware actions like row search, AI filtering, insert row, refresh, and page navigation, while the lower sections jump to tables and core Studio views.
Table navigation stays intentionally short by showing only the first 3 tables by default and the top 3 matches while filtering. If more tables exist, the palette shows an `x more...` entry that hands off into the existing sidebar table search so users keep one consistent table-filtering UI.
`Search rows` and `Filter with AI` work in two modes: typing the command name keeps them as focus actions for the existing toolbar inputs, while free text turns them into direct `Search rows: ...` and `Filter with AI: ...` actions that execute immediately. Keyboard selection stays active from the moment the palette opens, so arrow keys can move through results before any typing, and the list auto-scrolls the active result into view as you move into lower sections.

## Column Controls and Metadata

Columns support drag-and-drop reordering, resizing, sorting, and pinning to keep important fields anchored during wide-table review.
Header cells surface model metadata such as primary key, foreign key, required, computed, autoincrement, and datatype.
When a narrow column cuts off the type, hovering the column name or tabbing to it shows the full type (and the full name, if that is cut off too), so long types such as `datemultirange` stay readable without widening the column. Very long types stop after six lines. A header that fits gets no tooltip.
Every header tooltip is reachable from the keyboard: Tab moves to the primary key, foreign key, required, computed and auto-increment icons and to a cut-off or SQLite-annotated type, with a subtle focus ring, and the icons have short names screen readers announce. Escape closes a header tooltip without clearing the cell selection.
Resize handles stay centered on the real column boundary with a forgiving full-height hit target, so resizing does not require pixel-perfect pointer placement.
Column widths stay bounded to practical defaults, and long text or JSON values respect that same max width by clipping with a standard ellipsis instead of forcing the grid wider than the chosen size.
Pinning and drag reordering now animate the affected header and visible cells with a short CSS transition, so column layout changes read as motion instead of abrupt jumps. Sticky header layering also keeps the top-left selector corner above the scrolling row-selector column, so the empty spacer cell stays visible while the grid moves underneath it.

## Column Stats for PostgreSQL Columns

The chart button in a column header (next to pin and sort, reachable with Tab and Enter) shows what a column holds without writing SQL: how many distinct values it has, its most common values with their share of rows, the share of all other values, and the share of NULLs.
Studio reads these numbers from Postgres's own planner statistics (`pg_stats`), with one catalog query per open and a five-second timeout, so they appear at once on a table of any size and never scan it. They are estimates from a sample, cover the whole table rather than the current filter, and say when Postgres last analysed the table; a table that was never analysed shows "No statistics yet", and a view says Postgres keeps no statistics for views.
Only the PostgreSQL adapter offers it, and only in the table view, not for SQL results.

## Readable PostgreSQL Type Names

Wherever Studio displays a column's datatype (table header cells, the filter column picker, and the schema visualizer), native PostgreSQL catalog names are shown as their common SQL aliases: `int8` appears as `bigint`, `int4` as `integer`, `int2` as `smallint`, `float8` as `double precision`, `float4` as `real`, `bool` as `boolean`, and `bpchar` as `char`, with array types keeping their `[]` suffix (`int8[]` shows as `bigint[]`).
Short catalog names already in common use (such as `timestamptz` and `varchar`) stay as-is, and user-defined types and other dialects are untouched.
Header cells and the cell editor's "type: …" label show native types in lowercase, but user-defined types such as enums keep the casing they were created with, so a Prisma `enum OrderStatus` reads as `OrderStatus` in the header and `type: OrderStatus` in the editor, as it does in the schema visualizer.
The mapping is display-only, so filtering, editing, and SQL generation keep using the real catalog names.

## SQLite Declared Column Types

In SQLite, a column's declared type (`datetime`, `varchar(255)`, `boolean`, as written in `CREATE TABLE`) is different from the storage affinity SQLite derives from it (`NUMERIC`, `TEXT`). Table header cells show the declared type SQLite reports, so a `datetime` column reads as `datetime` rather than `numeric`. View columns show whatever type SQLite reports for them.
When the affinity differs, hovering the column name or type (or tabbing to it) shows the declared type exactly as SQLite reports it plus `SQLite affinity: NUMERIC`. Long types truncate before the column name does, and the tooltip shows them (very long ones stop after six lines). Columns declared without a type fall back to their affinity (`blob`) with a "No declared type" tooltip. PostgreSQL and MySQL headers show their type as before, with a tooltip only when it is cut off.

## Inline Table Filters

Table filtering starts from a simple column picker in the toolbar and renders filter pills inline in a fixed row above the grid headers.
New pills open with the selected column prefilled, the operator unset, and the value ready for typed entry, then apply with Enter or the inline check action. The same picker can also add a raw `SQL WHERE clause` pill for advanced cases that need adapter-native filtering.
Draft pills dismiss cleanly with `Esc` or click-away: unused new pills are removed, while existing pills close editing and resync the applied filter.
Operator choices are type-aware: ordered operators only appear for numeric/date/time columns, text-search operators only appear for text-like columns, and equality-only types such as UUID, JSON, and binary columns stay constrained to the operators they can actually support.
Saved pills are syntax-validated before they reach the URL. Invalid pills stay visible with a yellow warning outline and hover message, but they are not serialized into the shareable filter hash until fixed. SQL pills use the same warning flow, accept a single `WHERE` clause fragment with an optional leading `WHERE`, and then run async SQL lint in the background against a full `SELECT ... WHERE ...` statement.
That SQL lint does not block the initial apply, so advanced filters can execute immediately. A later lint failure turns the pill yellow with the lint error as the explanation, but it stays advisory and does not rewrite the already-applied URL state.
On a text column an empty value is an empty string: `=` with nothing typed finds the rows whose text is empty (`''`), and `!=` finds the rows with non-empty text. To find missing values, use `is` / `is not` with `null`, since SQL never treats NULL as equal or unequal to anything. On a nullable column of another type, or one that has a default, such as an `interval` column, an empty value finds no rows rather than failing the query.
The picker keeps readable database type names like `timestamptz`, and the pill row stays in place while the data grid scrolls, wraps across lines when needed, and keeps applied filters encoded in the URL hash for shareable views.
Filter pill controls also declare their own sizing, font, and control resets so embedded host products cannot distort the pill layout with global button/input CSS.
When users switch to a different table and later come back, the inline pills resync from the current URL state instead of reviving stale per-table drafts that are no longer applied.

## Filtering and Searching by UUID

If you can see a UUID in the grid, you can filter and search by it. Studio accepts any UUID in the standard 8-4-4-4-12 hex form, in any letter case and with surrounding spaces ignored, including the nil UUID `00000000-0000-0000-0000-000000000000`, the max UUID, UUIDv7 and IDs from tools that do not set the RFC version bits.
On Postgres, an `=` or `!=` filter on a uuid column compares it as a uuid rather than as text, so letter case does not affect the comparison: `=` includes the row with the supplied UUID and `!=` excludes it, and the primary-key index can serve the lookup. SQLite has no native uuid type, so matching there is an exact text comparison: enter the value in the letter case it is stored with. Values that are not UUIDs, such as `not-a-uuid` or one a character short, still get a clear warning on the filter pill.

## AI-Assisted Table Filters

Embedders can optionally provide a single async `llm` hook on `Studio`, and the table filter flow uses that shared transport with a `table-filter` task. This is the only supported AI integration surface.
When configured, the table toolbar shows a single shared filter control: the left side opens the manual filter picker and the right side acts as an inline AI prompt that expands in place without adding a second bordered field. If no `llm` hook is provided, Studio falls back to the compact manual filter button with no empty AI affordance.
The shared shell keeps the surrounding toolbar buttons aligned and preserves a clear gap to the refresh or other host-supplied end controls as it grows. The local demo can also disable all AI affordances explicitly through `STUDIO_DEMO_AI_ENABLED=false`, which is useful when an Anthropic key is present but the embed should behave like a manual-only Studio.
The local Anthropic-backed demo keeps provider secrets and prompt text out of request logs, so enabling the sample `llm` flow does not echo credentials or user input into terminal output.
The prompt also includes the current date and time, so relative requests like `today`, `last month`, or `last year` can be resolved against a concrete timestamp, and it includes per-column supported operators plus explicit syntax rules for null checks, text search, UUIDs, JSON, arrays, ordered comparisons, and the SQL fallback format.
AI responses are syntax-validated with the same rules as manual pills. Studio tells the model to prefer predefined column filters and only fall back to `{"kind":"sql","sql":"..."}` when the request cannot be expressed that way, then retries once with the raw response and validation issues if the first answer is invalid.
When AI creates a filter, the pill keeps the original request as local UI metadata. Hovering a valid AI-generated pill shows that request in a green explanation bubble, while invalid AI pills keep the yellow warning bubble and include the original request as secondary context.

## Global Row Content Search

Active-table search supports typed planning across columns, combining text matching with boolean, numeric, UUID, date, and time parsing.
PostgreSQL adds broad built-in type coverage via cast-to-text fallback, while MySQL and SQLite prioritize efficient cheap/moderate predicates.

## Search Guardrails and Match Highlighting

Full-table search is debounced, limited to one in-flight query per adapter, and hard-capped with a 5-second timeout.
Matching substrings are highlighted in the grid, and timeout errors explain that table-wide search can be expensive on large tables.

## SQL Editor Intelligence

The SQL view uses a full CodeMirror editor with dialect-aware syntax highlighting and schema-aware autocomplete for schemas, tables, and columns, alongside SQL keywords and types.
A new SQL tab opens empty with a `Write SQL...` placeholder and the cursor ready, so it shows no lint error before you type, and Run SQL stays disabled until there is a query to run. A saved draft from an earlier visit is restored instead.
Highlighting uses Prisma brand colours (cyan keywords, yellow strings, red literals, indigo types and built-ins) through per-theme `--code-*` tokens, so code stays legible in both light and dark mode.
Autocomplete is built from live introspection metadata, so suggestions track the current database structure without manual refresh workflows. Each suggestion names its kind with an icon and a word, as described in SQL Autocomplete Kinds and Column Types.
The active schema selector is also used as the default SQL namespace, so unqualified queries like `select * from order_items` run and lint against the selected schema instead of always resolving through `public`.
PostgreSQL, MySQL, and SQLite linting runs asynchronously through guarded parse/plan `EXPLAIN` paths and shows inline diagnostics while preserving the normal run/cancel query flow.
Diagnostics underline the offending name (for example the missing table, also when its schema qualifier is quoted), comment markers inside quoted names and strings are not read as comments, and comments are never flagged, so a query that starts with a `--` note lints the same as one without it.
On PostgreSQL and SQLite, an unfinished statement, such as `select * from ` or `... where`, is marked with a small point where the statement ends (after its last word, or after a trailing comment) instead of an underline on a character that is not wrong. On Postgres the underline lands on the right word even when emoji come earlier in the query, because Studio counts the characters Postgres reports, not JavaScript string units.
The same lint transport also validates saved table-level SQL filter pills in the background, so Studio reuses one dialect-aware SQL validation path for both the SQL editor and advanced inline table filters.
Keyboard execution supports `Cmd/Ctrl+Enter`, and in multi-statement scripts it runs only the top-level statement at the current cursor. Statement boundaries follow the active dialect's quoting and comment rules, so MySQL backslash escapes, backtick identifiers, and `#` comments do not split or merge statements.
Large SQL result sets stay responsive while you keep editing the query because result-grid rendering is isolated from editor keystrokes unless the executed result itself changes.
Long SQL lines wrap inside the editor instead of stretching the overall page wider, so writing large queries stays readable on narrow viewports.

## SQL Results Always Belong To The Last Query

Running a query in the SQL view clears the previous rows and their "row(s) returned" line right away and shows "Running query..." until it finishes.
If the query fails or you cancel it, only that message is shown, so rows from an earlier query can't be mistaken for its output.

## SQL Autocomplete Kinds and Column Types

Each SQL autocomplete suggestion says what it is, so people who barely know SQL can tell a table from a keyword or a SQL type before they pick it. A lucide icon on the left and a word on the right name the kind: `Keyword`, `SQL type`, `Schema`, `Table`, `Column`, `Alias` (a table alias in the current query), or `Command` (the MySQL and SQLite command-line client words that CodeMirror also suggests).
Column suggestions also show the column's type, named as the grid's column header names it (for example `timestamptz` or an enum's own name), so the right value can be written without opening the table.
The icons follow Prisma Console's icon set and are drawn in one muted colour as inline SVG, so they read the same in light and dark mode and need no CSS images that a host page's content security policy could block. This works on PostgreSQL, MySQL, and SQLite.

## Resizable SQL Editor

The SQL editor keeps a set height and scrolls internally, so running a query never collapses it and a long query never squeezes the results out of view.
Drag the handle on its bottom edge to change the height, or focus the handle and use `ArrowUp` / `ArrowDown` (`Home` / `End` for the extremes); double-click returns to the default.
The height is remembered across reloads and limited to 70% of the view; in short windows the editor gives way so some results stay visible. Row counts, errors, and AI notes appear between the editor and the results.

## AI SQL Generation

Embedders can optionally provide the same async `llm` hook on `Studio`, and the SQL view uses it with a `sql-generation` task to turn natural-language requests into SQL.
When configured, the SQL toolbar adds an inline prompt plus `Generate SQL` action that writes the generated statement into the editor without running it, then focuses the editor so `Cmd/Ctrl+Enter` or the existing `Run SQL` button can execute it as the next explicit step.
The prompt context is built from live introspection metadata, including the concrete database engine, active SQL dialect, and available schema/table/column names, but it excludes row data and query results.
AI responses must satisfy a strict JSON contract with generated SQL, a short rationale, and a yes/no visualization decision, and Studio retries once if the model returns malformed JSON.
When SQL lint validation is available, generated SQL is validated before it is shown; invalid generated SQL is sent back to the model with the lint diagnostic so Studio can show a corrected statement instead of exposing a broken draft.
Submitted AI requests are also stored locally in the SQL-view TanStack collection, so an empty focused prompt field can browse older requests with `ArrowUp` / `ArrowDown` as placeholder-only previews before committing one back into the input for editing.
Provider output-limit failures are surfaced explicitly and can feed into the next JSON-correction prompt instead of showing up as a vague parse failure. The visualization decision from AI generation is also preserved so the later manual run can still auto-chart graph-worthy results.
If AI-generated SQL fails when the user runs it, Studio sends the original request, failed SQL, and database error back to the model, then replaces the editor with a corrected query without auto-running it.

## AI SQL Result Visualization

When SQL query results are visible and `llm` is configured, Studio can also turn the returned rows into an in-grid Bklit visualization.
The visualization uses a minimal summary-row trigger labeled `Visualize data with AI`, right-aligned beside the query result count, and mounts the generated chart above the SQL result headers inside the shared scrollable grid without a regenerate control.
Studio sends the executed SQL, the concrete database engine, and the full result row set to the model, and when the result came from `Generate SQL with AI` it also includes the original natural-language request for extra visualization context. The model is asked for a strict Studio-owned Bklit chart config for `bar`, `horizontal-bar`, `line`, `pie`, `doughnut`, or stacked `bar`/`horizontal-bar` charts; arbitrary Chart.js-style options, callbacks, plugins, and non-primitive row values are rejected before rendering.
Mounted charts sit inside an in-grid background band that stays tied to the visible result viewport instead of the total table width, while the chart itself stays centered and width-clamped between 300px and 1200px so wide result grids do not force giant charts.
When SQL is generated through AI, the same model call also decides whether the expected result is graph-worthy; if it says yes, Studio auto-generates the chart after the user manually runs that generated SQL instead of waiting for a separate chart button click.
If another query starts running, the visualization resets immediately so stale charts do not persist across changing result sets. Visualization generation also retries up to two times on malformed JSON, invalid chart configs, or explicit provider output-limit failures.

## Cell and Row Selection Modes

Selection uses a typed state machine with mutually exclusive modes for cell-range selection and row selection.
Users can extend ranges with pointer gestures or Shift+arrow keys and clear active selections with Escape. The grid uses two fills with two meanings. The row under the pointer gets a faint neutral grey; anything you have chosen, whether selected rows or a selected cell range, gets the same quiet tint of Prisma's cyan. The two are close in brightness and told apart mainly by hue, and selected rows also show their tick. Selected rows and ranges keep their tint under the pointer, pinned cells included, and muted text on a selected row, such as "(empty string)", keeps at least 4.5:1 contrast.
Cell ranges follow the columns as they appear on screen, so with a pinned column a range, a copy or a paste covers exactly the columns the user sees between its corners.
Selected rows show a quiet tick in the first column, so selection doesn't rely on colour alone. Row selection follows spreadsheet habits: a click selects just that row, a click on a ticked row unticks it, Shift-click selects every row between the last-clicked row and this one, Cmd/Ctrl-click adds or removes one row, and dragging selects the rows it passes (Cmd/Ctrl-drag adds another block, or unticks one when started on a ticked row). From a focused cell, Shift+Space selects its row, Shift+Up/Down extends the rows, and Cmd/Ctrl+Shift+Up/Down extends to the first or last loaded row. The header box shows a dash when some rows are selected and clears them all in one click (or selects all when none are).
Screen readers hear the same state: each row's first cell reads "Selected" or "Not selected", and a polite status announces changes such as "3 rows selected" or "No rows selected".

## Clipboard and Context Menu Workflows

Studio supports copy for individual cells, row-level selections, and rectangular cell ranges using tabular clipboard formats.
Like a spreadsheet, copying an empty or NULL cell puts an empty value on the clipboard instead of leaving the previous content there, so the next paste never uses a stale value. In multi-cell copies, empty and NULL cells become empty fields, so columns and rows stay lined up when pasted into a spreadsheet. When there is nothing to copy, such as a selection whose rows are gone or keyboard focus on a toolbar button rather than the grid, copy leaves the clipboard alone.
Paste operations map matrix values into selected writable cells, enabling spreadsheet-style bulk update workflows. With no cells or rows selected, pasting a single value goes into the focused cell, so pasting after clicking or arrowing to a cell works like a spreadsheet. That only happens while keyboard focus is in the grid, the focused cell is on screen and writable, and the clipboard holds one value: text with line breaks or tabs would spread into cells you never selected, so it still needs a selected range. A plain click outside a range clears the range as the mouse button goes down, so a paste never lands in cells you have already clicked away from.

## Selection Export Formats

When rows or cell ranges are selected, a compact `copy as` menu appears in the view toolbar for exporting the current selection as Markdown, CSV, or JSON.
The same menu serves the table toolbar and the SQL toolbar next to the run control, so a query result leaves Studio exactly like table data instead of one cell at a time.
Markdown and CSV exports can copy directly to the clipboard or save to disk with optional column headers, while JSON exports keep the selected visible columns as keyed objects.
All export formats reuse the current grid column order and pinned-column layout so the exported shape matches what users are working with.

## Typed Cell Editing

Editable cells open popover editors with datatype-specific controls for raw text, numeric, boolean, enum, JSON/array, date, and time values.
Save/cancel keyboard behavior is standardized, and null/default/empty semantics are handled explicitly per input type.
Text that isn't valid JSON is never saved: the JSON editor stays open with what you typed and says what is wrong, whether you press Enter or Tab or click outside it.
Native PostgreSQL arrays can be edited from JSON-style array values and are always written back as explicit `array[...]` constructor expressions with an array-type cast, so writes never depend on driver-specific array parameter serialization.
PostgreSQL user-defined enum arrays also persist through that same staged-edit flow, with schema-qualified casts emitted in a form PostgreSQL accepts for `enum[]` writes.
SQLite columns with date-like declared types (`date`, `datetime`, `timestamp`) are edited as text and stored as-is despite their NUMERIC affinity, matching how SQLite itself stores date strings.
Numeric editing never writes `NaN`: input is only coerced to a number when it actually parses as one, and non-numeric text is passed through so SQLite NUMERIC-affinity columns keep it as text while stricter databases reject it with a clear error.

## Picking Enum Values From The Keyboard

Enum cells (PostgreSQL enum types and MySQL `enum` columns) can be edited without the mouse. When the editor opens, focus is on the cell's current value (or on the first choice when none matches it, as in an untouched insert-row cell of a nullable column without a default); the arrow keys (and `Home`/`End`) move between the values, wrapping at either end, including `(NULL)` and the insert row's `(default value)` choice, and pick the value they land on.
`Enter` stages the picked value and returns focus to the grid, `Tab` stages it and moves on to the next cell, and `Escape` closes the editor without changing anything, the same as in every other cell editor.

## Multi-Line Text Editing

Notes, descriptions, addresses and other text keep every line break when you edit them. Text columns (such as `text` and `varchar`) open in a box that grows with its content up to about a dozen lines, or less in a short window, and then scrolls, so long values are readable before you change them.
`Enter` saves, `Shift+Enter` adds a new line, `Escape` cancels, and `Tab` / `Shift+Tab` save and move on, as in every other cell editor. A value with line breaks opens with the caret at the end, so a stray keystroke can't replace a whole note; single-line text opens fully selected, so typing replaces it.
Studio compares your edit with the stored text, so line breaks you didn't touch are written back as they were, including Windows-style `\r\n`, and a value you didn't change is never written back at all. Only in a value that mixes styles (some `\n`, some `\r\n`) can a very large edit, or `Enter` typed right next to an existing line break, save an untouched break in the other style; the lines themselves always stay exactly as you see them. Non-text types such as `uuid` keep a single-line input, unless their value already holds a line break (a PostgreSQL `xml` value, an untyped SQLite column), so a single-line box never drops one.
While an input method (for example Japanese or Chinese input) is composing, `Enter` confirms the composition instead of saving the edit; once it is confirmed, `Enter` saves as usual, including on Android keyboards that report every key as an input-method key. Typing stays quick in long values, such as a 300 KB log or document.

## Dates Saved Exactly as Typed

Typing a date or timestamp into a cell saves exactly what you typed: Studio never shifts it by any timezone or rolls an impossible date over, so a booking at 10:00 stays 10:00 wherever Studio runs.
Studio doesn't guess either. Dates are written year-month-day (`2026-03-04`); an ambiguous `04/03/2026` is refused with both possible spellings, and a `timestamptz` needs an offset, with your own offset for that date suggested.
The editor stays quiet while you type and never changes size; a one-line reason ("February 2026 has 28 days.") appears only if you try to save a value that can't be saved.

## Staged Multi-Cell Editing

Existing rows can stage edits across multiple cells and rows before anything is written to the database.
Staged cells stay visible with a warm staged tint and preserved amber border, `Tab`, `Shift+Tab` and `Cmd/Ctrl` + arrow keys move editing directly into neighboring cells (`Tab` forward and `Shift+Tab` back, wrapping between rows like a spreadsheet), and the toolbar promotes a shared `Save x rows` action once edits are pending.
Clicking away from an edited cell still stages that change, so you can move around the grid with the mouse without having to press `Enter` first.
A muted blue focused-cell border keeps keyboard navigation anchored even outside edit mode: arrow keys move that focus like a spreadsheet, `Shift` + arrow starts cell-range selection from it, and insert-row drafts focus their first cell immediately.
Editing works like a spreadsheet: the first click only focuses a cell, so clicking around to read, copy or select never opens an editor by accident. Click the focused cell again, double-click, press `Enter` or `F2`, or just start typing to edit, and `Backspace` or `Delete` opens the editor empty (boolean and enum cells open their usual pick list), so you can clear a cell or retype it; the change is staged when you save the edit as usual (`Enter`, `Tab` or clicking away) and `Escape` cancels it. Typing only counts when the focused cell is on screen and focus didn't just arrive from elsewhere, so stray keystrokes stay out of cells. `Escape` cancels an edit without staging it.
Shift-click on a cell selects the block from the focused cell, `Cmd/Ctrl+A` selects every cell on the page for copying, and `Cmd/Ctrl+Shift` + arrow extends a range to the edge of the loaded data. Because one copied value fills the whole selection, a paste that would change more than 20 cells asks first.
That same focused-cell model also powers keyboard copy fallback, so `Cmd/Ctrl+C` still copies the current cell value even when focus has moved with arrow keys but no explicit cell range is selected.
Saving those staged edits is guarded by a compact confirmation dialog that says in plain words what will be written, counting new rows and changed rows separately (for example "Insert 1 row and update 2 rows in the database?"), so a new row is never described as an update and batch writes stay explicit before Studio sends them to the database.
While staged edits exist, row-changing controls like filter, search, sort, and pagination lock in place so the visible result set cannot drift away from the staged cells. An applied global search stays applied (read-only) until the edits are saved or discarded. Those blocked interactions kick the yellow `Discard edits` button into a short CSS wiggle instead of silently doing nothing.
When a cell is staged from page 2+ and the active row-search term has not changed, Studio now keeps that same page index instead of jumping back to page 1, so the edited row stays visible and the shared save action can commit immediately.
The same staged-edit actions also appear in `Cmd/Ctrl+K`, so you can save or discard without leaving the keyboard and without learning a second set of labels.
Insert-row drafts use that same staged editing model, so new rows and existing rows share one save/discard workflow instead of separate persistence behavior, and the focused cell stays on the same screen position when sorting, filtering, or paging swaps in new visible rows.

## Tab Moves Between Cells

`Tab` and `Shift+Tab` move the focused cell one column right or left, like Excel or Google Sheets, so you can walk along a row from the keyboard without opening an editor. At the end of a row they wrap to the next (or previous) row, the cell they land on scrolls into view, and they never start an edit or change data.
Tab is only taken while the grid itself has keyboard focus and nothing is selected: in the search box, filters, dialogs, column headers and toolbar, or with rows ticked or cells selected, it moves focus as usual, so the toolbar's selection actions stay reachable. `Tab` past the very last cell, or `Shift+Tab` before the very first, moves focus out of the grid; Studio keeps your place, so coming back carries on from the same cell.

## Relation-Aware Navigation

Foreign-key cells expose direct navigation actions that open the referenced table with a generated equality filter.
This makes cross-table investigation fast without manually rebuilding filters for related records.
Studio also infers reverse relation columns for inbound foreign keys, so a parent table can expose read-only links into related child rows without storing extra schema metadata.
Those virtual back-relation columns default to the end of the grid, can still be rearranged like other columns, and keep the same filtered-navigation behavior in the reverse direction.

## Insert, Update, and Delete Workflows

Updates and deletes use optimistic collection mutations so feedback is immediate while persistence completes in the background.
Insertion supports staged draft rows with per-cell editors and explicit save/cancel controls before committing.
Saving staged edits, discarding staged edits, and selected-row deletion all use compact confirmation dialogs that count the affected rows or cells so destructive and write-heavy actions stay explicit before they run.

## Database Defaults in New Rows

A new row shows what the database will do with every cell you leave untouched: `(default) now()` (the database default expression read during introspection), `(auto-increment)`, `(computed)`, `NULL`, or `(required)` when the column needs a value and has no database default.
Saving leaves untouched columns out of the `INSERT`, so the database applies its own defaults on PostgreSQL, MySQL and SQLite; Studio never fills in `""`, `0`, `false` or a 1970 date on its own, and for a required column left empty the database decides: it usually rejects the row with its own error (MySQL does in strict mode, its default; without it MySQL fills in `''` or `0`), though a trigger or domain default can still supply a value. One exception: on MySQL, Studio finds a new row by its primary key, so it refuses to save a row whose primary key is neither entered nor `AUTO_INCREMENT` before sending anything.
An explicit `NULL` or empty string is a deliberate action at the bottom of the cell editor ("Set to …", reachable with the down arrow from the empty field), offered only where it changes the result: `NULL` on nullable columns that have a default, the empty string on text columns. Enum columns list these as choices instead: `(NULL)` on any nullable enum, plus `(default value)` or `(required)` to go back to untouched. Either way it is stored exactly as chosen; clearing what you typed returns the cell to the database default.
Defaults that only Prisma Client applies (`@default(cuid())`, `@default(ulid())`, `@default(uuid())`, `@updatedAt`, ...) do not exist in the database, so Studio shows those columns as `(required)`.

## Operation Console and Error Visibility

Introspection and data operations emit structured success/error events with SQL text, parameters, timestamps, and status.
The Console view is a log with one row per operation (status, operation, a one-line SQL preview, time), so many operations can be scanned at once.
Clicking a row opens the full SQL, parameters and a copy action; failed rows show their error in the row and start open with the adapter and full message. Error toasts link directly to Console for fast diagnostics.

## Telemetry Opt-Out

Studio uses the same checkpoint usage-data service as other Prisma tooling for launch telemetry and update notices.
Teams that do not want Studio to send that usage data can disable it with `CHECKPOINT_DISABLE=1`, matching Prisma's documented CLI opt-out behavior.

## Persistent Studio UI State

Studio stores shared UI state in TanStack DB collections, including per-table drafts, selections, and metadata caches.
Sidebar state, theme preference, and scoped interaction state stay consistent across components and sessions.

## TanStack DB Mutation Guardrails

Studio includes development-time guardrails that detect unusually high TanStack DB mutation volume in a single event-loop tick.
When a mutation burst is detected, Studio reports the triggering collection and operation so regressions are found early.
Strict mode can escalate warnings to thrown errors for debugging performance-sensitive flows.

## Theming and Embedding Customization

Embedded hosts can provide custom theme variables (object or CSS) while Studio supports explicit `light`, `dark`, and `match system` theme modes.
Hosts with their own theme setting can pass it as `themeMode`, so Studio always matches the surrounding product and follows the operating system when the host selects `system`. Passing `onThemeModeChange` as well lets the command palette change the host's setting; without it, Studio hides its appearance controls.
The dark theme uses Prisma Console's greys for surfaces, borders, and text, with the colour Prisma mark beside white text, so embedded Studio reads as part of Console.
Theme values are applied across Studio roots and portal surfaces at runtime, and the command palette can switch Studio between actual system color-scheme following and persistent local overrides without introducing a separate theme system. If media queries are unavailable, Studio falls back to the host document `dark` class.
Theme root classes and variables are synchronized before paint, and supported browsers wrap explicit theme changes in a view transition, so switching appearance modes does not flash a partially updated mix of old and new tokens.
Palette theme toggles stay interactive in browsers that expose the View Transition API, so `Match system theme` can be turned both on and off in place without closing the palette or getting stuck on the system setting.
Shared buttons, inputs, filter pills, visualizer nodes, confirmation dialogs, staged-cell overlays, grid cells, compact pagination controls, and the Prisma navigation mark resolve readable dark-mode treatment from those theme tokens and assets, so toolbar controls, page pickers, inline filters, schema cards, prompts, staged edits, table values, and the Studio brand chrome stay visible on dark host surfaces.
Toasts use the same popover, text and border tokens in the active theme, so an error toast is a dark card in dark mode, whether the theme follows the system or is chosen in Studio. Keyboard focus on a toast or its action button shows a ring in Studio's `--ring` colour, visible in both themes.
When Studio runs in a full-page shell whose document has no host-authored background, it also syncs the resolved theme to the document root (`color-scheme` plus Studio's background color), so overscroll areas and the space behind Studio's rounded corners match the active theme instead of staying white. Host pages that style their own `<html>`/`<body>` background are left untouched.

## Host Embedding Controls

Embedded hosts that own their own navigation or product chrome can pass optional `allowedViews`, `chrome` (`navigation`, `inset`, `commandPalette`, `tableHeading`, `columnTypes`, `columnBadges`, `refreshSchema`), and `onLocationChange` props to `Studio`.
`allowedViews` hides disallowed views across navigation, the command palette, cross-view links, and toast actions, falls back to the first runnable allowed view (rewriting disallowed hash targets in place), and fails closed when no allowed view is runnable.
All options default to Studio's standalone behavior when omitted, so existing hosts see no change.

## Embeddable Recorded Schema and Branch Comparison

`SchemaDiff` exposes the Migrations view's model cards, relation canvas, and schema panel without Studio providers or navigation.
Hosts can show a complete recorded contract without status badges or compare two applied snapshots; SQL appears only when migration operations are provided.
`readRecordedSchema` reads the latest Prisma 8 app contract through a PostgreSQL executor and reports missing snapshots explicitly.
The self-contained MCP Apps resource supports ChatGPT plugins, host themes, and host messages for missing snapshots. It needs no database credentials in the browser.
