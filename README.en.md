<div align="center">

# fast-smoke

**Write a JSON flow, run one command, get a trustworthy UI smoke verdict.**

A flow-JSON-driven UI smoke runner: declarative steps, tri-state exit codes, self-contained HTML reports. AI writes flows and reads the result — the execution loop never runs inside the model.

[简体中文](https://github.com/newStu/fast-smoke/blob/main/README.md) · English

[![CI](https://github.com/newStu/fast-smoke/actions/workflows/ci.yml/badge.svg)](https://github.com/newStu/fast-smoke/actions/workflows/ci.yml) [![npm version](https://img.shields.io/npm/v/fast-smoke.svg)](https://www.npmjs.com/package/fast-smoke) [![license](https://img.shields.io/npm/l/fast-smoke.svg)](LICENSE) [![node](https://img.shields.io/node/v/fast-smoke.svg)](package.json)

</div>

## Why fast-smoke

- **If you can write JSON, you can write a test — and environment failure ≠ feature failure** — declarative ops like `goto / click / input / assert / mock / request`, no test framework; tri-state exit codes: `0` pass / `1` feature failure / `2` environment not ready (`envChecks` tells you what to fix).
- **AI stays out of the execution loop** — the model only writes/edits flows and inspects the final screenshot; waiting, retries and DOM summaries happen on the machine, so re-runs cost 0 tokens. Failure context is captured automatically (failing-step screenshot + DOM summary + console errors); `--live` probes with ad-hoc ops, `--trace` replays.
- **Works on real environments** — static sites, Electron, dev servers via adapters; no source? Point `--url` at a test environment. One dependency (`playwright-core` + `ajv`), driving your local Edge / Chrome with no browser download.

> "fast" is measured against AI-operates-browser / AI-writes-scripts loops: the execution loop is out of the model, re-runs cost 0 tokens, pure UI actions ≈1.4s — **not** that it is faster than the Playwright engine itself. The QA-hours ledger behind this (estimated from real multi-project usage) is in the [guide](https://github.com/newStu/fast-smoke/blob/main/docs/guide.en.md).

| | AI operates the browser | fast-smoke |
| --- | --- | --- |
| Cost / time per step | 1 model turn + page snapshot in context (10–50 KB per step); a 10-step flow costs 10+ round-trips and tens of seconds | Runs on the machine, never enters the model; the flow takes 1–2 turns to write (0.3 KB ≈ 80 tokens) and pure UI actions ≈ 1.4s |
| Re-runs / regression | Burns model tokens again every run and re-operates the UI | 0 tokens, one command |
| Failure triage / stability | Model re-clicks in place, dumps large output back into context | Auto-saves failing-step screenshot + DOM summary + console errors; `--live` ad-hoc ops, `--trace` replay, `--repeat 3` machine-judged flaky check |

## 5-minute minimal loop

```bash
npm i -D fast-smoke      # 1. Install (Node ≥ 18 + local Edge; on macOS set SMOKE_RUNNER_CHANNEL=chrome for Chrome; postinstall installs the skill)
npx smoke-init           # 2. Scaffold the adapter / sample flow (auto-detects a static site; falls back to a demo page)
npm run smoke -- scripts/flows/smoke-app.json --report   # 3. Run your first flow — expect PASS exit=0
npx smoke-report         # 4. Open the smoke report list (local read-only server, Ctrl+C to stop)
```

Tri-state exit codes: `0` pass / `1` feature failure (inspect `step-fail` and `fail-step<N>.png`) / `2` environment not ready (follow the `hint` in each `envChecks` entry; do not edit the flow); when stuck, `--live` pauses in place and lets you probe with ad-hoc ops. Once it runs: artifacts are organized **one requirement per folder**, reports / screenshots / events stay inside each flow's folder (see [guide · artifacts](https://github.com/newStu/fast-smoke/blob/main/docs/guide.en.md)); **feature reports aggregate automatically** — manifest flows regenerate the acceptance report when they finish (see [guide · aggregating flows](https://github.com/newStu/fast-smoke/blob/main/docs/guide.en.md)); flows using `apiCapture` / `apiAssert` produce an **API contract doc** automatically (see [guide · network assertions](https://github.com/newStu/fast-smoke/blob/main/docs/guide.en.md)); `npx smoke-report` serves a read-only **report dashboard** (see [guide · report list server](https://github.com/newStu/fast-smoke/blob/main/docs/guide.en.md)).

### Writing a flow

```json
{
  "kind": "smoke-flow", "version": 1, "name": "login",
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

Common ops: `goto · click · move · input · type · key · selectOption · upload · assert · wait · waitGone · scroll · evaluate · request · mock · mockRelease · apiCapture · apiAssert · clock* · addInitScript · screenshot · setViewport · sleep · log`; `${var}` interpolation comes from `evaluate.save` / step-library params / `--param`; selector priority is `text=` → `data-testid` → stable CSS class (full op reference in the [guide](https://github.com/newStu/fast-smoke/blob/main/docs/guide.en.md) and [contracts](https://github.com/newStu/fast-smoke/blob/main/docs/contracts.en.md)).

## Advanced capabilities

| Capability | In one line | Details |
| --- | --- | --- |
| Step library | Developers publish reusable nodes in `scripts/steps/*.steps.json`; flows just write `{"use":"step-name"}`; `--require-steps` is the test guard | [guide](https://github.com/newStu/fast-smoke/blob/main/docs/guide.en.md) |
| Network assertions | `order` / `forbid` / `paramDep` data-dependency order, `apiCapture`+`apiAssert` contract assertions, `request` count assertions | [guide](https://github.com/newStu/fast-smoke/blob/main/docs/guide.en.md) |
| Race control | `mock hold`+`mockRelease` suspend & release, `sequence` branches per hit, `responseOrder` concurrent out-of-order assertions | [determinism](https://github.com/newStu/fast-smoke/blob/main/docs/advanced-determinism.en.md) |
| Fake clock | Five `clock*` ops + top-level `clock.install` for deterministic polling / countdowns | [determinism](https://github.com/newStu/fast-smoke/blob/main/docs/advanced-determinism.en.md) |
| Throttling & load performance | Top-level `throttle` profiles + custom limits + CPU slowdown; top-level `perf` collection + `budget` assertions (navigation- / interaction-level) | [determinism](https://github.com/newStu/fast-smoke/blob/main/docs/advanced-determinism.en.md) |
| Transition timing | `transition` op brackets one SPA soft navigation, `settle` conditions + `budget.settleMs` | [determinism](https://github.com/newStu/fast-smoke/blob/main/docs/advanced-determinism.en.md) |
| Params / headers / env config | `--param k=v` / `--header "Name: value"` / `smoke-env.json` (`env:<NAME>` references, values never reach reports); multi-env reports via `--report-name` / `--env-label` / `--out-dir` | [guide](https://github.com/newStu/fast-smoke/blob/main/docs/guide.en.md) |
| iframes & scenario types | Locating ops and `request` accept a `frame` field; `scenarioType` declares the scenario class (inferred from ops when omitted) | [guide](https://github.com/newStu/fast-smoke/blob/main/docs/guide.en.md) |
| Pre-navigation injection & screenshot stabilization | `initScripts` / `addInitScript` run before the app's first script; captures wait for fonts / finite animations automatically | [guide](https://github.com/newStu/fast-smoke/blob/main/docs/guide.en.md) |

Debug and regress: use `--dry-run` for selectors, `--repeat 3` to compare verdicts, and `--trace` / `--live` / `--video` for evidence. See the [guide](https://github.com/newStu/fast-smoke/blob/main/docs/guide.en.md) for the full command list.

See the [guide](https://github.com/newStu/fast-smoke/blob/main/docs/guide.en.md) for report details and failure triage.

### For AI

**Install the skill (automatic on install)**: the `npm i -D fast-smoke` postinstall detects the project's client footprint — `.claude/` gets the full skills (`smoke-flow` for execution & contract plus `smoke-case` for case design), while `AGENTS.md` / `.cursor/` / Copilot / `GEMINI.md` get pointer blocks; manage manually with `npx smoke-skill`.

**Scenario probe (cold-start for flow writing)**: `npx smoke-probe --url <page>` read-only scans the page into a testable-scenario list (14 patterns + selector suggestions + recipes materialized into step-library nodes); probe conclusions are **suggestions** — medium / low confidence must be verified with `--dry-run` first.

**Connect MCP (optional, recommended)**: `claude mcp add smoke -- node node_modules/fast-smoke/dist/bin/mcp.cjs --cwd <project-root>`; other clients register the same command in their `mcpServers` config. Eight tools:

| Tool | What it does |
| --- | --- |
| `smoke_list_flows` / `smoke_dry_run` | List the project's flows (read-only) / find without dispatching for a fast selector check |
| `smoke_run_flow` | Run a flow, returns a handle (launches a browser, writes artifacts) |
| `smoke_wait_flow` | Wait for completion; returns delta events + report summary |
| `smoke_read_report` / `smoke_read_events` | Read the report / event stream (read-only) |
| `smoke_feature_report` | Aggregate multiple flows into a feature report |
| `smoke_probe` | Scenario probe (url / flow, exactly one), the cold-start entry point |

Concurrency: different flows can run at the same time (take each handle, then `smoke_wait_flow` each); the same flow cannot run concurrently — MCP rejects it, and parallel CLI runs overwrite the same artifacts (isolate with `--report-name` / `--out-dir`).

### Docs

- [Guide](https://github.com/newStu/fast-smoke/blob/main/docs/guide.en.md) · [中文](https://github.com/newStu/fast-smoke/blob/main/docs/guide.md) — install & setup, full ops reference, artifact layout, step library, remote line, aggregate reports, MCP, pitfalls, the QA-hours ledger
- [Contracts](https://github.com/newStu/fast-smoke/blob/main/docs/contracts.en.md) · [中文](https://github.com/newStu/fast-smoke/blob/main/docs/contracts.md) — flow v1, run modes (batch / dry-run / live / stall), live control channel, outputs & events, security
- [Determinism](https://github.com/newStu/fast-smoke/blob/main/docs/advanced-determinism.en.md) · [中文](https://github.com/newStu/fast-smoke/blob/main/docs/advanced-determinism.md) — race control, fake clock, throttling, performance & transition budgets
- [Adapters](https://github.com/newStu/fast-smoke/blob/main/docs/adapters.en.md) · [中文](https://github.com/newStu/fast-smoke/blob/main/docs/adapters.md) — `defineAdapter` contract, static / Electron / dev-server setup, testbed
- [Development](https://github.com/newStu/fast-smoke/blob/main/docs/development.en.md) · [中文](https://github.com/newStu/fast-smoke/blob/main/docs/development.md) — source layout, build pipeline (TS → dist), tests, release

### Scope & License

Smoke checks, critical-path regression, UI change acceptance — **not** a replacement for unit tests or full E2E suites. [MIT](LICENSE)
