# Guide

[简体中文](guide.md) · English

Full usage reference. For a quick start see [README](../README.en.md).

## Why it is worth adopting (the QA-hours ledger)

Estimated from real daily use in a multi-project repository (3 frontend projects, 71 flows); the basis is stated per row — these are not lab benchmarks:

| Testing scenario | Manual only | With fast-smoke | Plus AI | Savings (fast-smoke + AI) |
| --- | --- | --- | --- | --- |
| Single-feature acceptance (first time) | 30–70 min of clicking + screenshot bookkeeping | 20–50 min writing the flow, one-time investment | AI drafts the flow and self-checks selectors with `--dry-run`; human sets expectations and judges | **More than half** |
| Single-feature acceptance (from the second on) | 30–70 min, from scratch every time | 2–10 min batch run + reading the report | Update expectations and re-run; AI pre-judges the report | **85–95%** |
| Regression (dozens of feature surfaces) | 1–2 days — so expensive it usually doesn't happen | `--repeat 3` unattended for tens of minutes | AI reads the report and concludes; human signs off | **90%+ — and it flips regression from "never done" to "run after every change"** |
| Flaky / environment triage | Reproduce by hand, over and over | `envChecks` up front + failure diagnostics in one package | AI reads the diagnostics / `--trace` and proposes the fix | Two thirds or more |
| Test reports / screenshot evidence | 5–15 min of manual assembly | Report generated automatically | AI pre-judges `final.png` and the report; human confirms | Near zero |

Weighted by a typical QA workload mix (regression ~40% / acceptance ~30% / reporting ~15% / exploration & communication ~15%): **50–65% of execution hours saved**, shifting into test design and exploratory testing — one person does the execution work of two.

AI only touches the writing and the reading (bundled `smoke-flow` skill or MCP): drafting flows, judging reports — the execution loop never enters the model, so re-runs cost 0 tokens. It cannot replace testing judgment: what to test, where the edges are, what blocks a release. What it replaces is clicking the same page for the thirtieth time.

## Install & setup

**Requirements**: Node ≥ 18 (22 LTS recommended) + Edge installed (ships with Windows; on macOS install Edge or set `SMOKE_RUNNER_CHANNEL=chrome`).

```bash
npm i -D fast-smoke     # postinstall installs the smoke-flow skill by client footprint (see "Skill target auto-detection" below)
npx smoke-init           # scaffolds adapter + starter flow + npm script + .gitignore + skill
npm run smoke -- scripts/flows/smoke-app.json --report
```

`smoke-init` options: `--root <dir>` (static dir), `--entry <file>` (entry file), `--force-skill` (overwrite skill). It auto-detects `index.html` under `dist / build / out / public / www / project root`; if none is found it scaffolds a demo page (`scripts/smoke-demo/` + `scripts/flows/demo.json`) so the toolchain works first. Idempotent — existing files are skipped.

- Disable the skill install with `SMOKE_RUNNER_NO_SKILL=1`; reinstall/update with `npx smoke-skill --force`.
- **Skill target auto-detection** (`smoke-skill` and postinstall share the logic): writes to locations matching the project's existing client footprint — `.claude/` → `.claude/skills/smoke-flow/SKILL.md` (full skill, auto-loaded by Claude Code); `AGENTS.md` → a `<!-- fast-smoke:smoke-flow:start -->` pointer block inside the file (Codex CLI / OpenCode / generic); `.cursor/` → `.cursor/rules/smoke-flow.mdc` (Cursor rule); `.github/copilot-instructions.md` → pointer block in that file (Copilot); `GEMINI.md` → pointer block in that file (Gemini CLI); nothing detected → defaults to `.claude/`. Pointers aim at the packaged `node_modules/fast-smoke/skills/smoke-flow/SKILL.md` (no full-text duplication); marker blocks update idempotently and keep existing content; the exact paths written are printed on stdout.
- Manual control: `npx smoke-skill --target claude|cursor|agents|copilot|gemini|all`, `--skills-dir <dir>` (copy the full skill to `<dir>/smoke-flow/SKILL.md`), `--print` (print the packaged SKILL.md path for any agent), `--force` to overwrite.
- Non-static apps (Electron / dev server / login state): rewrite `launch` in `scripts/smoke-adapter.cjs` per the [adapter contract](adapters.en.md).

## CLI reference

```bash
# Project line (adapter)
node node_modules/fast-smoke/dist/bin/run.cjs --adapter scripts/smoke-adapter.cjs scripts/flows/<name>.json
# Remote line: no project files, straight to a test environment (--url wins over flow.baseUrl)
node node_modules/fast-smoke/dist/bin/run.cjs --url https://test-env.example.com scripts/flows/<name>.json
```

Event stream JSONL goes to stdout, summary to stderr; reports / screenshots / events land in `<cwd>/smoke-out/` (one requirement per folder: `scripts/flows/<requirement-slug>/<flow>.json` → `smoke-out/<requirement-slug>/<flow>/`; flows at the flows root are temporary → `smoke-out/tmp/<flow>/`, same below). **The flow's source location declares its ownership**: each flow folder keeps report JSON `<name>.json`, `<name>.report.html`, `<name>.live.jsonl`, `final.png` and screenshots / trace / video; flows using `apiCapture` / `apiAssert` also keep API contract docs `<name>.api.json` + `<name>.api.html`; `--report-name` only changes the base name inside the folder (legacy flat and V1 one-page-per-folder artifacts stay readable).

| Option | Description |
| --- | --- |
| `--report` | Self-contained HTML report (inside the flow's artifact folder; the CLI reminds when missing) |
| `--report-style <name>` | Report style: `full` (default, full report) / `data-table` (smoke results data table: one clean table + column manager + copy dialog; copy or select-all and paste straight into online docs) |
| `--report-columns <a,b>` | data-table default columns (comma-separated column keys; all columns by default; the in-page "columns" menu can still hide / reorder / rename) |
| `--report-rows <mode>` | data-table row mode: `detail` (expected checks + failed step, default) / `summary` (single flow summary row) |
| `--report-name <name>` | Report file base name and title (defaults to flow name); keeps multiple-environment reports apart inside the artifact folder |
| `--out-dir <dir>` | Output directory (default `smoke-out`) |
| `--env-label <label>` | Environment label (e.g. test / pre), recorded in report JSON `envLabel` and the HTML top meta (with actual URL / login-state origin) |
| `--dry-run` | Find targets without dispatching — selector triage with 0-matches pending/suspect rules |
| `--repeat N` | Run N times (full environment restart each run, compare verdict only; not for live) |
| `--live` | Interactive mode: loopback control channel (127.0.0.1 + `x-smoke-token` header) |
| `--control-port N` | Live control port (scans from 39800; 0 = random) |
| `--trace` | Playwright tracing → `trace.zip` inside the artifact folder |
| `--video` | recordVideo → `video.webm` inside the artifact folder (browser adapters; needs Playwright ffmpeg, degrades if missing) |
| `--step-interval <ms>` | Pause after each step (default 0; pairs with `--video`) |
| `--keep` | Keep browser / Electron process after run for debugging |
| `--storage-state <file>` | Inject a saved login state (Playwright storageState JSON; also `env:<NAME>` to read the JSON from an environment variable, `authSource` records `storage-state: env:<NAME>`) |
| `--save-state <file>` | Save current login state after the run |
| `--header "Name: value"` | Inject a context-level request header (repeatable, e.g. `--header "Authorization: Bearer xxx"`; reports record names only, values masked to `***`; value may use `env:<NAME>`) |
| `--env <file>` | JSON environment profile (default auto-discovers `smoke-env.json` in cwd, overlaid by `smoke-env.local.json`) |
| `--env-file <file>` | Read an existing project dotenv file directly (repeatable, later wins; no new file needed) |
| `--no-env` | Disable `smoke-env.json` auto-discovery (mutually exclusive with `--env`) |
| `--skip-preflight` | Skip the remote-line reachability preflight (report `envChecks` carries the skip marker; the functional run proceeds) |
| `--steps <file>` | Step-library file (repeatable; default auto-discovers `scripts/steps/*.steps.json`) |
| `--require-steps` | Test guard: step library required, flows may only use `use` nodes + `screenshot`/`log` |
| `--param k=v` | Runtime parameter (repeatable; effective for step-library expansion and inline-flow `${var}` interpolation alike) |
| `--list-steps` | List steps in the step library (no flow needed) |

Exit codes: `0` pass / `1` feature failure, dry-run suspect, flow validation error or live stop / `2` environment not ready (`env:true`).

Programmatic entry: `require('fast-smoke/dist/src/export.cjs')` (`defineAdapter` / `runFlow` / `validateFlow` / report helpers / error types, with TypeScript types).

## Scenario probe & recipe library (AI cold-start for flow writing)

Probe a page before writing the first flow: `npx smoke-probe --url <page>` (or `npm run smoke -- --probe <existing-flow>` on a project line to borrow its baseUrl) — a read-only scan (no clicks, no navigation) that produces:

- `smoke-out/probe/<host>-<slug>.probe.json`: scenario list — 14 patterns (input-text / input-rich / select / tab-switch / dialog / upload / form-validate / table-sort / list-lazy / search-debounce / date-picker / checkbox-group / pagination / poll-status), each with confidence (high / medium / low), matched selectors and attached recipe ids, plus a `nodes[]` materialized node index;
- `smoke-out/probe/<host>-<slug>.steps.json`: recipe-materialized node library (24 recipes / 16 families, real selectors baked in, first dataSets row as default, `meta.probe` provenance); flows compose `use` sequences and reference the library via `--steps`.

Discipline: probe conclusions are **suggestions** — medium / low confidence must be verified with `--dry-run` first; expected assertions are always authored by AI / humans per business; `null` business params (submitApi / hintTarget ...) are provided by flow use entries. See the packaged `skills/smoke-case/SKILL.md` for the full chain and `skills/smoke-case/references/families.md` for the family table; running the same node with multiple use entries overriding `caseValue` renders a per-dataset group in the report (verdicts unchanged).

## Writing flows: ops

Flow = `{ kind:'smoke-flow', version:1, name, steps:[...] }`, executed in order.

| op | Fields | Purpose |
| --- | --- | --- |
| `goto` | `url` or `path` | Navigate + wait for load |
| `click` | `target`, optional `double` / `button:'right'` / `offset` / `frame` | Real click (auto-waits for actionability; `frame` see "Inside an iframe" below) |
| `input` | `target`, `value`, optional `clear:false` / `pressEnter` / `typeDelay` / `frame` | Fill input; default bulk fill; `typeDelay` (ms, non-negative integer) types char-by-char (keydown/input per char; `clear:false` appends at end); contenteditable rich text is supported too (inputs/textareas keep the value fast path; rich text types / appends via keyboard, default clear = select-all + delete) |
| `type` | `target`, `value`, optional `clear:false` / `pressEnter` / `delay` / `frame` | Character-by-character typing op (keydown/input per char); `delay` ms between chars (default 0); `clear:false` appends; the old `input` op is unchanged; contenteditable rich text is supported too |
| `key` | `key`, `modifiers?` | Keyboard (`ArrowUp` / `Enter` / `Control+a`…) |
| `selectOption` | `target`, `label`, `optionTarget?`, `frame?` | Dropdown option (default `[role="option"]`; naive-ui uses `.n-base-select-option`) |
| `upload` | `target`, `files` (paths relative to cwd or absolute), `frame?` | Native file upload (click → filechooser → setFiles) |
| `assert` | `target` + `exists/hidden/text/contains/count`, optional `frame` | Immediate assertion (no wait) |
| `wait` | `target`, `state?:'visible'/'existent'`, `timeout?`, `frame?` | Wait for element |
| `waitGone` | `target`, `timeout?`, `frame?` | Wait for element to disappear |
| `scroll` | `target` + `to:'top'/'bottom'` or `x/y`, `frame?` | Scroll |
| `evaluate` | `js`, optional `save:'var'` / `frame` | Escape hatch: run page JS (inside the iframe when `frame` is set), store return value, interpolate via `${var}` |
| `move` | `target` or `x,y`, optional `frame` | Hover / mouse move (`frame` only with the target form) |
| `request` | `urlPattern`, `method?`, `status?`, `atLeast?`, `timeout?`, `frame?`, count assertions `count?` / `atMost?` / `not?` | Wait for / assert a network request (`frame` filters to requests issued inside that frame); count assertions under "Network assertions" below |
| `mock` | `urlPattern`, `action:'abort'/'fulfill'`, `status?`, `json?` / `bodyFile?`, `clear?`, `delayMs?`, `sequence?` / `failTimes?` | Intercept requests for error / empty states; `delayMs` delays fulfill, `sequence` branches per hit (see "Network assertions") |
| `apiCapture` | `urlPattern?`, `method?` | Network assertion: register a traffic capture rule at op position (omit pattern to capture all xhr/fetch) |
| `apiAssert` | `urlPattern`, `method?`, `status?`, `atLeast?`, `timeout?`, `mode?`, `responseJson?` / `requestJson?`, `responseContains?` / `requestContains?`, `headers?` / `requestHeaders?` | Network assertion: contract assertions over real traffic (never sends requests) |
| `sleep` | `ms` | Explicit wait (use sparingly) |
| `screenshot` | `name`, optional `frame` | Screenshot a key step (with `frame`, captures the iframe element); auto-stabilized before capture (fonts / finite animations / transitions settled, overflow-hidden programmatic scroll reset, `animations:'disabled'` + hidden caret) — no manual sleep needed for animations |
| `setViewport` | `width`, `height` | Change viewport |
| `log` | `message` | Report note |

**Selectors**: `text=Button label` (visible semantics, preferred) → `data-testid` → stable CSS class. Ambiguous matches fail with `target-ambiguous`; add `index` or narrow.

**Params & interpolation (V3 R7)**: `${var}` works in `url / path / target / value / label / js / name / message / frame / urlPattern / bodyFile / method` (plus `upload.files` and `order.urls` array items); sources: an earlier `evaluate.save`, a step-library param, or runtime `--param k=v` (effective for inline flows and step-library expansion alike). Numeric fields (`status` / `count` …) do not take string interpolation. `screenshot.name` accepts `${var}` placeholders (e.g. `${caseId}-result`) — the expanded result must be a safe filename, otherwise the step fails with `invalid-screenshot-name`; an `urlPattern` that becomes an invalid regex after expansion fails with `invalid-url-pattern`; a `${var}` with no source is rejected at validation with a `--param k=value` hint.

**Inside an iframe**: locating ops (`click / move / input / selectOption / upload / scroll / wait / waitGone / assert / evaluate / request / screenshot`) accept an optional `frame` field; a flow-level `frame` sets the default (op-level wins). Frame value resolution order: `main` = main frame → exact frame `name` → frame URL substring or `/re/flags` regex → iframe element selector (CSS / `text=` selector inside the main frame).

```json
{ "op": "wait", "target": "text=Embedded heading", "frame": "#editor-iframe" },
{ "op": "click", "target": "text=Publish", "frame": "#editor-iframe" },
{ "op": "request", "urlPattern": "/api/publish", "frame": "#editor-iframe", "status": 200 },
{ "op": "assert", "target": "body", "contains": "Published", "frame": "iframe-page.html" }
```

Omitting `frame` keeps main-frame behavior unchanged; failure diagnostics carry `frames[]` (per-frame URL / visibility / element summary / whether the target matched), expandable in the HTML report failure details.

**Scenario types (V3 R14)**: declare the flow's scenario type with top-level `scenarioType` (string or array, multi-select allowed) — **decide it before writing the flow**. Built-in types: `request-order` (request sequence) / `api-assert` (matched requests + expected/actual) / `content` (content assertion conclusions) / `interaction` (key interaction steps) / `navigation` (navigation steps + URL) / `error-empty` (error/empty-state screenshots + mock records) / `condition` (state-construction steps) / `visual` (in-cell image browsing) / `parameterized` (step-library origin). Undeclared flows are inferred from the op set (pure function, e.g. `order`/`forbid`/`paramDep` → `request-order`, `goto` → `navigation`); the report JSON carries `scenarioTypes[]` and the HTML / feature / dashboard reports render chips and per-type highlights; unknown types pass through verbatim (extensible).

**Expected result**: flow top-level `expected` (human-readable, may be vague) + `expectedChecks` (read-only ops: `assert` / `evaluate` / `request` plus network checks `order` / `forbid` / `paramDep`); executed after steps; `pass:true` requires all to pass. `expected` alone is valid (informational only). Check entries may carry optional `label` (short conclusion) / `message` (explanation) — the report prefers the readable conclusion and folds raw values (V3 R10). Optional top-level `description` is the content intro (report `description`, shown in the list's content-intro column and the detail page; falls back to `expected` → first `log` message → step summary). The report detail page has a fixed "check feature intro" section and a check table with a "pass?" column; multiple reports of the same flow share one page and switch step details by clicking scenario-table rows; `order` network checks get a dedicated "request order requirements" table.

**Network assertions (standalone section, V3 R2/R4)**: a dedicated op group for request order / forbidden requests / parameter dependencies / contract assertions — never write negative `evaluate`s or guess order with `sleep`. Semantics assert **data-dependency order**, not wall-clock timelines: `order` anchors = former response completion → latter request start, chains expand pairwise, extra requests never fail by default; `forbid` fails on any hit; `paramDep` asserts B's request carries a field value from A's response (`in: query.<name> | body.<path> | body`); `strict: true` opts into full-order checking. `request` count assertions `count` / `atLeast` / `atMost` / `not`; `mock` supports `delayMs` / `sequence` / `failTimes`. `apiCapture` + `apiAssert` assert JSON in two modes (`subset` default / `exact`) plus header / text assertions; full traffic is written to `traffic/run-<n>/` inside the flow's artifact folder (sensitive headers masked, bodies never truncated). The report JSON carries `requestSequence`; the HTML report renders a standalone "Network assertions" section (mock summary / check results / expandable timeline / violation highlights); duplicate requests and error retries are annotated directly on the timeline and scenario-row chain (`重复 第n次` / `重试 第n次`, top summary counts `重复请求 / 重试`, and `request` count assertions enter the network checks table); feature / dashboard aggregates show the compact chain on each scenario row.

```json
{
  "expectedChecks": [
    { "op": "order", "urls": ["/api/list", "/api/detail"] },
    { "op": "paramDep", "request": "/api/detail", "from": "/api/list", "field": "items[0].id", "in": "query.id" },
    { "op": "forbid", "urlPattern": "/api/deprecated" }
  ]
}
```

**API contract doc (auto-produced by flows with apiCapture / apiAssert, even on failure)**: condenses the first run's real traffic into a self-contained "what the frontend sent / what the backend returned" page — every field is colored 🟢 asserted / 🟠 not asserted / 🔴 mismatched / ⚪ non-JSON·binary (the coloring means "covered by assertions", not "consumed by the frontend"), sensitive headers are masked in the header table, small bodies (≤1 MiB) embed a JSON tree while large bodies only show size / type with a link to the raw files under `traffic/run-<n>/` inside the flow's artifact folder (≥100 MiB marked huge). `<name>.api.json` is the machine-readable version of the same content (same folder) — when triaging a contract failure, have the AI read it before the raw traffic; the report list server / MCP `pageBaseUrl` statically serve `smoke-out/`, so the HTML opens directly.

## Step library (`*.steps.json`)

Developers publish reusable nodes with dependencies and parameter defaults; flows only compose them with `{ "use": "step-name" }`.

```json
{
  "kind": "smoke-steps",
  "version": 1,
  "steps": {
    "open-upload-dialog": {
      "description": "Open upload dialog",
      "steps": [
        { "op": "click", "target": "[data-testid=\"upload-button\"]" },
        { "op": "wait", "target": "[data-testid=\"upload-dropzone\"]" }
      ]
    },
    "pick-file": {
      "description": "Upload one file",
      "requires": ["open-upload-dialog"],
      "params": { "file": "sample.md" },
      "steps": [{ "op": "upload", "target": "[data-testid=\"upload-dropzone\"]", "files": ["${file}"] }]
    }
  }
}
```

```json
{ "kind": "smoke-flow", "version": 1, "name": "upload-doc",
  "steps": [{ "use": "open-upload-dialog" }, { "use": "pick-file", "file": "D:/test.md" }] }
```

- **Auto-discovery & isolation**: files under `scripts/steps/*.steps.json` are loaded automatically (sorted by filename; explicit `--steps` wins); duplicate step names across files fail validation; each project has its own `scripts/steps/`.
- **Parameter precedence**: use-entry field > `--param k=v` > `SMOKE_PARAM_<NAME>` env > environment profile `params` (V3 R15) > step default > auto vars; `null` default means required. Coverage (V3 R11): every string field accepts `${param}` (including `urlPattern` / `bodyFile` / `method` and beyond); a **whole-value placeholder** (the field value is exactly one `${param}`) can switch typed fields — after expansion the value is auto-coerced by content (numeric-looking → number, `true`/`false` → boolean, else string), letting one node switch mock files / request modes / status codes (e.g. `status: "${statusCode}"`). Partial interpolation (`prefix-${x}`) always yields a string. Invalid placeholder values fail type validation after expansion; missing params list all three ways to provide them.
- **In-node checks (V3 R11)**: a step definition may declare `checks: [...]` (read-only check ops: `assert` / `evaluate` / `request` / `order` / `forbid` / `paramDep`, with optional `label` / `message` and `${param}` placeholders); `use` expansion appends them, in order, to the flow's `expectedChecks`; all must pass for `pass:true`.
- **Auto vars**: `${pageUrl}` (URL after last goto/click), `${lastFile}` (basename of last uploaded file).
- **`requires`**: checked in expansion order; nested `use` inside a step library is rejected.
- Validation failures exit 1 with path hints.

```bash
node node_modules/fast-smoke/dist/bin/run.cjs --list-steps
node node_modules/fast-smoke/dist/bin/run.cjs --url https://test-env.example.com --param file=a.md upload-doc.json --report
node node_modules/fast-smoke/dist/bin/run.cjs --steps doc.steps.json --list-steps
```

## Remote line (no source / no build)

Drop a flow in any empty directory — no adapter file needed. The built-in remote adapter (`src/remoteAdapter.cts`) drives headless Edge against the test environment; `flow.target` is free. You may also put the URL in `flow.baseUrl` (no `--adapter` / `--url` auto-selects the remote line); `--url` wins when both exist.

- **Login**: form login goes in `setup` steps; CAPTCHA / QR / SSO use saved state:

```bash
node node_modules/fast-smoke/dist/bin/run.cjs --url https://test-env.example.com login.json --save-state auth-state.json
node node_modules/fast-smoke/dist/bin/run.cjs --url https://test-env.example.com scripts/flows/biz.json --storage-state auth-state.json
```

- Reachability is probed first (V3 R9): limited backoff retries (3 attempts) before failing — transient blips no longer fail immediately; a failing `envChecks` hint classifies the error (DNS / connection refused / connect timeout / TLS / gateway 5xx, with the attempt count); when you know the environment is fine, `--skip-preflight` hard-skips the probe (report carries the skip marker). Still unreachable / 5xx after retries → exit `2`, not a feature failure.
- `--url` must not carry a query / fragment: if present it is stripped, keeping only origin+path as the join base (avoids corrupting joins against flow `path` / `url` values that carry their own query), with a single "stripped" notice on stderr (showing only the stripped URL, never the original query).
- Header-based auth (V3 R8): `--header "Authorization: Bearer xxx"` (repeatable) injects browser-context headers; values stay on the command line and in Playwright — reports / logs record names only.
- All V1 features work on the remote line: `--dry-run` / `mock` / `--trace` / `--repeat` / `--report`.

## Environment config (V3 R15: JSON profile + reuse of existing project env files)

When you don't want addresses / tokens on the command line or handed to an AI, and don't want to create new files:

```jsonc
// smoke-env.json (project root, auto-discovered by default; safe to commit — names only)
{
  "envFiles": [".env.test"],                     // reuse the project's existing env file (dotenv syntax)
  "baseUrl": "env:SMOKE_BASE_URL",               // or a literal URL
  "headers": { "Authorization": "Bearer env:SMOKE_TOKEN" },
  "storageState": "env:SMOKE_STATE",
  "params": { "tenant": "test" }
}
```

- **Auto-discovery**: `smoke-env.json` in cwd is loaded by default; `smoke-env.local.json` overrides it (headers / params merge by name, other fields override, `envFiles` concatenate); `--env <file>` picks an explicit profile, `--no-env` disables discovery.
- **Reuse existing env files**: `envFiles` or CLI `--env-file .env.test` (repeatable) read dotenv (`KEY=VALUE` / `#` comments / quotes / `export K=V`) — nothing new to create.
- **`env:<NAME>` references**: in profile `baseUrl / headers / storageState / params` and CLI `--url / --header values / --param values / --storage-state`; embeddable in strings (`Bearer env:TOKEN`); missing variables fail loudly naming the variable and the loaded env files.
- **Precedence**: explicit CLI flags > profile (`.local` > base) > flow; variable lookup: process environment (non-empty) > CLI `--env-file` (later wins) > profile `envFiles` (later wins) — the local environment always wins.
- Resolved values never appear in reports / events / logs (headers keep names only, values `***`).

## Page load performance (`perf` + `throttle`)

Write `"perf": true` at flow level (collect only) or `"perf": { "budget": { "loadMs": 3000 } }` (collect + budget assertions); declare throttling at flow level with `"throttle"`:

- Each navigation samples TTFB / FCP / DCL / load / LCP / resource count / transfer size plus the slowest resources; budget keys are whitelisted (`ttfbMs / fcpMs / dclMs / loadMs / lcpMs / resourceCount / transferKB` plus interaction-level `cls / inpMs`); navigation-level violations fail that goto step (reason `perf-budget`, exit 1), interaction-level budgets are judged at flow end and fail the whole run.
- Interaction metrics: CLS (sum of input-free layout shifts, simplified), INP (p75 of event durations, always null without real interactions) and longtask count, under `perf.interaction`, sampled once at flow end.
- Throttling: `"throttle": "slow-3g"` string shorthand or `{ "profile": "slow-3g", "cpu": 4 }`; profiles `slow-3g / fast-3g / offline`, or custom `{ download, upload, latency }` (mutually exclusive with profile); CDP network-layer emulation, mock fulfill unaffected; the report top level carries the throttle signature — performance numbers without the profile are meaningless.
- The report's "load performance" section shows metric tiles, ✓ / ✗ budget verdicts and the slowest-resource table per navigation plus an interaction sub-block; under `--repeat` the display takes the median while budget verdicts stay per-run.
- Caveats: transfer sizes for cross-origin and mock-fulfilled resources are approximate (`transferKBApprox`); combined with the `page.clock` fake clock metrics are distorted (`clockDistorted`) and budget verdicts are advisory; Electron offscreen windows produce no rendering frames, so `interaction` shows null; on the remote `--url` line write generous budgets (metrics follow the target network). See "Load performance" in the [contracts reference](contracts.en.md).

## Transition timing (`transition`: SPA soft navigation / interaction transitions)

New op `transition`: explicitly brackets one soft navigation / interaction transition (SPA route switches have no navigation entry so `perf` cannot cover them; dialog opens and tab switches use the same shape):

```json
{ "op": "transition", "target": "text=Settings", "settle": { "quietMs": 500, "selector": ".settings-panel" }, "budget": { "settleMs": 2000 } }
```

- Semantics: click target → wait until the settle condition holds → record one duration (in-page `performance.now()` marks). `settle` is required with at least one of `quietMs` / `selector` (both absent is a validation error); both written = both must hold.
- `budget.settleMs` exceeded fails that step (reason `transition-budget`, exit 1); a settle that never satisfies times out (`transition-settle-timeout`); combined with `page.clock` the duration is distorted (`clockDistorted`) and budget is skipped; **on apps with background polling `quietMs` never settles** (e.g. revision heartbeat polling) — use a selector anchor for settle.
- The report's "transition timing" section shows trigger / settleMs / settle conditions and ✓ / ✗ budget verdicts per transition; under `--repeat` the display takes the median while budget verdicts stay per-run; `--dry-run` skips execution. See "Transition timing" in the [contracts reference](contracts.en.md).

## Reading failures

- **Exit 2 (environment)**: follow each `hint` in `envChecks[]` (missing Edge, missing entry page, unreachable test env…); do not edit the flow.
- **Exit 1 (feature failure)**: inspect `step-fail` and `fail-step<N>.png`:
  - `target-not-found` — check the DOM summary for what actually rendered (text changed → edit flow; request missing → check `requestsTail` / `inFlight`; page didn't render → feature bug); on iframe pages check `frames[]` in the diagnostics — which frame has content and where the target matched tells a wrong selector from a wrong frame at a glance
  - `assert-mismatch` — compare expected vs actual with source / API
  - `request-missing` — check `requestsTail` to see whether the request fired
  - `page-error` (still failing after 1 retry) — page exception; report a bug with console
- **Stuck** — `--live` pauses on stall with a screenshot; probe with ad-hoc ops, then `resume`.

## Aggregating flows

**Automatic aggregation (V5)**: running a manifest flow with `--report` (a `<slug>.feature.json` under `scripts/flows/<slug>/` whose points reference the flow) regenerates `smoke-out/<slug>/<slug>.feature.html` automatically at the end of the run — no manual aggregator step; points not yet run are skipped leniently and shown as "not yet run" in the report; aggregation failures only warn on stderr without touching the exit code; `--no-feature-report` opts out. Manual aggregation keeps strict all-points-present semantics (any missing report exits 1).

```bash
# Feature report: reads <slug>.feature.json → 5-section HTML
# V2: manifest inside the requirement subfolder scripts/flows/<slug>/<slug>.feature.json → report at smoke-out/<slug>/<slug>.feature.html
# V1-compatible: manifest at the flows root scripts/flows/<feature>.feature.json → report at smoke-out/<feature>/<feature>.feature.html
node node_modules/fast-smoke/dist/bin/feature.cjs scripts/flows/<slug>/<slug>.feature.json
# Dashboard: aggregates every smoke-out → dashboard.html
node node_modules/fast-smoke/dist/bin/dashboard.cjs [--roots <project roots...>] [--out <dir>]
# Legacy migration: moves root manifests and their referenced flows into requirement subfolders (dry-run by default, --apply to execute)
node node_modules/fast-smoke/dist/bin/flows-migrate.cjs [--apply]
```

Feature manifest: `{ "kind":"smoke-feature", "version":1, "name":"Feature", "description":"what this feature smoke verifies (shown under the feature title)", "points":[ { "file":"<flow>", "title":"Point", "desc":"what is tested / verified (shown in the table)", "fix":"fix note", "pending":"pending item" } ], "pending":[], "issues":[], "fixes":[] }` (`description` and per-point `fix` / `pending` are optional). **Requirement ownership = flows directory structure**: keep the manifest and its flows in one requirement subfolder `scripts/flows/<slug>/` (English slug; Chinese `name` becomes the report title) — the feature report is written to `smoke-out/<slug>/<slug>.feature.html` at the same level as the flow folders (same-level relative detail links); flows at the flows root are temporary smokes (artifacts under `smoke-out/tmp/`). The acceptance table has "expected result / problems / fix status / pending" columns (expected result = the flow expected goal text + a checks N/N summary, "—" when none; issues auto-extracted + manifest notes, no need to scroll to the bottom sections), clicking a point row switches the steps / checks panel below it, and "View details" opens the single report with `?from=` so its back button returns to this feature detail. **Always spell out the smoke details**: flow `description` (which page/feature + actions + what is verified), `expected` + multiple `expectedChecks` when a goal exists, and feature `description` / point `desc`.

**Report list server**: `npx smoke-report [--cwd <project-root>] [--port N]` starts a read-only loopback static server over `<cwd>/smoke-out/`; open the printed URL in a browser for the dashboard-style report list (`/`, with a "content intro" column per flow — `description` → `expected` → first `log` / step-summary fallback — and links to single reports / screenshots / videos); Ctrl+C to stop. Shares the same implementation as the MCP `pageBaseUrl` (`src/mcp/reportServer.cts`). Without a server, generate a static dashboard via `node node_modules/fast-smoke/dist/bin/dashboard.cjs --out smoke-out/dashboard` and open `dashboard.html`, or open a single `smoke-out/<flow>/<name>.report.html`.

**Data-table export (delivery / summary)**: `npm run smoke -- <flow> --report --report-style data-table` produces one clean data table (same `.report.html`) — the **copy dialog** (the "copy" button: check columns + drag-reorder → confirm → the table HTML goes straight to the clipboard, paste as a ready table; affects this copy only, never the page view or its memory), plus the column manager ("columns" menu: hide / reorder / rename; state remembered across opens) and plain browser select-all both still work. **Dual artifacts cross-linked** (V2): the table page gets a "full report" button and the full report's topbar gets a "▦ 数据表" button — each `--report` run always writes both styles. Row mode `--report-rows detail|summary`; default columns via `--report-columns flow,pass,durationMs` or the project `scripts/report-export.json`:

```json
{ "kind": "smoke-export", "version": 1, "html": {
  "style": "data-table",
  "rows": "detail",
  "columns": [ { "label": "Case", "value": "flow" }, "pass", { "label": "Sec", "value": "durationMs", "format": "seconds" } ]
} }
```

Column keys (flow level): `flow / pass / env / mode / envLabel / failedStep / durationMs / stepCount / scenarioTypes / target / finalPng(image) / video / reportPath`; row level (detail only): `index / op / ok / ms / label / message / detail / failPng(image)`. Unknown keys fail validation with the legal list; full contract in contracts "Report styles and data-table export".

Dashboard `--roots` defaults to cwd; `--out` defaults to `report-out/` inside the package (pass your own). Produces `dashboard.html` + `dashboard.json` and converges report artifacts into `<out>/reports/<project>/` preserving the smoke-out relative structure (V2 requirement two-level / V1 one-folder-per-flow / V0 flat all converge in their original shape). Run rows show the report's `expected` description under the flow name (omitted for legacy reports without it; clamped to two lines with full text on hover); the MCP local report page uses the same renderer.

## MCP integration

Built-in MCP stdio server (hand-written JSON-RPC 2.0, zero new dependencies). **One instance per project**: the server starts in the project root cwd and only sees that cwd's `scripts/flows/` and `smoke-out/`.

```bash
claude mcp add smoke -- node node_modules/fast-smoke/dist/bin/mcp.cjs --cwd <project-root>
```

Other MCP-capable clients (Cursor / Codex etc.) register the same stdio command in their own config, e.g. `mcpServers`:

```json
{
  "mcpServers": {
    "smoke": {
      "command": "node",
      "args": ["node_modules/fast-smoke/dist/bin/mcp.cjs", "--cwd", "<project-root>"]
    }
  }
}
```

| Tool | Purpose |
| --- | --- |
| `smoke_list_flows` | List flows / feature manifests / `stepLibraries` / latest report summary |
| `smoke_dry_run` | Run dry-run subprocess, return report with `pending[]` + address; accepts the same common args as `smoke_run_flow` (except `reportName`) |
| `smoke_read_report` | Read report JSON + openable address (`reportHtml` / `reportHtmlHint`) |
| `smoke_read_events` | Incremental event stream read (`offset` byte cursor, `hasDone`, `run` status) |
| `smoke_run_flow` | Background run (detached `run.cjs`), returns handle immediately; `report: true` produces HTML report |
| `smoke_wait_flow` | **Wait & report (near-push)**: one call waits for `done` / abnormal exit / timeout and returns delta events + done summary + report summary & HTML address; timeout carries `nextOffset` to resume |
| `smoke_feature_report` | Aggregate a feature report |
| `smoke_probe` | **Scenario probe (cold start)**: url or flow (exactly one); read-only scan classifies controls into patterns and materializes a step-node library; returns a compact `nodes[]` index + patterns summary + artifact addresses; artifacts always land under `<cwd>/smoke-out/probe/` |

- **Common args of `smoke_run_flow` / `smoke_dry_run`** (V3 parity with CLI): `params` (`--param`, object), `headers` (`--header`, object; values may use `env:<NAME>`), `url` (`--url` remote line; `env:<NAME>` allowed; mutually exclusive with `adapter`), `envLabel`, `envProfile` (`--env`), `envFiles` (`--env-file` array), `skipPreflight`, `storageState` (cwd-relative path or `env:<NAME>`); `smoke_run_flow` also takes `reportName` (`--report-name`, changes report / event-stream base name; reading by flow name still resolves via the tracked run).
- **Local report page home**: MCP tools return `pageBaseUrl` = a read-only report server lazily started by the MCP process (loopback only; Host check / path traversal guard / no-cache / Range); opening `/` in a browser shows a dashboard-style list of every smoke report under `smoke-out/`, and single-report HTML is served at the `reportHtml` address. Artifact address `{ path, absPath, fileUrl, url }`: `fileUrl` always available; `url` requires the report server to be started and the artifact under `smoke-out/`. Read-only tools (`smoke_list_flows` / `smoke_read_report` / `smoke_read_events` / `smoke_wait_flow`) carry MCP `annotations.readOnlyHint: true`; `smoke_run_flow` / `smoke_dry_run` set `openWorldHint: true`.
- **Concurrency**: different flows can run at the same time (multiple `smoke_run_flow` calls each return a handle, then `smoke_wait_flow` each; or separate CLI processes — each writes its own artifact folder); concurrent runs of the same flow are rejected (parallel CLI runs of one flow overwrite the same artifacts); use `--report-name` / `--out-dir` to isolate multiple runs of one flow. Stale artifacts are cleared before a new run; `done` precedes the report write, `smoke_wait_flow` / `smoke_read_report` wait for process exit (≤5s).
- Security: path arguments must stay within cwd; flows / features only from the `scripts/flows/` whitelist; `flow` and `path` are mutually exclusive.
- Live mode is not exposed over MCP (use CLI + curl on the control channel).
- MCP is pull-based (the server cannot push messages to the model): after `smoke_run_flow`, call `smoke_wait_flow({ flow })` once to wait for `done` and get the report summary instead of spinning on `smoke_read_events`.

## Pitfalls

- **"Click did nothing"**: hard-refresh to rule out stale assets; `--dry-run` showing `suspect` means the selector truly didn't match.
- **Mocking the SPA's first request**: add a query param to `goto` to force a full reload; otherwise the launch-time request escapes interception.
- **`assert` is immediate**: it may run before rendering; use `wait` first or `waitGone` for overlays.
- **`:hover` menus**: `move` onto the trigger, then `click`.

## Collaboration (dev · QA · AI)

| Role | How |
| --- | --- |
| **Dev** | Author `scripts/flows/*.json` + `scripts/steps/*.steps.json`; run `npm run smoke -- scripts/flows/<name>.json --report --repeat 3`; attach report to PR |
| **QA** | Compose flows from the step library (`use` nodes); write `expected` / `expectedChecks`; always pass `--require-steps`; read the HTML verdict and expected-result section |
| **AI** | Read the bundled `smoke-flow` skill; `--dry-run` for selectors, `--live` for stalls, `--report` for delivery, `--repeat 3` for acceptance; MCP loop via `smoke_run_flow` / `smoke_read_report` |

**Dev use vs QA use**: dev flows may inline ops; QA flows must use the step library (`--require-steps` enforces only `{"use":"..."}` + `screenshot`/`log` + top-level `expected` / `expectedChecks`).

**Why AI stays out of the loop**: live browser-operating agents pay a model turn + page snapshot (10–50 KB) per step; script loops take 3–10 turns. fast-smoke takes 1–2 turns to write a flow, then one command executes it (measured: 10-step flow 0.3 KB ≈ 80 tokens; pure UI actions ≈ 1.4s); re-runs and CI cost 0 tokens; large outputs go to files, not the context window.
