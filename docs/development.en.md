# Development

[简体中文](development.md) · English

For maintainers: source layout, build pipeline, tests and release.

## Distribution (TS → dist)

The source is 100% TypeScript (`.cts`, 43 modules) and is the single source of truth; the npm package ships **compiled `dist/`**:

```
src/ bin/ ──(scripts/build.cjs: copy assets + tsc -p tsconfig.build.json)──▶ dist/ (.cjs + .d.ts)
```

- `package.json`: `main: dist/src/export.cjs`, `types: types/export.d.ts`, `bin: smoke-run/init/skill → dist/bin/*`, `files: dist/ + skills/ + types/ + scripts/postinstall.cjs + docs/ + LICENSE`.
- `scripts/build.cjs`: clears `dist/`, copies non-TS assets from `bin/` and `src/` (`.json` / `.html`: testbed fixture + flows), compiles `.ts/.cts` with `tsc -p tsconfig.build.json` (`module/moduleResolution: node16`, `declaration`, `strict`, `lib: ES2022+DOM`).
- `scripts/postinstall.cjs`: silently skips when `dist/bin/install-skill.cjs` is absent (fresh source checkout / first `npm ci` in CI); otherwise installs `skills/smoke-flow/SKILL.md` into the consumer project as usual.
- `types/export.d.ts` is the hand-written public type surface; compiled `dist/**/*.d.ts` are still `any`-heavy and not yet used as the public `types`.
- Dual-location package-root resolution: `install-skill` / `mcp` / `dashboard` work from both `bin/` (source repo) and `dist/bin/` (installed package).
- The `bin/init` generated adapter template requires `fast-smoke/dist/src/…`.

## Commands

```bash
npm run build        # build dist/ (pretest runs it automatically)
npm test             # node --test --test-concurrency=10 (392+ tests: real Edge testbed + protocol + live + CLI)
npm run typecheck    # tsc -p tsconfig.json (types-test/consumer.ts type smoke)
npm pack --dry-run   # inspect the published tarball
npm run skill:sync   # one-shot skill sync after contract edits: build → npm pack → install this version's tgz per project root (--no-save) + install-skill --target claude --force to refresh installed copies (defaults to the workspace root plus sibling projects under tools/ that already have a smoke-flow skill copy; override with --roots; outdated project pins are only reported on stderr, the project's package.json is never modified; after each install the node_modules/fast-smoke version and packaged SKILL.md are verified against the package source — on same-version skips or drift it uninstalls and reinstalls once, marking stale as failure if it still mismatches)
```

CI (`.github/workflows/ci.yml`): windows-latest + Node 22, `npm ci → npm run build → npm run typecheck → npm test` (`SMOKE_RUNNER_CHANNEL=msedge`).

## Source layout

| Path | Responsibility |
| --- | --- |
| `bin/run.cts` | CLI entry: `--adapter` / `--url` / `--steps` / `--require-steps` / `--param` / `--list-steps` / `--keep` / `--repeat` / `--dry-run` / `--live` / `--control-port` / `--trace` / `--video` / `--step-interval` / `--report` |
| `bin/init.cts` | `smoke-init` scaffolder (adapter template / demo / package script / .gitignore / skill) |
| `bin/install-skill.cts` | `smoke-skill` installer (called by postinstall; detects targets from project footprint: full skill in `.claude`, pointer blocks in AGENTS.md / Cursor / Copilot / Gemini, plus `--target` · `--skills-dir` · `--print`) |
| `bin/skill-sync.cts` | `npm run skill:sync` one-shot sync (build → pack → install tgz per project root + `--force` reinstall of the skill copy; root-list / pin-parsing / post-install verification pure functions live in `src/lib/skillSync.cts`) |
| `bin/feature.cts` / `bin/dashboard.cts` | Feature report / dashboard aggregator CLIs |
| `bin/mcp.cts` | MCP stdio server entry |
| `src/export.cts` | Public programmatic API |
| `src/flowSchema.cts` | Flow / op definitions and validation (`OP_DEFS` / `validateFlow` / `validateSingleOp`) |
| `src/engine.cts` + `src/engine/*` | Interpreter barrel + 9 modules: util / eventWriter / dispatch / diagnostics / stallMonitor / dryRunDispatch / executeStep / envReport / runFlow |
| `src/executor.cts` | Executor abstraction + `defineAdapter` contract |
| `src/executors/playwright.cts` + `src/executors/playwright/*` | Playwright kernel assembly shell + ten modules: shared (runtime ctx + frame scope) / selectorEngine (text= engines) / networkState (listeners & traffic capture) / mock (hold / release) / netAssert (assertion ops) / perfBridge (throttle / perf / transition) / diagnostics (screenshot settle / probe bundle) / actions (basic interactions) / control (goto / fake clock / init scripts) / capabilities (download / tabs / drag / clipboard / dialog / stream); modules collaborate only via rt |
| `src/live.cts` | Live control server (127.0.0.1 + Host check + `x-smoke-token`) |
| `src/report.cts` | `smoke-report` v1 assembly, exit codes, repeat summary, persistence |
| `src/errors.cts` / `src/constants.cts` | Error types & classification / single-source thresholds |
| `src/remoteAdapter.cts` | Built-in remote adapter (`--url` line) |
| `src/mcp/{protocol,paths,shared,args,readTools,execTools,tools,reportServer}.cts` | MCP protocol / path-safety helpers / shared constants & helpers / common arg validation & CLI assembly / read tools / exec & wait tools / tool catalog barrel / local report server (split by feature) |
| `src/lib/*` | Pure helpers: textSelector / targetSelector / network / vars / stepLibrary / dryRun / navigation / ffmpeg / processTree / reportHtml / reportFile / featureHtml / dashboardHtml |
| `src/testbed/` | Self-test adapter + `fixture.html` + 18 regression flows |
| `test/*.test.cjs` | node --test suite (not published); real-Edge testbed regressions split into four topic shards (`testbed.core/feature/net/report`) for file-level parallelism; CLI tests run via the in-process harness (only exit-code full chain / watchdog / MCP stdio / init CLI keep real spawn); long-tail remote-line cases live in dedicated files for file-level parallelism; shared helpers in `test-support/` |
| `test-support/` | Shared test code (node --test treats only js under `test/` as test files); `cliHarness.cjs` calls bin `main(argv)` in-process while capturing stdout/stderr and enables the testbed pool (restores env right after require so real spawned children do not inherit pooling; one `after()` disposes it); testbed shards enable the pool through `testbedHelper.cjs` (`SMOKE_RUNNER_TESTBED_POOL=1` + one `after()` teardown — pooled-browser pipes keep the event loop alive, so the process needs an explicit dispose to exit) |
| `scripts/build.cjs` / `scripts/postinstall.cjs` / `scripts/mcp-smoke.cjs` | Build / postinstall wrapper / MCP end-to-end check script |
| `docs/` | This documentation set (bilingual) |

Only dependency: `playwright-core@1.65.1` (pinned); `typescript` / `@types/node` are devDependencies.

## Extending & maintaining

- **Adding an op**: `src/flowSchema.cts` (`OP_DEFS` + `validateOp`) → `src/executors/playwright/*.cts` (land in the matching submodule by responsibility; a new op group goes into a new file, wired up in `createPlaywrightExecutor`) → `src/engine/dispatch.cts` (dispatch) → update the op table in [Contracts](contracts.en.md) and tests.
- **After changing source**: `npm test` (pretest builds) → sync the standalone release repo → `npm version patch && npm publish`.
- **After changing skill contracts / recipes**: `npm run skill:sync` syncs the package-source build and every installed copy (including `references/`) in one shot — no more manual per-project `install-skill --force`.
- **Every new capability must land in the skill's scenario layer, not just the contract fields**: shipping a capability ≠ users can write flows with it. Whenever a capability lands (new op / new op fields / new assertion surface / new top-level field), besides adding the field rows to `references/flow-contract.md` (or the relevant contract page such as `network-assertion.md`), add a "when to use it and how to orchestrate it" recipe entry to `references/recipes.md` (e.g. race-condition suspension → hold / release / occurrence, deterministic polling advancement → clock, pre-navigation stubbing → initScripts, out-of-order completion assertions → responseOrder vs order), then run `npm run skill:sync` to sync installed copies. Updating only the field tables without writing the scenarios counts as a process bug — the deliverable is not done.
- **Adding docs**: keep both languages in sync (`docs/xxx.md` + `docs/xxx.en.md`) and add the link to the README docs table.
- **Windows**: process-tree cleanup uses `src/lib/processTree.cts` (`taskkill /T /F`); tests use real Edge (`msedge`).
