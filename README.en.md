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

## Why fast-smoke

- **If you can write JSON, you can write a test** — declarative ops like `goto / click / input / assert / mock / request`; no test framework, no code.
- **Environment failure ≠ feature failure** — tri-state exit codes: `0` pass / `1` feature failure / `2` environment not ready (`envChecks` tells you what to fix).
- **AI stays out of the execution loop** — the model only writes/edits flows and inspects the final screenshot; waiting, retries and DOM summaries happen on the machine. Re-runs cost 0 tokens.
- **Failure context is captured automatically** — failing-step screenshot + visible DOM summary + request tail + console errors; `--live` pauses in place and lets you probe with ad-hoc ops; `--trace` records a replayable trace.
- **Works on real environments** — static sites, Electron, dev servers via adapters; no source? Point `--url` at a test environment, reuse login with `--storage-state`.
- **One dependency** — only `playwright-core`, driving your local Edge / Chrome with no browser download.

> "fast" is measured against AI-operates-browser / AI-writes-scripts loops: the execution loop is out of the model, re-runs cost 0 tokens, pure UI actions ≈1.4s — **not** that it is faster than the Playwright engine itself.

## Quick Start

Requirements: Node ≥ 18 (22 LTS recommended) + Edge installed (on macOS set `SMOKE_RUNNER_CHANNEL=chrome` to use Chrome).

```bash
# 1. Install (postinstall drops the smoke-flow skill into .claude/skills/smoke-flow/SKILL.md)
npm i -D fast-smoke

# 2. Scaffold the adapter / sample flow (auto-detects a static site; falls back to a demo page)
npx smoke-init

# 3. Run your first flow — expect PASS exit=0
npm run smoke -- scripts/flows/smoke-app.json --report
```

Artifacts land in `smoke-out/` (gitignored): report JSON, `<name>.report.html`, `final.png`, event stream `.live.jsonl`.

**No source, only a deployed test environment?** Drop a flow in any empty directory and use the remote line:

```bash
node node_modules/fast-smoke/dist/bin/run.cjs --url https://test-env.example.com scripts/flows/login.json --report
```

## Writing a flow

```json
{
  "kind": "smoke-flow",
  "version": 1,
  "name": "login",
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

Common ops: `goto` · `click` · `input` · `key` · `selectOption` · `upload` · `assert` · `wait` · `waitGone` · `scroll` · `evaluate` · `request` · `mock` · `screenshot` · `sleep` · `log`

Selector priority: `text=Button label` → `data-testid` → stable CSS class.

## Common Commands

| Command | What it does |
| --- | --- |
| `npm run smoke -- scripts/flows/<name>.json` | Normal run (batch) |
| `... --dry-run` | Find targets without dispatching — fast selector check while writing flows |
| `... --report` | Self-contained HTML report `smoke-out/<name>.report.html` |
| `... --repeat 3` | Run 3 times and compare verdicts (flakiness check) |
| `... --trace` | Write `trace.zip` (replay with `npx playwright show-trace`) |
| `... --live` | Interactive mode: pause on stall, `state` / inject `op` / `resume` |
| `... --video --step-interval 800` | Record `video.webm` |
| `node node_modules/fast-smoke/dist/bin/feature.cjs <feature>.feature.json` | Aggregate multiple flows into a feature report |
| `node node_modules/fast-smoke/dist/bin/dashboard.cjs` | Aggregate all project smoke-outs into a dashboard |

## Reading failures

- **Exit code `2` (environment)** — follow each `hint` in `envChecks[]`; do not edit the flow.
- **Exit code `1` (feature failure)** — inspect `step-fail` and `fail-step<N>.png`; a wrong selector means fix the flow, wrong page behaviour is a feature bug.
- **Stuck** — `--live` pauses automatically on stall with a screenshot; probe with ad-hoc ops, then `resume`.

## For AI

- Bundled `smoke-flow` skill (installed to `.claude/skills/smoke-flow/SKILL.md` on install)
- Built-in MCP stdio server: `claude mcp add smoke -- node node_modules/fast-smoke/dist/bin/mcp.cjs --cwd <project-root>`
- Step library `scripts/steps/*.steps.json`: developers publish reusable nodes; flows just write `{ "use": "step-name" }`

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
