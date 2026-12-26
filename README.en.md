<div align="center">

# fast-smoke

**Write a JSON flow, run one command, get a trustworthy UI smoke verdict.**

A flow-JSON-driven UI smoke runner: declarative steps, tri-state exit codes, self-contained HTML reports.
AI writes flows and reads the result — the execution loop never runs inside the model.

[简体中文](https://github.com/newStu/fast-smoke/blob/main/README.md) · English

[![CI](https://github.com/newStu/fast-smoke/actions/workflows/ci.yml/badge.svg)](https://github.com/newStu/fast-smoke/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/fast-smoke.svg)](https://www.npmjs.com/package/fast-smoke)
[![license](https://img.shields.io/npm/l/fast-smoke.svg)](LICENSE)
[![node](https://img.shields.io/node/v/fast-smoke.svg)](package.json)

</div>

## How much QA time does it save

Estimated from real daily use in a multi-project repository (3 frontend projects, 71 flows); the basis is stated per row — these are not lab benchmarks:

| Testing scenario | Manual only | With fast-smoke | Plus AI | Savings (fast-smoke + AI) |
| --- | --- | --- | --- | --- |
| Single-feature acceptance (first time) | 30–70 min of clicking + screenshot bookkeeping | 20–50 min writing the flow, one-time investment | AI drafts the flow and self-checks selectors with `--dry-run`; human sets expectations and judges | **More than half** |
| Single-feature acceptance (from the second on) | 30–70 min, from scratch every time | 2–10 min batch run + reading the report | Update expectations and re-run; AI pre-judges the report | **85–95%** |
| Regression (dozens of feature surfaces) | 1–2 days — so expensive it usually doesn't happen | `--repeat 3` unattended for tens of minutes | AI reads the report and concludes; human signs off | **90%+ — and it flips regression from "never done" to "run after every change"** |
| Flaky / environment triage | Reproduce by hand, over and over | `envChecks` up front + failure diagnostics in one package | AI reads the diagnostics / `--trace` and proposes the fix | Two thirds or more |
| Test reports / screenshot evidence | 5–15 min of manual assembly | Report generated automatically | AI pre-judges `final.png` and the report; human confirms | Near zero |

Weighted by a typical QA workload mix (regression ~40% / acceptance ~30% / reporting ~15% / exploration & communication ~15%): **50–65% of execution hours saved**, shifting into test design and exploratory testing — one person does the execution work of two.

AI only touches the writing and the reading (bundled `smoke-flow` skill or MCP): drafting flows, judging reports. The execution loop never enters the model — re-runs cost 0 tokens.

It cannot replace testing judgment: what to test, where the edges are, what blocks a release. What it replaces is clicking the same page for the thirtieth time.

## Why fast-smoke

- **If you can write JSON, you can write a test** — declarative ops like `goto / click / input / assert / mock / request`; no test framework, no code.
- **Environment failure ≠ feature failure** — tri-state exit codes: `0` pass / `1` feature failure / `2` environment not ready (`envChecks` tells you what to fix).
- **AI stays out of the execution loop** — the model only writes/edits flows and inspects the final screenshot; waiting, retries and DOM summaries happen on the machine. Re-runs cost 0 tokens.
- **Failure context is captured automatically** — failing-step screenshot + visible DOM summary + request tail + console errors; `--live` pauses in place and lets you probe with ad-hoc ops; `--trace` records a replayable trace.
- **Works on real environments** — static sites, Electron, dev servers via adapters; no source? Point `--url` at a test environment, reuse login with `--storage-state`.
- **One dependency** — only `playwright-core` plus the JSON Schema validator `ajv` (network contract matching, bundled), driving your local Edge / Chrome with no browser download.

> "fast" is measured against AI-operates-browser / AI-writes-scripts loops: the execution loop is out of the model, re-runs cost 0 tokens, pure UI actions ≈1.4s — **not** that it is faster than the Playwright engine itself.

**Versus AI operating the browser by hand (one model turn per step)**:

| | AI operates the browser | fast-smoke |
| --- | --- | --- |
| Cost per step | 1 model turn + page snapshot in context (10–50 KB per step) | Runs on the machine, never enters the model |
| 10-step flow | 10+ model round-trips | 1–2 turns to write the flow (0.3 KB ≈ 80 tokens), one command to run |
| Execution time | Waits on the model every step, tens of seconds and up | Pure UI actions ≈ 1.4s |
| Re-runs / regression | Burns model tokens again every run and re-operates the UI | 0 tokens, one command |
| Failure triage / stability | Model re-clicks in place, dumps large output back into context | Auto-saves failing-step screenshot + DOM summary + console errors; `--live` probes with ad-hoc ops, `--trace` replays; `--repeat 3` machine-judged flaky check |

**Online / deployed environments**: no project files needed — point `--url` at the environment (**no query / fragment in `--url`**: if present it is stripped, keeping only origin+path as the join base, with a single “stripped” notice on stderr — this avoids corrupting joins against flow `path` values that carry their own query); reuse login with `--save-state` / `--storage-state` (supports `env:<NAME>`); inject auth headers via `--header` (reports record header names only, values masked as `***`); put URL and credentials in `smoke-env.json` (`env:<NAME>` references, reuse the project's existing dotenv, no plaintext in reports); reachability preflight before running (3 backoff retries, exit `2` with hints on failure, skippable via `--skip-preflight`); `--dry-run` / `mock` / `--trace` / `--repeat` / `--report` all work.

**Collaboration (dev · QA · AI)**:

| Role | How to use |
| --- | --- |
| Dev | Write `scripts/flows/*.json` + `scripts/steps/*.steps.json`; run `--report --repeat 3` and attach the report to the PR |
| QA | Compose flows from the step library or `use` nodes; write `expected` / `expectedChecks`; always add `--require-steps`; accept via the report |
| AI | Read the bundled `smoke-flow` skill or use MCP: `--dry-run` for second-level selector checks, `--live` for stall triage, `--report` for handoff |

## Quick Start

Requirements: Node ≥ 18 (22 LTS recommended) + Edge installed (on macOS set `SMOKE_RUNNER_CHANNEL=chrome` to use Chrome).

```bash
# 1. Install (postinstall installs the smoke-flow skill by detected client footprint: full skill under .claude/, pointer blocks elsewhere)
npm i -D fast-smoke

# 2. Scaffold the adapter / sample flow (auto-detects a static site; falls back to a demo page)
npx smoke-init

# 3. Run your first flow — expect PASS exit=0
npm run smoke -- scripts/flows/smoke-app.json --report

# 4. Open the smoke report list (local read-only server: prints http://127.0.0.1:<port>/ then open in a browser; Ctrl+C to stop)
npx smoke-report
```

Artifacts are organized **one requirement per folder** (V2): the flow's source location declares its ownership — flows under `scripts/flows/<requirement-slug>/<flow>.json` write to `smoke-out/<requirement-slug>/<flow>/`, while flows at the `scripts/flows/` root are temporary and write to `smoke-out/tmp/<flow>/`. Each flow folder keeps report JSON `<name>.json`, `<name>.report.html`, `<name>.live.jsonl`, `final.png` and screenshots / trace / video; flows using `apiCapture` / `apiAssert` also keep API contract docs `<name>.api.json` + `<name>.api.html` in the same flow folder (the output root is no longer scattered; `--report-name` only changes the base name inside the folder; legacy flat and V1 one-page-per-folder artifacts stay readable).

**Automatic feature report aggregation (V5)**: when a flow run with `--report` belongs to a feature manifest (a `<slug>.feature.json` in the same requirement subfolder whose `points` reference the flow), the run automatically regenerates `smoke-out/<slug>/<slug>.feature.html` when it finishes — run flows one by one and the feature report stays current; after the last flow it is ready for delivery. Points that have not been run yet are skipped leniently and shown as "not yet run" in the report (not counted in the point total); aggregation failures only warn on stderr and never change the run exit code; pass `--no-feature-report` to opt out. The manual aggregator `bin/feature.cjs` (and MCP `smoke_feature_report`) keeps strict all-points-present semantics: any missing report exits 1, for pre-delivery verification.

**View the report list**: `npx smoke-report` starts the local read-only report list server (loopback `127.0.0.1` only, serving `smoke-out/`; the dashboard-style list has a "content intro" column — `description` → `expected` → first `log` / step-summary fallback — with links into single reports / screenshots / videos). Without a server, generate a static dashboard via `node node_modules/fast-smoke/dist/bin/dashboard.cjs --out smoke-out/dashboard` and open `dashboard.html`, or open a single `smoke-out/<flow>/<name>.report.html`; in an MCP client, `pageBaseUrl` returned by any tool is the same report server.

**No source, only a deployed test environment?** Drop a flow in any empty directory and use the remote line:

```bash
node node_modules/fast-smoke/dist/bin/run.cjs --url https://test-env.example.com scripts/flows/login.json --report
```

## Report pages

Reports are self-contained HTML (dual theme, no external assets); `npx smoke-report` / MCP `pageBaseUrl` / static `dashboard.html` render the same pages:

- **Report list**: grouped by project and by feature (flows registered in `*.feature.json` manifests — at the flows root or inside requirement subfolders — appear under a feature header — name, count and link to the feature report), with a content-intro column (`description` → `expected` → first `log` / step-summary fallback); click a run row for that run's step details.
- **Feature detail** (V2 requirement manifest `smoke-out/<slug>/<slug>.feature.html`; V1-compatible manifests keep `smoke-out/<feature>/<feature>.feature.html`; details live in each flow's artifact folder): the acceptance table shows expected result / problems / fix status / pending columns right up top (expected result = the flow's `expected` goal text + a `✓ checks N/N` summary, "—" when the flow declares none; issues auto-extracted + manifest notes); a name/description/expected-result search box and a column-visibility menu sit above the table; clicking a point row switches the steps / checks panel below it, and "View details" opens the single report whose back button returns to the feature detail.
- **Single-run report detail**: a fixed "check feature intro" section plus a check table with a "pass?" column (`expected` / `expectedChecks`); multiple reports of the same flow (multi-env / repeated runs) share one page with row switching; network `order` checks use a dedicated "request order requirements" table; the step details section can be collapsed / expanded (expanded by default).

| ![Report list: feature grouping and content intro](docs/images/report-list.png) | ![Feature report: problems / fix status / pending columns with search and column filter](docs/images/feature-report.png) | ![Single-run report detail: check intro, pass column, collapsible step details](docs/images/report-detail.png) |
| --- | --- | --- |
| Report list | Feature report | Run detail |

## Writing a flow

```json
{
  "kind": "smoke-flow",
  "version": 1,
  "name": "login",
  "description": "Verify valid credentials land on the home page (content intro in list / detail)",
  "expected": "Valid credentials land on the home page",
  "expectedChecks": [{ "op": "assert", "target": "h1", "contains": "Home" }],
  "steps": [
    { "op": "goto", "path": "/login" },
    { "op": "input", "target": "input[name=user]", "value": "alice" },
    { "op": "input", "target": "input[name=pass]", "value": "secret" },
    { "op": "click", "target": "text=Sign in" },
    { "op": "wait", "target": "h1" },
    { "op": "screenshot", "name": "home" }
  ]
}
```

Common ops: `goto` · `click` · `move` · `input` · `type` · `key` · `selectOption` · `upload` · `assert` · `wait` · `waitGone` · `scroll` · `evaluate` · `request` · `mock` · `mockRelease` · `apiCapture` · `apiAssert` · `clockInstall` · `clockFastForward` · `clockRunFor` · `clockPauseAt` · `clockResume` · `addInitScript` · `screenshot` · `setViewport` · `sleep` · `log`. `${var}` interpolation comes from an earlier `evaluate.save`, step-library params, or `--param`. Input ops (`input` / `type`) also support contenteditable rich text: `typeDelay` types char-by-char, `clear:false` appends at the end, and the default clear is a keyboard select-all + delete.

Selector priority: `text=Button label` → `data-testid` → stable CSS class. The flow-level `description` feeds the report's content-intro column; fallback order is `expected` → first `log` → step summary.

Advanced capabilities (details in the [guide](https://github.com/newStu/fast-smoke/blob/main/docs/guide.en.md) and [contracts](https://github.com/newStu/fast-smoke/blob/main/docs/contracts.en.md)):

| Capability | How to use |
| --- | --- |
| Step library | Developers publish reusable nodes in `scripts/steps/*.steps.json`; flows just write `{ "use": "step-name" }`. `--list-steps` lists nodes, `--require-steps` is the test guard |
| Network assertions | In `expectedChecks`: request order `order` / forbidden request `forbid` / parameter dependency `paramDep`; concurrent out-of-order completion via `responseOrder` (overlapping in-flight, alongside `order`'s dependency order); API contracts via `apiCapture` + `apiAssert` (Ajv JSON + header / query / text); `request` count assertions; `mock` delay and per-hit branching, `method` / `occurrence` / `headers` / `query` precise matching, `continue` pass-through to the real backend, `hold` / `mockRelease` suspend and release; fake clock `clock*` ops + flow-level `clock.install` (deterministic polling) |
| Params / headers | `--param k=v` feeds `${var}` interpolation; `--header "Name: value"` injects request headers (reports keep names only, values `***`) |
| Environment config | Drop `smoke-env.json` at the project root with `baseUrl` / `headers` / `storageState` / `params`; reference variables via `env:<NAME>`; `envFiles` reuse the project's existing dotenv; switch with `--env <profile>` / `--env-file` |
| Multi-env reports | `--report-name` / `--env-label` / `--out-dir` give reports an environment identity — same flow, independent reports per environment |
| Inside an iframe | Locating ops and `request` assertions accept a `frame` field (a flow-level `frame` sets the default); failure diagnostics carry per-frame summaries |
| Scenario types | Declare `scenarioType` at flow level (inferred from ops when omitted); `expectedChecks` entries accept `label` / `message` readable conclusions |
| Load performance | Flow-level `perf`: `true` collects only (TTFB / FCP / DCL / LCP / load / resource count / transfer size + slowest topN); write `budget` (e.g. `{ "loadMs": 3000 }`) to turn load metrics into assertions — violations fail that goto step (exit 1); the report shows a "load performance" section per navigation, median under `--repeat` |
| Transition timing | `transition` op explicitly brackets one soft navigation / interaction transition (SPA route switches have no navigation entry, `perf` cannot cover them): at least one of `settle.quietMs` (quiet window) / `settle.selector` (settle anchor); `budget.settleMs` exceeded fails that step (exit 1); the report shows a "transition timing" section per transition, median under `--repeat` |
| Pre-navigation injection | Flow-level `initScripts: ["<inline js or file path>"]` or the `addInitScript` op: runs in the page's main world before every navigation (survives `goto` reloads) — replacing `setTimeout` / `Date` / `fetch` or installing test stubs takes effect before the app's first script runs |
| Screenshot stabilization | Captures wait for fonts / finite animations (≤1.5s) and reset programmatic scrolling; longer animations need an explicit `wait` in the flow |

## Common Commands

| Command | What it does |
| --- | --- |
| `npm run smoke -- scripts/flows/<name>.json` | Normal run (batch) |
| `... --dry-run` | Find targets without dispatching — fast selector check while writing flows |
| `... --report` | Self-contained HTML report (inside the flow's artifact folder) + sibling data table `.report.table.html`, cross-linked (V2) |
| `... --report-style data-table` | Smoke results data-table style: one clean table + column manager (hide / reorder / rename in-page) + copy dialog ("copy" button → pick / drag-reorder columns → straight to the clipboard for this copy only); select-all and paste straight into online docs |
| `... --report-name <name> --env-label <label> --out-dir <dir>` | Report name, environment label and output directory (independent reports per environment) |
| `... --repeat 3` | Run 3 times and compare verdicts (flakiness check) |
| `... --trace` | Write `trace.zip` (replay with `npx playwright show-trace`) |
| `... --live` | Interactive mode: pause on stall, `state` / inject `op` / `resume` |
| `... --video --step-interval 800` | Record `video.webm` (browser & Electron adapters; degrades to no recording on failure) |
| `... --url <baseUrl>` | Remote line: zero project files against a test environment (`--skip-preflight` skips the probe) |
| `... --param k=v` / `--header "Name: value"` | Runtime params / injected context request headers (reports keep names only, values `***`) |
| `... --env <profile>` / `--env-file <file>` / `--no-env` | Environment profile / reuse existing project dotenv / disable auto-discovery |
| `... --steps <file>` / `--require-steps` / `--list-steps` | Explicit step libraries / test guard / list available nodes |
| `... --probe <flow.json>` | Scenario probe: borrow the flow's baseUrl to scan a page (connection info only, steps not executed; artifacts under `smoke-out/probe/`) |
| `... --storage-state <file|env:NAME>` / `--save-state <file>` | Inject / save login state |
| `... --keep` | Keep browser / Electron process after the run for debugging |
| `npx smoke-probe --url <url>` | Scenario probe: discover what is testable on a page (14 patterns + selector suggestions + recipe node library, for AI cold-start flow writing) |
| `npx smoke-init` / `npx smoke-skill` | Scaffold + install skills by project footprint (two skills: smoke-flow + smoke-case) / manage skills (`--target` / `--skills-dir` / `--print` / `--force`) |
| `node node_modules/fast-smoke/dist/bin/feature.cjs <feature>.feature.json` | Aggregate multiple flows into a feature report (manual full aggregation / delivery check; running a manifest flow with `--report` aggregates automatically) |
| `node node_modules/fast-smoke/dist/bin/dashboard.cjs` | Aggregate all project smoke-outs into a dashboard |

## Reading failures

- **Exit code `2` (environment)** — follow each `hint` in `envChecks[]`; do not edit the flow.
- **Exit code `1` (feature failure)** — inspect `step-fail` and `fail-step<N>.png`; a wrong selector means fix the flow, wrong page behaviour is a feature bug.
- **Stuck** — `--live` pauses automatically on stall with a screenshot; probe with ad-hoc ops, then `resume`.

## For AI

**1. Install the skill (automatic on `npm i -D fast-smoke`)**: the postinstall detects the project's client footprint — `.claude/` gets the full skills at `.claude/skills/` (**two**: `smoke-flow` for execution & contract, `smoke-case` for case design — scenario probe → recipe node composition cold-start); `AGENTS.md` / `.agents/` additionally get the full copies under `.agents/skills/` plus a pointer block; `.cursor/` / Copilot / `GEMINI.md` get a pointer block aimed at the packaged skill; nothing detected → defaults to Claude Code. Manage manually with `npx smoke-skill` (`--target` / `--skills-dir` / `--print` / `--force`).

**1.5 Scenario probe (AI cold-start for flow writing)**: `npx smoke-probe --url <page>` read-only scans (no clicks, no navigation) and outputs a testable-scenario list — 14 patterns (inputs / rich text / select / tabs / dialogs / upload / form validation / tables / lazy lists / search debounce / date / checkbox groups / pagination / polling), each with confidence and selector suggestions (text= → testid → id → attribute-disambiguated CSS with in-page uniqueness verification), plus 24 built-in recipes materialized into step-library nodes (`smoke-out/probe/<host>-<slug>.steps.json`, real selectors baked in, first dataset row as default). The AI reads only the `nodes` index in probe.json, composes `use` sequences in the flow, and references the library via `--steps`; probe conclusions are **suggestions** — medium / low confidence must be verified with `--dry-run` first.

**2. Connect MCP (optional, recommended)**:

```bash
claude mcp add smoke -- node node_modules/fast-smoke/dist/bin/mcp.cjs --cwd <project-root>
```

Other clients register the same node command in their `mcpServers` config. Seven tools:

| Tool | What it does |
| --- | --- |
| `smoke_list_flows` | List the project's flows (read-only) |
| `smoke_dry_run` | Find targets without dispatching — fast selector check (launches a browser) |
| `smoke_run_flow` | Run a flow, returns a handle (launches a browser, writes artifacts) |
| `smoke_wait_flow` | Wait for completion; returns delta events + report summary |
| `smoke_read_report` / `smoke_read_events` | Read the report / event stream (read-only) |
| `smoke_feature_report` | Aggregate multiple flows into a feature report |
| `smoke_probe` | Scenario probe (url / flow, exactly one): read-only control scan → pattern list + materialized node index; the cold-start entry point |

**3. Concurrency**: different flows can run at the same time (each MCP `smoke_run_flow` returns its own handle, then `smoke_wait_flow` each — artifacts go to separate flow folders); the same flow cannot run concurrently — MCP rejects it, and parallel CLI runs overwrite the same artifacts (isolate with `--report-name` / `--out-dir`).

**4. Reading reports**: MCP tools return `pageBaseUrl` — open it in a browser for a dashboard-style list of every report under `smoke-out/`. Loopback only, no write endpoints.

## Docs

| Document | Contents |
| --- | --- |
| [Guide](https://github.com/newStu/fast-smoke/blob/main/docs/guide.en.md) · [中文](https://github.com/newStu/fast-smoke/blob/main/docs/guide.md) | Install & setup, ops reference, step library, remote line, aggregate reports, MCP tools, pitfalls |
| [Contracts](https://github.com/newStu/fast-smoke/blob/main/docs/contracts.en.md) · [中文](https://github.com/newStu/fast-smoke/blob/main/docs/contracts.md) | Flow v1, run modes (batch / dry-run / live / stall), live control channel, outputs & events, security |
| [Adapters](https://github.com/newStu/fast-smoke/blob/main/docs/adapters.en.md) · [中文](https://github.com/newStu/fast-smoke/blob/main/docs/adapters.md) | `defineAdapter` contract, static / Electron / dev-server setup, testbed |
| [Development](https://github.com/newStu/fast-smoke/blob/main/docs/development.en.md) · [中文](https://github.com/newStu/fast-smoke/blob/main/docs/development.md) | Source layout, build pipeline (TS → dist), tests, release |

## Scope

Smoke checks, critical-path regression, UI change acceptance — **not** a replacement for unit tests or full E2E suites.

## License

[MIT](LICENSE)
