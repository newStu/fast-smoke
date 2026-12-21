# Contracts

[简体中文](contracts.md) · English

Flow v1, run modes, live control channel, outputs and security boundaries.

## Flow file (contract v1)

Top-level fields: `kind:'smoke-flow'`, `version:1`, `name` (safe filename `[A-Za-z0-9][A-Za-z0-9._-]*`), `target?`, `locale?`, `baseUrl?`, `viewport?`, `stopOnFailure?` (default true), `waitTimeout?` (default 10000), `stallAfter?` (default 20000), `settledQuiet?` (default 2000), `stepInterval?` (min pause after each step, default 0; CLI `--step-interval` wins), `expected?` / `expectedChecks?`, `trace?` (boolean), `setup?[]`, `steps[]` (non-empty).

- **Expected result**: `expected` is human-readable (may be vague); `expectedChecks` is an array of read-only ops — `assert` (`exists/hidden/text/contains/count`), `evaluate` (predicate must not throw), `request` (API check). Same field rules as steps; `${var}` interpolation supported. Run order: setup → steps → expectedChecks (`phase:'expected'`, counted in `steps[]` and `failedStep`); `pass:true` requires all to pass. `expected` alone is valid (informational only).
- Target ops accept `index` (0-based, `locator.nth`); `click.offset={x,y}`; `scroll` takes `to: top|bottom` or `x/y`; `selectOption.optionTarget` defaults to `[role="option"]`.
- `assert` is immediate: at least one of `exists / hidden / text / contains / count`; `text/contains` require a unique visible match; failure is `assert-mismatch` (with expected / actual).
- `evaluate.js` accepts function literal / IIFE / expression / statements; function results are invoked automatically; `save` stores the value; detail truncated to 200 chars; skipped in dry-run with placeholder `<dry-run>`.
- `${var}` interpolation fields: `url / path / target / value / label / js / name / message` (plus upload `files` array); refs must be defined by an earlier `evaluate.save` or step-library param.
- `request.urlPattern`: `/pattern/flags` is a regex, anything else is a substring; with `status`, waits for the response status, otherwise in-flight counts; timeout → `request-missing` with `requestsTail`.
- `mock`: `urlPattern` as in request; `abort` / `fulfill` (default status 200; `json` or `bodyFile` relative to cwd, mutually exclusive); stackable; `clear:true` unregisters routes for that pattern; mocked responses are still captured (abort records 0); dry-run skips the whole op.
- Selectors: raw CSS passes through; `text=xxx` exact and `text*=xxx` contains use custom engines (`smoke-text` / `smoke-text-contains`) while still honouring Playwright strict / auto-wait / actionability.
- Validation rejects: unknown op / unknown field / missing required field / wrong type / undefined `${var}` / evaluate syntax error.

## Run modes

- **batch (default)**: full run + report + event stream `smoke-out/<name>.live.jsonl`; `page-error` retried once; failures attach `fail-step<N>.png` + diagnostics snapshot; ends with `final.png`.
- **dry-run**: no dispatch / no page JS / no mock registration; read-only ops run normally. Dispatch ops report `would <op>: found N (visible|hidden)` / `pending (loading|cascade): ... 0 matches` / `would <op>: 0 matches (suspect) for <target>` (failure `selector-suspect`); targetless dispatch reports `skipped (dry-run)`. Report has `mode:'dry-run'` + `pending[]`; `pass` only means selectors were valid.
- **live**: control channel (below); stall pauses in place; step-fail pauses by default; stop takes effect immediately (`stopped:true`, exit 1); mutually exclusive with `--repeat` / `--dry-run`.
- **stall (batch/live)**: no progress for `stallAfter` during a step (no network activity, no DOM childList/characterData mutation, same URL) → `stalled` event + `stall-step<N>.png` + snapshot; batch records it in `stalled[]` without aborting, live pauses.
- **trace**: `flow.trace:true` or `--trace` → `smoke-out/<name>/trace.zip`.

### Live control channel (`--live` only)

- Binds `127.0.0.1` only; port `--control-port` (0 random) or scans from 39800; random token in header `x-smoke-token` (never query); requires local `Host` (`127.0.0.1` / `localhost` / `[::1]`).
- `POST /command` only, body `{ "command": "state" | "op" | "pause" | "resume" | "stop", "op"?: {...} }`.
- `state` → `{ok, command:'state', state:{...snapshot, flow, mode, paused, stalled, aborted, stepRunning, pendingOps, currentStep, totalSteps, currentOp, phase}}` (also saves `state-<n>.png`).
- `op` → validated → queued, executed at step boundary (immediately when paused / stalled); never written back to the flow.
- `pause` / `resume` apply at step boundaries; `stop` applies immediately.
- Every command result is returned as JSON and mirrored into the event stream as `{type:'control', id, command, ok, result}`; token never appears in reports / events / query.
- CLI prints on stderr when live is ready: `[smoke-run] live control ready: http://127.0.0.1:<port>/command token=<token> header=x-smoke-token`.

## Outputs (default `<cwd>/smoke-out/`)

```
smoke-out/<name>.json              # smoke-report v1
smoke-out/<name>.report.html       # --report: self-contained HTML report
smoke-out/<name>.feature.html      # bin/feature.cjs: feature report (5 sections)
smoke-out/<name>.live.jsonl        # event stream JSONL (mirrors stdout)
smoke-out/<name>/final.png         # final full-page screenshot (pass or fail)
smoke-out/<name>/fail-step<N>.png  # failing step screenshot (N = steps[].index, 0-based)
smoke-out/<name>/stall-step<N>.png # stall screenshot
smoke-out/<name>/state-<n>.png     # live state screenshot
smoke-out/<name>/<shot>.png        # screenshot op
smoke-out/<name>/trace.zip         # --trace / flow.trace
smoke-out/<name>/video.webm        # --video (browser adapters)
```

**Report fields**: `kind / version / flow / target / pass / env / mode / envChecks / failedStep / steps / network / consoleErrors / screenshots / trace / video / durationMs`; plus `expected / expectedChecks` when set; failing step has `reason / retried? / expected? / actual? / snapshot`; dry-run adds `pending[]`; non-empty `stalled[]`; stop adds `stopped:true`; repeat adds `repeat:{count,consistent,runs[],steps[{index,op,minMs,maxMs}]}`. Each `steps[]` item is `{index, op, ok, ms, detail, phase, retried?, dryRun?, stalled?, reason?...}` with `phase` = `setup / steps / expected`. After steps, the engine waits up to 1s for in-flight requests to settle before building the `network` summary.

**HTML report** (`--report`) verdict marks: **pass** (`✓`: all steps and expected checks satisfied) / **fail** (`✕`) / **unknown** (`?`: environment block, dry-run triage, or stopped run).

**Events** (`{ kind:'smoke-event', version:1, flow, ts, type, ... }`, `run` in repeat mode): `started` / `step-start` / `step-waiting` (heartbeat with `elapsedMs`) / `step-ok` / `step-fail` / `stalled` / `console-error` / `request` (5xx or failed only) / `control` / `done`. Step events carry `stepIndex / totalSteps / op / phase` (+ `target?`); environment events do not.

## Security & redaction

- Flow files are code (`evaluate` runs arbitrary page JS); read third-party flows before running them.
- URL query values are redacted to `***` in reports, events and embedded URLs in console text (path / param names / hash kept).
- Control channel trio: loopback-only bind + Host check + custom-header token (never in query).
- Browser instances / temp profiles / temp data roots are owned by the adapter `launch` / `close` and cleaned up (except `--keep`); adapters sweep stale same-prefix leftovers older than 24h before launch.
