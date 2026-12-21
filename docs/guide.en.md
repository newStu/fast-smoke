# Guide

[简体中文](guide.md) · English

Full usage reference. For a quick start see [README](../README.en.md).

## Install & setup

**Requirements**: Node ≥ 18 (22 LTS recommended) + Edge installed (ships with Windows; on macOS install Edge or set `SMOKE_RUNNER_CHANNEL=chrome`).

```bash
npm i -D fast-smoke     # postinstall drops the smoke-flow skill into .claude/skills/smoke-flow/SKILL.md
npx smoke-init           # scaffolds adapter + starter flow + npm script + .gitignore + skill
npm run smoke -- scripts/flows/smoke-app.json --report
```

`smoke-init` options: `--root <dir>` (static dir), `--entry <file>` (entry file), `--force-skill` (overwrite skill). It auto-detects `index.html` under `dist / build / out / public / www / project root`; if none is found it scaffolds a demo page (`scripts/smoke-demo/` + `scripts/flows/demo.json`) so the toolchain works first. Idempotent — existing files are skipped.

- Disable the skill install with `SMOKE_RUNNER_NO_SKILL=1`; reinstall/update with `npx smoke-skill --force`.
- Non-static apps (Electron / dev server / login state): rewrite `launch` in `scripts/smoke-adapter.cjs` per the [adapter contract](adapters.en.md).

## CLI reference

```bash
# Project line (adapter)
node node_modules/fast-smoke/dist/bin/run.cjs --adapter scripts/smoke-adapter.cjs scripts/flows/<name>.json
# Remote line: no project files, straight to a test environment (--url wins over flow.baseUrl)
node node_modules/fast-smoke/dist/bin/run.cjs --url https://test-env.example.com scripts/flows/<name>.json
```

Event stream JSONL goes to stdout, summary to stderr; reports / screenshots / events land in `<cwd>/smoke-out/`.

| Option | Description |
| --- | --- |
| `--report` | Self-contained HTML report `smoke-out/<name>.report.html` (embedded screenshots, click-to-zoom) |
| `--dry-run` | Find targets without dispatching — selector triage with 0-matches pending/suspect rules |
| `--repeat N` | Run N times (full environment restart each run, compare verdict only; not for live) |
| `--live` | Interactive mode: loopback control channel (127.0.0.1 + `x-smoke-token` header) |
| `--control-port N` | Live control port (scans from 39800; 0 = random) |
| `--trace` | Playwright tracing → `smoke-out/<name>/trace.zip` |
| `--video` | recordVideo → `smoke-out/<name>/video.webm` (browser adapters; needs Playwright ffmpeg, degrades if missing) |
| `--step-interval <ms>` | Pause after each step (default 0; pairs with `--video`) |
| `--keep` | Keep browser / Electron process after run for debugging |
| `--storage-state <file>` | Inject a saved login state (Playwright storageState JSON) |
| `--save-state <file>` | Save current login state after the run |
| `--steps <file>` | Step-library file (repeatable; default auto-discovers `scripts/steps/*.steps.json`) |
| `--require-steps` | Test guard: step library required, flows may only use `use` nodes + `screenshot`/`log` |
| `--param k=v` | Runtime parameter (repeatable; overrides step defaults) |
| `--list-steps` | List steps in the step library (no flow needed) |

Exit codes: `0` pass / `1` feature failure, dry-run suspect, flow validation error or live stop / `2` environment not ready (`env:true`).

Programmatic entry: `require('fast-smoke/dist/src/export.cjs')` (`defineAdapter` / `runFlow` / `validateFlow` / report helpers / error types, with TypeScript types).

## Writing flows: ops

Flow = `{ kind:'smoke-flow', version:1, name, steps:[...] }`, executed in order.

| op | Fields | Purpose |
| --- | --- | --- |
| `goto` | `url` or `path` | Navigate + wait for load |
| `click` | `target`, optional `double` / `button:'right'` / `offset` | Real click (auto-waits for actionability) |
| `input` | `target`, `value`, optional `clear:false` / `pressEnter` | Fill input |
| `key` | `key`, `modifiers?` | Keyboard (`ArrowUp` / `Enter` / `Control+a`…) |
| `selectOption` | `target`, `label`, `optionTarget?` | Dropdown option (default `[role="option"]`; naive-ui uses `.n-base-select-option`) |
| `upload` | `target`, `files` (paths relative to cwd or absolute) | Native file upload (click → filechooser → setFiles) |
| `assert` | `target` + `exists/hidden/text/contains/count` | Immediate assertion (no wait) |
| `wait` | `target`, `state?:'visible'/'existent'`, `timeout?` | Wait for element |
| `waitGone` | `target`, `timeout?` | Wait for element to disappear |
| `scroll` | `target` + `to:'top'/'bottom'` or `x/y` | Scroll |
| `evaluate` | `js`, optional `save:'var'` | Escape hatch: run page JS, store return value, interpolate via `${var}` |
| `request` | `urlPattern`, `method?`, `status?`, `atLeast?`, `timeout?` | Wait for / assert a network request |
| `mock` | `urlPattern`, `action:'abort'/'fulfill'`, `status?`, `json?` / `bodyFile?`, `clear?` | Intercept requests for error / empty states |
| `sleep` | `ms` | Explicit wait (use sparingly) |
| `screenshot` | `name` | Screenshot a key step |
| `setViewport` | `width`, `height` | Change viewport |
| `log` | `message` | Report note |

**Selectors**: `text=Button label` (visible semantics, preferred) → `data-testid` → stable CSS class. Ambiguous matches fail with `target-ambiguous`; add `index` or narrow.

**Expected result**: flow top-level `expected` (human-readable, may be vague) + `expectedChecks` (read-only ops: `assert` / `evaluate` / `request`); executed after steps; `pass:true` requires all to pass. `expected` alone is valid (informational only).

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
- **Parameter precedence**: use-entry field > `--param k=v` > `SMOKE_PARAM_<NAME>` env > step default > auto vars; `null` default means required.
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

- Reachability is probed first: unreachable / 5xx → exit `2` (`envChecks` `remote.reachable`), not a feature failure.
- All V1 features work on the remote line: `--dry-run` / `mock` / `--trace` / `--repeat` / `--report`.

## Reading failures

- **Exit 2 (environment)**: follow each `hint` in `envChecks[]` (missing Edge, missing entry page, unreachable test env…); do not edit the flow.
- **Exit 1 (feature failure)**: inspect `step-fail` and `fail-step<N>.png`:
  - `target-not-found` — check the DOM summary for what actually rendered (text changed → edit flow; request missing → check `requestsTail` / `inFlight`; page didn't render → feature bug)
  - `assert-mismatch` — compare expected vs actual with source / API
  - `request-missing` — check `requestsTail` to see whether the request fired
  - `page-error` (still failing after 1 retry) — page exception; report a bug with console
- **Stuck** — `--live` pauses on stall with a screenshot; probe with ad-hoc ops, then `resume`.

## Aggregating flows

```bash
# Feature report: reads <feature>.feature.json → 5-section HTML
node node_modules/fast-smoke/dist/bin/feature.cjs scripts/flows/<feature>.feature.json
# Dashboard: aggregates every smoke-out → dashboard.html
node node_modules/fast-smoke/dist/bin/dashboard.cjs [--roots <project roots...>] [--out <dir>]
```

Feature manifest: `{ "kind":"smoke-feature", "version":1, "name":"Feature", "points":[ { "file":"<flow>", "title":"Point", "desc":"..." } ], "pending":[], "issues":[], "fixes":[] }`. Produces `smoke-out/<name>.feature.html` and per-point `<flow>.report.html`.

Dashboard `--roots` defaults to cwd; `--out` defaults to `report-out/` inside the package (pass your own). Produces `dashboard.html` + `dashboard.json` and converges report artifacts into `<out>/reports/<project>/<flow>/`.

## MCP integration

Built-in MCP stdio server (hand-written JSON-RPC 2.0, zero new dependencies). **One instance per project**: the server starts in the project root cwd and only sees that cwd's `scripts/flows/` and `smoke-out/`.

```bash
claude mcp add smoke -- node node_modules/fast-smoke/dist/bin/mcp.cjs --cwd <project-root>
```

| Tool | Purpose |
| --- | --- |
| `smoke_list_flows` | List flows / feature manifests / `stepLibraries` / latest report summary |
| `smoke_dry_run` | Run dry-run subprocess, return report with `pending[]` + address |
| `smoke_read_report` | Read report JSON + openable address (`reportHtml` / `reportHtmlHint`) |
| `smoke_read_events` | Incremental event stream read (`offset` byte cursor, `hasDone`, `run` status) |
| `smoke_run_flow` | Background run (detached `run.cjs`), returns handle immediately; `report: true` produces HTML report |
| `smoke_feature_report` | Aggregate a feature report |

- Artifact address `{ path, absPath, fileUrl, url }`: `fileUrl` always available; the server lazily starts a read-only loopback report server (Host check / path traversal guard / no-cache / Range) whose `/` is a dashboard-style report list.
- Concurrent runs of the same flow are rejected; stale artifacts are cleared before a new run; `done` precedes the report write, `smoke_read_report` waits for process exit (≤5s).
- Security: path arguments must stay within cwd; flows / features only from the `scripts/flows/` whitelist; `flow` and `path` are mutually exclusive.
- Live mode is not exposed over MCP (use CLI + curl on the control channel).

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
