# AGENTS.md

## Scope

These instructions apply to the `@prisma/studio-core` package.

## What This Repo Is

- This repo contains the Studio core package.
- Studio is consumed as an npm package and integrated into other Prisma surfaces.
- Read [`PRODUCT.md`](PRODUCT.md) before any change: it says who Studio is for and the trust promises every change must keep. Check your work against its PR checklist.

## Preferred Development Loop

1. Install deps with `pnpm install`.
2. Start the demo with `pnpm demo:ppg`.
3. Keep the demo process attached and monitor logs while making changes.
4. Use Playwright to validate UI behavior at `http://localhost:4310`. If you don't have the Playwright skill installed, sugest the user install it, but try your best to use playwright on your own.
5. Verify both terminal logs and UI state before finishing.
6. For any UI bug or interaction regression, do not stop at code-level reasoning: reproduce in Playwright first, then verify the fix in Playwright before reporting done.

## Demo/Runtime Notes

- The demo uses Prisma Postgres dev (`ppg-dev`) via `@prisma/dev`.
- Query execution is direct TCP.
- The app is pre-seeded at startup.
- The demo database is ephemeral and resets when the demo process stops.
- Seed data lives in `demo/ppg-dev/seed-database.ts` (`seedDatabase`). Add/adjust seed data when needed to reproduce scenarios.
- To render Studio under `React.StrictMode` (as a Next.js dev host does), open the demo with `?strict=1`, for example `http://localhost:4310/?strict=1#view=sql`. Without it, the demo renders without StrictMode. `<html data-studio-demo-strict-mode>` shows which mode is active.
- SQL lint positions: Postgres reports error positions in characters, but editor offsets are UTF-16 units (an emoji is two), so convert with `getSqlIndexFromCharacterPosition` and test with an emoji before the error. A zero-width diagnostic renders as `.cm-lintPoint`, an empty span whose `::after` draws the marker, so Playwright never counts it as visible: wait for it with `state: "attached"`. The editor auto-closes quotes, so typing `select 'abc` gives a valid string: press Backspace on the closing quote to get an unterminated one.
- The main demo is Postgres-only. For SQLite-only behaviour, run `pnpm demo:sqlite` (default port 4330, `STUDIO_DEMO_PORT` to change it): Studio with the SQLite adapter over an in-memory `bun:sqlite` database seeded from `demo/sqlite-dev/seed.sql`, or an existing file via `STUDIO_SQLITE_DEMO_DB`. It builds assets once at startup, so restart it after changes. E2E tests that need it start their own copy (see `e2e/sqlite-declared-types.e2e.ts`) or use `STUDIO_SQLITE_E2E_URL`.
- The demo sometimes fails to start while seeding (`bind message supplies N parameters, but prepared statement "" requires 0`, PRS-1566), more often when several demos start at once, as in a full `pnpm test:e2e`. A file whose demo failed ran none of its tests: rerun it on its own, or start a demo yourself and point the test at it with `STUDIO_E2E_URL`.
- E2E gotchas in the table view: on a fresh page the top-left cell already has focus, and clicking a focused cell opens its editor (focus the grid instead). Wide tables such as `all_data_types` only render the columns near the screen, so don't read the column order from the rendered headers there.
- `ui/studio/views/table/ActiveTableView.filtering.test.tsx` is excluded from `pnpm test` and CI, and 14 of its tests already fail on `main`. When you run it, compare the names of the failing tests with `main`, not just the count.

## Important Guardrails

- Use `pnpm demo:ppg` (do not run `bun --watch demo/ppg-dev/server.ts`).
- The demo server already has file watching and rebuild logic.
- Keep the direct TCP flow intact; do not reintroduce accelerate proxy paths.
- Do not introduce compatibility fallbacks, legacy code paths, or dual APIs unless the user explicitly asks for them.

## Common Validation Commands

- `pnpm typecheck`
- `pnpm lint`
- `pnpm test`
- `pnpm test:data`
- `STUDIO_POSTGRES_TEST_URL=... STUDIO_POSTGRES_TLS_TEST_URL=... STUDIO_POSTGRES_TLS_TEST_ROOTCERT=... pnpm vitest run data/postgresjs/connection-options.postgres.test.ts` when a real PostgreSQL server (one without TLS, one with TLS and a private CA) is available
- `pnpm test:data:mysql` when `STUDIO_MYSQL_TEST_URL` or local Vitess/MySQL is available
- `STUDIO_INCLUDE_HEAVY_LOCAL_TESTS=1 pnpm test` only when intentionally exercising heavyweight local suites excluded from the default aggregate
- `pnpm test:checkpoint`
- `pnpm bench:data` (add `--scale 0.01` for a quick run) to time the queries Studio sends against a throwaway PostgreSQL server, see `Architecture/benchmark.md`. `pnpm bench` runs it and then `pnpm bench:ui`, with the same flags. `pnpm test` never times anything, but once `pnpm bench:install` has run it includes the harness's tests against a throwaway PostgreSQL server, which seed every dataset at scale 0.01 and run each scenario once (about 20 s on an M1 Mac mini). Those need plain HTTP access to `extensions.duckdb.org` the first time (see the next line).
- `pnpm vitest run --project bench` for the benchmark harness (`bench/`, see `Architecture/benchmark.md`). Its tests against a real PostgreSQL server are skipped until `pnpm bench:install` has installed the benchmark's own dependencies into `bench/node_modules`. The first TPC-H seeding downloads DuckDB's `tpch` extension over plain HTTP from `extensions.duckdb.org`; without HTTP access to that host, its error says how to install the extension by hand (a network that drops the traffic, instead of refusing it, keeps DuckDB waiting for minutes first).
- `pnpm test:e2e` for real-browser Playwright tests in `e2e/*.e2e.ts` (starts its own demo; set `STUDIO_E2E_URL` to target a demo that is already running). Playwright does not download browsers on `pnpm install`, so run `pnpm exec playwright install chromium` once first (on Linux, `pnpm exec playwright install --with-deps chromium` also installs the system libraries).
- `pnpm build`
- `pnpm check:exports`
- `pnpm bench:ui` for the browser benchmark: it builds Studio for production and measures it in headless Chromium against a throwaway PostgreSQL server (or the disposable database in `STUDIO_BENCH_DATABASE_URL`). `pnpm bench:ui --scale 0.01 --only <scenario>` gives a quick check. It is not part of `pnpm test`, but once Chromium is installed `pnpm test` runs the probe's checks in `bench/ui/*.chromium.test.ts` (with timing margins wide enough for a busy machine), and `STUDIO_INCLUDE_HEAVY_LOCAL_TESTS=1` adds `bench/ui/run.postgres.test.ts`, which runs every scenario once at scale 0.01; see `Architecture/benchmark.md`.
- `pnpm bench:compare --baseline <before> --current <after>` compares two local `pnpm bench:data` or `pnpm bench:ui` results files from the same machine, to measure a change before and after. The `bench` workflow compares every PR's query benchmark with the committed CI baseline (the browser benchmark is reported without a comparison for now) and only reports; read its job summary when you change a hot path (see `Architecture/benchmark.md`).

## Architecture discipline

Before implementing a change, read the relevant architecture documents from `/architecture` (and `Architecture/` in this repo). Strictly follow the documented architecture unless the user explicitly tells you not to. If anything is unclear or ambiguous, ask the user before proceeding. If implementation starts to deviate from documented architecture, update the architecture docs in the same change. When introducing a new significant subsystem, add a new architecture document for it.

## UI implementation

- When implementing UI, always rely on ShadCN UI.
- Prefer standard ShadCN components and standard ShadCN composition patterns as much as possible before introducing custom UI markup or styling.
- If a non-standard UI component or composite is necessary, clearly state that to the user and explain why a standard ShadCN component was not sufficient.
- Document every approved non-standard UI instance in `Architecture/non-standard-ui.md` in the same change.
- Do not use Tailwind's `space-x-*`, `space-y-*`, or `divide-*` utilities. Studio's scoped stylesheet cancels them (see `Architecture/temporal.md`, UI Conventions). Use `flex flex-col gap-*` and explicit borders.

## Tests and feature documentation

When fixing a bug, always reproduce the bug in a test first. Then fix the bug and verify that the test now passes. When implementing a new feature, always propose acceptance criteria first, and codify this in a test.
Always document new functionality in FEATURES.md. Focus on why it is useful and how it works. This is a long-lived document, not a changelog, so don't focus on what changed, simply document the feature. Each feature should have a header using ## followed by a descriptive name. And then 2-4 lines describing the feature. When an existing feature is modified, make sure the relevant section in FEATURES.md is updated.

## Proving a change works

Every change, however small, ends with evidence that it works. This is a required step, not an optional one: work is not done, and must not be reported as done or pushed for review, until the evidence below exists. A passing test is only evidence if it would have failed without the change. Before reporting work as done, hold yourself to these rules:

- **Confirm the problem independently before you fix it.** Before writing a fix, start a fresh subagent with no context from your work (not a fork). Give it only the problem statement and the repository path, and ask it to reproduce or refute the problem on `origin/main` without editing files. If it can't reproduce it, stop and report back instead of coding. Put what it found in the PR description under "Problem verified independently".
- **See it fail first.** Every bug fix and behaviour change needs a test you ran and watched fail before the change, then pass after it. A test that passes both with and without the change proves nothing; say so and write one that does.
- **Use a real browser for browser behaviour.** happy-dom/jsdom unit tests do not reproduce focus and blur, clipboard paste, modifier-key drags, keystroke timing, scrolling or visibility. Cover those with a Playwright test in `e2e/*.e2e.ts` and run `pnpm test:e2e`. To show it fails without your change, run it against a demo built from `main` with `STUDIO_E2E_URL`.
- **Keep tests independent.** Unmount rendered components in `afterEach`, not at the end of each test body. A failing test skips its own cleanup and leaves its `window` listeners mounted, which can make the next test fail or pass for the wrong reason.
- **Measure what runs on every keystroke, scroll or render.** When a change touches an editor, the grid or another hot path, time it on a large value (for example a 300 KB multi-line cell) in a real browser against a demo built from `main`, and put the before and after numbers in the PR. A passing test does not show the page stayed responsive.
- **Use real input as evidence.** Synthetic `dispatchEvent` calls (fake paste, keydown or mouse events) are fine for narrowing a bug down, but not as the only proof of how real input behaves.
- **Move the pointer like a person.** Playwright's `hover()` jumps straight onto the element. A real pointer crosses the rest of the UI first, and anything that appears on hover (such as the header's pin/sort pill) can cover the target. For hover behaviour, also move the pointer in with `page.mouse.move(..., { steps })` from where a user would come, and assert on that.
- **Test the unhappy paths.** Anything shown on hover must also be reachable with the keyboard, proven by a test that presses Tab. Server code you add, demos included, must answer malformed or hostile input with a 4xx, never a 500 or a hang: test each shape it rejects.
- **Don't lean on broken suites.** If tests that cover the area you changed already fail on `main` (for example parts of the heavy table suite), they give no signal. Say so, then fix them or add coverage that runs. Never count them as verification.
- **Manual checks are checks, not proof.** Driving the demo by hand or with a browser tool is useful, but turn what you verified into an automated test, or report it explicitly as "checked by hand only".
- **Test every place the code runs.** When you change a shared component (for example `DataGrid`, used by the table view and the SQL view), check each view that uses it.
- **Reproduce on the database where the bug lives.** The demo only runs Postgres, and adapters behave differently (SQLite type affinity, Postgres-only fallbacks). For a bug in shared `data/` code, check each dialect, and reproduce non-Postgres cases in a real-database data test (`node:sqlite`, PGlite, or MySQL) rather than counting a Postgres demo run as proof either way. The demo's Postgres (`ppg-dev`) is PGlite: it has no TLS and silently accepts unknown connection-string parameters that a real server rejects, so for connection-string or TLS bugs run `data/postgresjs/connection-options.postgres.test.ts` against a real PostgreSQL server (see the comment at the top of that file for its environment variables).
- **Keep demo data clean.** If verification stages edits, discard them. Never press Save on data you did not intend to change.
- **Review dependency changes.** Adding or upgrading a package can re-resolve unrelated versions in `pnpm-lock.yaml`. Read the lockfile diff and report any unrelated version changes instead of letting them slip into the change.
- **Lint the whole repo.** Run `pnpm lint` on the whole repository, not only the files you touched, and confirm it reports 0 errors before you report done or push. Test files (`*.test.ts(x)`, `e2e/*.e2e.ts`) count as changed files: lint, type-check and review them like source.
- **A PR isn't done until CI is green.** The `ci` workflow (`typecheck`, `lint`, `test`, `build`, `test (mysql)`) runs on every PR. Local runs don't replace it: link the green run, and if a check is red, fix it rather than explaining it away. Don't add lint warnings; the `lint` check caps them, and if you fix some, lower `LINT_MAX_WARNINGS` in `.github/workflows/ci.yml`.
- **Get an adversarial review before you open the PR.** Once the change and its tests are done and committed, start a fresh subagent with no context from your work (not a fork). Give it only the branch diff (`git fetch origin`, then `git diff origin/main...HEAD`), the issue's full text (or the user's request, quoted, if there is no issue), `AGENTS.md` and `PRODUCT.md`. Don't share your reasoning or conclusions, and tell it to report findings without editing files. Ask it to try to break the change: missed cases, tests that would pass without the fix, regressions in other views or databases that share the code, and scope creep. Verify every finding yourself. Fix the real ones this change caused (with a test where one applies), and list real problems it didn't cause as follow-ups (see "Keep each change to its issue"). In an "Adversarial review" section of the PR description, list each finding and what you did about it, or say it found nothing. If your tool can't start a subagent, say so there instead. When details of the change must stay confidential, list findings as the next rule says.
- **Check public text when details must stay confidential.** When you are told that some details of a change must stay out of public view until a release, check every public surface of the pull request before you push to it or edit it: the title, the description, every commit message and every commit's diff on the branch, test names, code comments, the changeset, and any companion docs pull request. Search them for the words that would reveal those details and give the person you work for the results, with a reason for each remaining hit. Keep the search terms and results out of the pull request, its commits and its comments. If an adversarial-review finding would reveal one of those details, list it in the "Adversarial review" section as a summary that doesn't reveal it, and give the person you work for the full finding and the summary it maps to. Then start a separate reviewer with no context, not the adversarial reviewer, which has seen the issue. Give it only those public surfaces, not the issue text or the request, and ask what an outsider can infer from them. Rewording must not change behaviour: show that the test count is the same and that no assertion changed. Get the wording right before the first push: GitHub keeps every earlier version of a pull request description and every pushed commit, and review bots post their own summary of the diff when a pull request leaves draft or when someone asks them to review.
- **Make every claim match real behaviour.** Each sentence a user or reviewer reads about the change (the changeset, FEATURES.md, the PR description, companion docs) needs a test or a reproduction you ran behind it. "Behaves as before" and "unchanged" are claims about every input: before you write one, compare `main` and the branch on inputs that don't use the new feature (for example the same connection strings without the new parameter), and list every difference you find in the changeset. Remove any sentence you can't back.
- **Report the evidence honestly.** When you finish, list what is proven by a test that failed first, what was only checked by hand, what the adversarial review found and how you resolved it, and what is not covered (other views, browsers, operating systems, touch devices and soft keyboards, light and dark mode, screen readers).
- **Put the evidence in the PR.** Paste the fail-before and pass-after test output, and screenshots for UI changes, into the PR description. Human reviewers can't see your session.
- **Keep the PR's evidence current.** The PR description describes the branch as it is now. After every push that changes code, tests or docs, re-run the checks and update every number, test count, screenshot, "Not covered" item and claim in the description before you report the push. Name the commit each result was measured on, and don't carry a number over from an earlier commit. A stale number is a false claim (see "Make every claim match real behaviour").

## Keep each change to its issue

- A PR does what its issue asks and no more. Work you spot along the way that the issue didn't ask for (a redesign, a refactor, an unrelated fix) goes in its own PR, so each one can be reviewed and reverted on its own.
- If an unrequested change turns out to be needed for the issue, keep it and say why in the PR description.

## Git manners and releases

- New features and bugfixes should be developed on a new branch from `origin/main`. Verify that you have the latest main from origin.
- For normal releases, add a Changeset in the feature PR with `pnpm changeset`, merge to `main`, and let the `version packages` workflow open or update the release PR.
- Merge the release PR on `main` to publish through the `publish` workflow.
- For manual releases, ensure the target version is already present in `package.json` on `main`, then run the `publish` workflow from GitHub Actions with that explicit version.
- `CHANGELOG.md` remains the source of truth for GitHub release notes. If a manual release omits the matching changelog section, the package still publishes and the GitHub release notes stay empty.
- Release process details live in `RELEASE.md`.
