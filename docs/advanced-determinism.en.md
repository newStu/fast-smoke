# Determinism

[简体中文](advanced-determinism.md) · English

Start with the [README](../README.en.md); the full op reference and field details are in the [guide](guide.en.md), complete field contracts in [contracts](contracts.en.md). This page covers one topic only: **making UI smoke verdicts reproducible** — the four determinism families: races, time, network, and load budgets.

## Race control (mock hold / sequence / responseOrder)

**What problem it solves**: unpredictable API timing is the biggest source of UI smoke flakiness — requests arriving late, concurrent completions in random order, auto-retries colliding with a fixed mock. Three tools cover three cases:

- **`mock` `hold` + `mockRelease`** (suspend & release): hold a request midway (the route neither fulfills nor aborts), leaving the page in its "processing" state while the flow continues; `mockRelease` then releases it on demand — deterministic reproduction of loading / race windows, no more guessing with sleep.
- **`mock` `sequence` / `failTimes`** (branch per hit): `sequence` takes responses in hit order, reusing the last entry beyond the end; `failTimes: K` fails the first K hits, then applies this mock's `fulfill` config — the precondition for testing auto-retry flows.
- **`responseOrder`** (concurrent out-of-order completion assertion, an expectedChecks op): coexists with `order` as two different semantics — `order` checks **data-dependency order** (B starts only after A's response completes); `responseOrder` checks the **race**: two requests in flight simultaneously (overlapping) and the later one finishing first.

**How to write it**:

```json
{ "op": "mock", "urlPattern": "/api/submit", "action": "hold", "id": "submit" },
{ "op": "click", "target": "text=Submit" },
{ "op": "assert", "target": "text=Processing…" },
{ "op": "mockRelease", "id": "submit", "status": 200, "json": { "ok": true } }
```

```json
{ "op": "mock", "urlPattern": "/api/list", "action": "fulfill",
  "sequence": [
    { "action": "fulfill", "status": 500 },
    { "action": "fulfill", "json": { "items": [] } }
  ] }
```

```json
{ "op": "responseOrder", "first": { "urlPattern": "/api/save" }, "second": { "urlPattern": "/api/refresh" } }
```

Contract notes (see the flow v1 section of [contracts](contracts.en.md)):

- `hold` cannot carry json / bodyFile / status / delayMs / sequence / failTimes (the response is decided by the release step); it combines with the `method` / `occurrence` / `headers` / `query` matching facets (e.g. hold only the Nth hit).
- `mockRelease` with response fields fabricates the response (same semantics as fulfill), without them it passes through to the real backend; no held request fails with `no-held-request`. Unreleased holds at flow end are all released to the real backend (to prevent a hung process) and the report entry is marked `released: false`; `request` / `order` assertions wait for held requests to be released before judging, never counting in-flight as failure.
- `sequence` is mutually exclusive with `failTimes` / `json` / `bodyFile` (each sequence entry carries its own headers and body).
- `responseOrder` `expect` token whitelist: `first-starts-before-second` / `second-finishes-before-first` / `second-starts-before-first-finishes` (overlapping in flight); by default all three are checked (full "overlapping and out-of-order completion" semantics). Two requests fired in the same tick can swap arrival order at sub-millisecond scale — avoid the start-order token there or use the other two.

**Verdicts and report**: a `responseOrder` violation fails with reason `response-order-violation`, `actual` carrying both anchors' `seq` / `ts` / `finishedAt` plus the actual request sequence. The HTML report's "network assertions" section shows the mock summary with rules and hit counts; held entries get "held → released" / "not released" badges on the expandable timeline, and duplicate requests / error retries are annotated directly (`重复 第n次` / `重试 第n次` + top-level counts).

## Fake clock (five clock* ops + top-level clock.install)

**What problem it solves**: polling refreshes, countdowns, timeout hints — real waiting is either slow or irreproducible. The fake clock takes over the page's time sources and advances them from the flow.

**How to write it**:

```json
{ "kind": "smoke-flow", "version": 1, "name": "poll-refresh",
  "clock": { "install": true },
  "steps": [
    { "op": "goto", "path": "/dashboard" },
    { "op": "clockRunFor", "ms": 8100 },
    { "op": "assert", "target": "text=Refreshed" }
  ] }
```

- Top-level `clock: { install: true, time? }` installs after executor creation, before steps (dry-run does not install); mid-run installs use `{ "op": "clockInstall", "time?" }`.
- The five ops: `clockFastForward { ms }` (jump a time window — **due timers fire at most once per call**, a setInterval advances one tick) / `clockRunFor { ms }` (advance and fire callbacks along the way — use this for tick-by-tick polling) / `clockPauseAt { time }` (pin to a moment and pause; **cannot rewind**) / `clockResume`.
- Control scope inherits Playwright: `Date` / `Temporal.Now` / `setTimeout` / `setInterval` / `requestAnimationFrame` / `performance`.

**Verdicts and report** (caveats under "Fake clock" in [contracts](contracts.en.md)):

- After install, while unpaused, the clock flows with real time (page behaviour matches real timing); for exact tick-by-tick control use `clockRunFor`, or freeze first with `clockPauseAt`.
- Leave headroom when crossing tick boundaries with runFor / fastForward (e.g. an 8000ms interval, advance 8100): a boundary landing exactly on the window edge occasionally fails to fire.
- **Contract note: the `sleep` op is always real time** (a driver-side wait, not owned by the controlled clock).
- Combined with `perf` / `transition`, `performance.now` is taken over and metrics distort — the report marks `clockDistorted: true` (metrics still shown; budget verdicts advisory / skipped).
- Works on Electron (Chromium): installing after app startup does not break the boot rhythm and UI interactions behave normally under the controlled clock; install after boot completes or only within controlled segments.

## Network throttling (top-level throttle)

**What problem it solves**: performance and error-state conclusions are meaningless without a network / CPU profile; true offline tests the fallback path, and weak network can be tested without real traffic.

**How to write it** (flow level, sibling of `perf`):

```json
"throttle": { "profile": "slow-3g", "cpu": 4 }
```

- The string shorthand `"slow-3g"` equals `{ "profile": "slow-3g" }`.
- Built-in profiles (aligned with Chrome DevTools presets): `slow-3g` (400ms RTT / 51200 B/s up & down), `fast-3g` (150ms RTT / 200000 B/s down / 93750 B/s up), `offline` (true offline — pair with mock / error-state scenarios).
- Custom `{ download, upload, latency }` (bytes/sec, milliseconds, positive) is **mutually exclusive** with `profile` (writing both fails validation); `cpu` (positive slowdown factor, e.g. 4 = 4×) stacks on top.

**Verdicts and report** (see "Load performance" in [contracts](contracts.en.md)):

- Mechanism: applied via CDP `Network.emulateNetworkConditions` + `Emulation.setCPUThrottlingRate` before the first goto, persisting across navigations (Chromium lines only); app failures surface at the first goto step as `throttle-failed` — never silently running unthrottled.
- It acts on the real network layer — mock `route.fulfill` bypasses the network and is unaffected (weak network + mock compose); `--dry-run` ignores it.
- The report top level carries the throttle signature when declared: `throttle: { profile?, offline?, latency?, download?, upload?, cpu? }` (absent when undeclared, legacy reports unchanged) — performance numbers without the profile are meaningless.

## Performance & transition budgets (top-level perf + transition op)

**What problem it solves**: load and transition speed without assertions is just display — `perf` turns load metrics into budget assertions; SPA route switches have no navigation entry, so `perf` cannot cover soft navigations / dialogs / tab switches — the `transition` op fills that gap.

**How to write it**:

```json
"perf": {
  "budget": { "ttfbMs": 500, "fcpMs": 1500, "loadMs": 3000, "lcpMs": 2500, "resourceCount": 80, "transferKB": 2048, "cls": 0.1, "inpMs": 200 },
  "slowestTopN": 5
}
```

```json
{ "op": "transition", "target": "text=Settings", "settle": { "quietMs": 500, "selector": ".settings-panel" }, "budget": { "settleMs": 2000 } }
```

- `perf: true` (or `{}`) collects without asserting; `budget` keys are whitelisted (`ttfbMs / fcpMs / dclMs / loadMs / lcpMs / resourceCount / transferKB` navigation-level, plus `cls / inpMs` interaction-level), unknown keys rejected; `slowestTopN` affects display only.
- `transition`'s `settle` is required with **at least one** of `quietMs` (network + DOM double quiet window) / `selector` (settle anchor); `budget` accepts only `settleMs`.

**Verdicts and report** (see "Page load performance / Transition timing" in the [guide](guide.en.md) and [contracts](contracts.en.md)):

- Navigation-level budgets are compared per navigation; any violation fails that goto step (reason `perf-budget`, exit 1); interaction-level `cls / inpMs` are judged at flow end and fail the whole run; metrics not collected (null) are not judged — a `inpMs` budget requires real interaction steps in the flow.
- `budget.settleMs` exceeded fails that transition step (reason `transition-budget`, exit 1); a settle that never satisfies times out (`transition-settle-timeout`); the `quietMs` window itself counts into settleMs.
- **On apps with background polling `quietMs` never settles** (e.g. periodic revision / heartbeat polling) — use a `selector` anchor for settle on polling apps.
- Reports: the "load performance" section shows metric tiles + ✓/✗ budget verdicts + slowest-resource table per navigation plus an interaction sub-block; the "transition timing" section shows trigger / settleMs / settle conditions and verdicts per transition.
- `--repeat N`: both families take the cross-run **median** for display (aligned by `stepIndex`) while **budget verdicts stay per-run** — a violating run fails, per the "consistent verdicts only" rule.
- Caveats such as fake-clock distortion (`clockDistorted`) and approximate transfer sizes for cross-origin / mock-fulfilled resources (`transferKBApprox`) are under "Load performance" in [contracts](contracts.en.md).
