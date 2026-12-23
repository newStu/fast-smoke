# Adapters

[简体中文](adapters.md) · English

An adapter is the **only place project knowledge lives**: the core knows nothing about any project; `scripts/smoke-adapter.cjs` tells it how to start the environment and reach the page.

## Contract

```js
// scripts/smoke-adapter.cjs
const { defineAdapter } = require('fast-smoke/dist/src/executor.cjs')

module.exports = defineAdapter({
  name: 'my-project',                       // flow.target, when set, must match (skipped when anyTarget:true)
  anyTarget: true,                          // optional: project-agnostic adapter (remote line), flow.target free
  baseUrl: 'http://127.0.0.1:2815',         // optional default entry (launch's baseUrl wins)

  async preflight() {                       // checks run before launch; any ok:false → env:true + envChecks + exit 2
    return [{ check: 'Build output exists', ok: true, hint: '' }]
  },

  async launch({ flow, keep, mode, video, outDir }) { // start browser / Electron; return a ready Playwright page
    // with video:true, browser adapters add recordVideo:{ dir:<outDir>/video-tmp, size:viewport } to the context
    // and move the newest webm to <outDir>/video.webm after context closes; Electron adapters
    // attach attachElectronVideo({ page, outDir, electronApp }) from src/electronVideo and
    // await finalize() before electron close in close() (any failure degrades to video:null)
    return { page, close: async () => {}, baseUrl }
  },

  async castLocale(page, locale) {},        // optional; flow.locale without castLocale fails validation
})
```

- `preflight()`: called before `launch`; any `ok:false` exits 2 without starting the browser; `envChecks` carries the full list; throwing / non-array counts as one failure.
- `launch()`: owns process startup; the executor only uses the Playwright page API afterwards. `--keep` skips `close()`. `close()` must kill the whole process tree (on Windows, killing only the Electron main process leaves renderer / GPU children holding stdio pipes); the engine waits up to 15s for `close()` (`closeTimeoutMs` overrides) and only warns on stderr on timeout / error.
- Temp profiles / data roots / ports belong to the adapter and are cleaned up after use.

## Static site (`smoke-init` template)

The generated adapter serves a static directory over a temporary http server and opens the entry page in headless Edge. `ROOT` / `ENTRY` can be set via `npx smoke-init --root <dir> --entry <file>`; by default it auto-detects `index.html` under `dist/` / `build/` / `out/` / `public/` / `www/` / project root.

## Electron / dev server / login state

Rewrite `launch` per the contract (the core is agnostic):

- **Electron**: `_electron.launch({ args: [...] })` from `playwright-core` with a temp `--user-data-dir`; wait for the first window to be ready, return `page`; `close()` kills the process tree and removes temp dirs. Prefer `webContents.capturePage()` for screenshots (CDP screenshots can hang on offscreen / throttled windows).
- **Dev server**: probe port / endpoint reachability in `preflight()`; open the page with `chromium.launch({ channel: process.env.SMOKE_RUNNER_CHANNEL || 'msedge', headless: true })` in `launch()`.
- **Login state**: `newContext({ storageState })` to inject, `context.storageState({ path })` before `close()` to save (the remote adapter supports `--storage-state` / `--save-state`).

## Remote line (built-in adapter)

`src/remoteAdapter.cts`: `createRemoteAdapter({ baseUrl })`, `anyTarget: true`, headless Edge straight to the test environment with no local server; `probeReachable` is the reachability preflight (network error / 5xx → env failure). Enabled automatically by `--url <baseUrl>`.

## Programmatic entry

`require('fast-smoke/dist/src/export.cjs')` exports: `defineAdapter`, `runFlow`, `validateFlow`, `formatValidationErrors`, `createRemoteAdapter`, report helpers (`buildReport` / `exitCodeForReport` / `combineRepeatReports` / `writeReport` / `summarizeStepMs` / `describeValue`), `SmokeError` / `FlowValidationError`, `OP_DEFS` / `FLOW_KIND` / `FLOW_VERSION` / `EXECUTOR_METHODS` / `ERROR_KINDS` / `resolvePlaywrightFfmpeg`. TypeScript types ship with the package (`types/export.d.ts`).

## Testbed

`src/testbed/adapter.cts` serves a temporary http server + `fixture.html` (`?quiet=1` static mode) and launches `chromium.launch({ channel: 'msedge', headless: true })` (`SMOKE_RUNNER_CHANNEL` overrides). 18 regression flows live in `src/testbed/flows/*.json`; the live control channel is covered inline in `test/live.test.cjs`. The testbed validates the shared engine and executor mapping; adapter-layer behaviour (Electron handshake, real app launch, preflight) is validated by real project flows.
