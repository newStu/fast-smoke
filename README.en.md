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

**Online / deployed environments**: no project files needed — point `--url` at the environment; reuse login with `--save-state` / `--storage-state` (supports `env:<NAME>`); inject auth headers via `--header` (reports record header names only, values masked as `***`); put URL and credentials in `smoke-env.json` (`env:<NAME>` references, reuse the project's existing dotenv, no plaintext in reports); reachability preflight before running (3 backoff retries, exit `2` with hints on failure, skippable via `--skip-preflight`); `--dry-run` / `mock` / `--trace` / `--repeat` / `--report` all work.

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

Artifacts land in `smoke-out/`: report JSON, `<name>.report.html`, `final.png`, event stream `.live.jsonl`.

**View the report list**: `npx smoke-report` starts the local read-only report list server (loopback `127.0.0.1` only, serving `smoke-out/`; the dashboard-style list has a "content intro" column — `description` → `expected` → first `log` / step-summary fallback — with links into single reports / screenshots / videos). Without a server, generate a static dashboard via `node node_modules/fast-smoke/dist/bin/dashboard.cjs --out smoke-out/dashboard` and open `dashboard.html`, or open a single `smoke-out/<name>.report.html`; in an MCP client, `pageBaseUrl` returned by any tool is the same report server.

**No source, only a deployed test environment?** Drop a flow in any empty directory and use the remote line:

```bash
node node_modules/fast-smoke/dist/bin/run.cjs --url https://test-env.example.com scripts/flows/login.json --report
```

## Report pages

Reports are self-contained HTML (dual theme, no external assets); `npx smoke-report` / MCP `pageBaseUrl` / static `dashboard.html` render the same pages:

- **Report list**: grouped by project and by feature (flows registered in `scripts/flows/<feature>.feature.json` appear under a feature header — name, count and link to the feature report), with a content-intro column (`description` → `expected` → first `log` / step-summary fallback); click a run row for that run's step details.
- **Feature detail** (`<feature>.feature.html`): the acceptance table shows problems / fix status / pending columns right up top (auto-extracted + manifest notes); a name/description search box and a column-visibility menu sit above the table; clicking a point row switches the steps / checks panel below it, and "View details" opens the single report whose back button returns to the feature detail.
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

Common ops: `goto` · `click` · `move` · `input` · `type` · `key` · `selectOption` · `upload` · `assert` · `wait` · `waitGone` · `scroll` · `evaluate` · `request` · `mock` · `apiCapture` · `apiAssert` · `screenshot` · `setViewport` · `sleep` · `log`; `${var}` interpolation comes from an earlier `evaluate.save`, step-library params, or `--param` (`url / path / target / value / label / js / name / message / frame / urlPattern / bodyFile / method`, plus `upload.files` / `order.urls` array items).

**Step library (`scripts/steps/*.steps.json`)**: developers publish reusable nodes with parameter defaults / `requires`; flows just write `{ "use": "step-name" }`. Parameter precedence: use-entry field > `--param` > `SMOKE_PARAM_<NAME>` env > environment profile `params` > step default; every field accepts `${param}` and whole-value placeholders switch typed fields (`status: "${statusCode}"`); a node can declare `checks` (read-only check ops appended to `expectedChecks`); `--list-steps` lists nodes, `--require-steps` is the test guard, `--steps <file>` selects libraries explicitly.

**Network assertions (standalone section)**: request order `order` / forbidden request `forbid` / parameter dependency `paramDep` (in `expectedChecks`), API contract `apiCapture` + `apiAssert` (Ajv two-mode JSON + header / text assertions), `request` count assertions `count / atLeast / atMost / not`, `mock` delay `delayMs` and per-hit branching `sequence / failTimes`. Reports carry `requestSequence` and a standalone "Network assertions" section (mock summary, expandable timeline, violation highlights); full traffic is written to `smoke-out/<name>/traffic/run-<n>/`.

Selector priority: `text=Button label` → `data-testid` → stable CSS class.

**Scenario types and report experience (V3 R5/R6/R10/R14)**: declare the flow's scenario with top-level `scenarioType` (multi-select; inferred from ops when omitted) — request-order / api-assert / content / interaction / navigation / error-empty / condition / visual / parameterized — and the report renders per-type chips and highlights; `expectedChecks` entries accept `label` / `message` readable conclusions (raw values folded); `--report-name` / `--out-dir` / `--env-label` give reports an environment identity (same flow, multiple environments, independent reports); HTML report thumbnails browse within a cell via `‹/›` + arrow keys (hidden for single image, disabled at both ends, zoom reset on switch).

**Report pages (2026-12-22)**: top-level flow `description` is the content intro (carried as report `description`; shown in the list's content-intro column and the detail page; fallback `expected` → first `log` → step summary). The detail page has a fixed "check feature intro" section explaining `expected` / `expectedChecks`; when goals exist the expected-result table has a "pass?" column (check / description / pass? / details). Multiple reports for the same flow (multi-env `--report-name` / repeated runs) share one page: one scenario-table row per report (with a "pass?" column), clicking a row switches the steps / checks panels below (current report selected by default). In the network-assertions section, `order` checks use a dedicated "request order requirements" table (requirement chain / pass? / actual sequence or violations), while other checks use a table with a "pass?" column. **Feature grouping**: flows listed in `scripts/flows/<name>.feature.json` are grouped by feature in the list (group header "功能：<name> · N" + "feature report↗"); opening the feature detail lists its points in the acceptance table, and clicking a row switches the steps / checks panel below it.

**Inside an iframe**: locating ops and `request` assertions accept an optional `frame` field (`main` / frame name / frame URL match / iframe selector); a flow-level `frame` sets the default; omit it to keep main-frame behavior. Failure diagnostics carry `frames[]` (per-frame URL / visibility / element summary / target hit), expandable in the HTML report failure details.

**Params / headers / preflight (V3 R7/R8/R9/R11)**: `--param k=v` now also feeds inline-flow `${var}` interpolation (`urlPattern` / `bodyFile` / `method` and more are interpolable; `screenshot.name` accepts placeholders validated as safe filenames after expansion; errors distinguish "missing param" from "illegal value"); `--header "Authorization: Bearer xxx"` (repeatable) injects request headers — reports record names only, values masked to `***` — and `--storage-state env:<NAME>` reads the login state from an environment variable; the remote-line preflight retries with limited backoff (3 attempts) and classifies failures with fix hints, skippable via `--skip-preflight`; step libraries support whole-value placeholders to switch typed fields (`status: "${statusCode}"`) and in-node `checks` declarations.

**Environment config (V3 R15)**: drop `smoke-env.json` at the project root (auto-discovered; `smoke-env.local.json` overrides locally) with `envFiles` / `baseUrl` / `headers` / `storageState` / `params`, referencing variables via `env:<NAME>`; `envFiles` or `--env-file .env.test` reuse the project's existing env files directly. Process environment > `--env-file` > profile `envFiles` > profile literals; explicit CLI flags > profile > flow; reports never contain plaintext values.

**Screenshot stabilization & dashboard descriptions**: `screenshot` / `final.png` / `fail-step<N>.png` wait for fonts and finite CSS animations / transitions (1.5s cap; infinite animations ignored) plus two render frames before capture, reset `scrollLeft/scrollTop` on `overflow: hidden/clip` containers nudged by programmatic scrolling (Playwright click's `scrollIntoViewIfNeeded` side effect), then capture with `animations: 'disabled'` + `caret: 'hide'` (animations longer than 1.5s still need an explicit `wait` in the flow); dashboard / local report page run rows show the report's `expected` description under the flow name (omitted for legacy reports without it).

## Common Commands

| Command | What it does |
| --- | --- |
| `npm run smoke -- scripts/flows/<name>.json` | Normal run (batch) |
| `... --dry-run` | Find targets without dispatching — fast selector check while writing flows |
| `... --report` | Self-contained HTML report `smoke-out/<name>.report.html` |
| `... --report-name <name> --env-label <label> --out-dir <dir>` | Report name, environment label and output directory (independent reports per environment) |
| `... --repeat 3` | Run 3 times and compare verdicts (flakiness check) |
| `... --trace` | Write `trace.zip` (replay with `npx playwright show-trace`) |
| `... --live` | Interactive mode: pause on stall, `state` / inject `op` / `resume` |
| `... --video --step-interval 800` | Record `video.webm` |
| `... --url <baseUrl>` | Remote line: zero project files against a test environment (`--skip-preflight` skips the probe) |
| `... --param k=v` / `--header "Name: value"` | Runtime params / injected context request headers (reports keep names only, values `***`) |
| `... --env <profile>` / `--env-file <file>` / `--no-env` | Environment profile / reuse existing project dotenv / disable auto-discovery |
| `... --steps <file>` / `--require-steps` / `--list-steps` | Explicit step libraries / test guard / list available nodes |
| `... --storage-state <file|env:NAME>` / `--save-state <file>` | Inject / save login state |
| `... --keep` | Keep browser / Electron process after the run for debugging |
| `npx smoke-init` / `npx smoke-skill` | Scaffold + install skill by project footprint / manage the skill (`--target` / `--skills-dir` / `--print` / `--force`) |
| `node node_modules/fast-smoke/dist/bin/feature.cjs <feature>.feature.json` | Aggregate multiple flows into a feature report |
| `node node_modules/fast-smoke/dist/bin/dashboard.cjs` | Aggregate all project smoke-outs into a dashboard |

## Reading failures

- **Exit code `2` (environment)** — follow each `hint` in `envChecks[]`; do not edit the flow.
- **Exit code `1` (feature failure)** — inspect `step-fail` and `fail-step<N>.png`; a wrong selector means fix the flow, wrong page behaviour is a feature bug.
- **Stuck** — `--live` pauses automatically on stall with a screenshot; probe with ad-hoc ops, then `resume`.

## For AI

- Bundled `smoke-flow` skill: install-time detection of the project's client footprint — `.claude/` → `.claude/skills/smoke-flow/SKILL.md` (full skill); `AGENTS.md` / `.cursor/` / `.github/copilot-instructions.md` / `GEMINI.md` → a pointer block aimed at the packaged `skills/smoke-flow/SKILL.md` (idempotent, keeps existing content); defaults to Claude Code when nothing is detected. Run `npx smoke-skill` manually (`--target` / `--skills-dir` / `--print` / `--force`); it prints the exact paths it wrote
- Built-in MCP stdio server: `claude mcp add smoke -- node node_modules/fast-smoke/dist/bin/mcp.cjs --cwd <project-root>` (other clients register the same node command in their `mcpServers` config); 7 tools: `smoke_list_flows` / `smoke_dry_run` / `smoke_read_report` / `smoke_read_events` / `smoke_run_flow` / `smoke_wait_flow` (wait & report: waits for done and returns delta events + report summary) / `smoke_feature_report`; `smoke_run_flow` / `smoke_dry_run` accept `params / headers / url / envLabel / envProfile / envFiles / skipPreflight / storageState` (`smoke_run_flow` also `reportName`)
- Step library `scripts/steps/*.steps.json`: developers publish reusable nodes; flows just write `{ "use": "step-name" }`
- **Concurrency**: different flows can run at the same time (separate CLI processes, or consecutive MCP `smoke_run_flow` calls each returning a handle, then `smoke_wait_flow` each — each writes its own `smoke-out/<flow>/`); the same flow cannot run concurrently (MCP rejects it; parallel CLI runs of one flow overwrite the same artifacts — isolate with `--report-name` / `--out-dir`); no step-level parallelism or `--jobs` sharding
- **Local report page home**: MCP tools return `pageBaseUrl` (e.g. `http://127.0.0.1:<port>/`) — a lazily started read-only report server owned by the MCP process; open it in a browser to see the dashboard-style list of every smoke report under `smoke-out/` (single reports via the `reportHtml` address). Loopback only, no write endpoints. Tools carry MCP `annotations`: `smoke_list_flows` / `smoke_read_report` / `smoke_read_events` / `smoke_wait_flow` are `readOnlyHint: true`; `smoke_run_flow` / `smoke_dry_run` launch browsers and write artifacts (`openWorldHint: true`)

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
