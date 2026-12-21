<div align="center">

# fast-smoke

**写一份 JSON，跑一条命令，得到可信的 UI 冒烟结论。**

flow JSON 驱动的 UI 冒烟工具：声明式步骤 + 三态退出码 + 自包含 HTML 报告。
AI 只负责写 flow 和看结果，执行循环不进模型。

简体中文 · [English](https://github.com/newStu/fast-smoke/blob/main/README.en.md)

[![CI](https://github.com/newStu/fast-smoke/actions/workflows/ci.yml/badge.svg)](https://github.com/newStu/fast-smoke/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/fast-smoke.svg)](https://www.npmjs.com/package/fast-smoke)
[![license](https://img.shields.io/npm/l/fast-smoke.svg)](LICENSE)
[![node](https://img.shields.io/node/v/fast-smoke.svg)](package.json)

</div>

## 为什么是 fast-smoke

- **会写 JSON 就会写用例** —— `goto / click / input / assert / mock / request` 等声明式 op，不依赖测试框架，不写代码。
- **环境失败 ≠ 功能失败** —— 退出码三态：`0` pass / `1` 功能失败 / `2` 环境起不来（`envChecks` 逐项给修复提示）。
- **AI 不进执行循环** —— 模型只写/改 flow 与判最终截图；执行、等待、重试都在机器侧，重跑 0 token。
- **失败现场自动保存** —— 失败步截图 + 可见 DOM 摘要 + 请求尾部 + console 错误；`--live` 可现场暂停、插 op 试探；`--trace` 可回放。
- **真实环境都能跑** —— 静态站 / Electron / dev server 走适配器；没有源码时 `--url` 直连测试环境，`--storage-state` 复用登录态。
- **零重依赖** —— 唯一依赖 `playwright-core`，驱动本机 Edge / Chrome，无需下载浏览器内核。

> 「fast」的参照系是「AI 实时操作浏览器 / AI 写脚本循环」：执行循环移出模型、重跑 0 token、纯 UI 动作 ≈1.4s；**不是**比 Playwright 引擎本身更快。

## 快速开始

环境：Node ≥ 18（建议 22 LTS）+ 本机 Edge（macOS 可用 `SMOKE_RUNNER_CHANNEL=chrome` 切 Chrome）。

```bash
# 1. 安装（postinstall 自动装 smoke-flow skill 到 .claude/skills/smoke-flow/SKILL.md）
npm i -D fast-smoke

# 2. 一键铺接入样板（自动探测静态目录；探测不到则铺演示页兜底）
npx smoke-init

# 3. 跑第一条 flow —— 应看到 PASS exit=0
npm run smoke -- scripts/flows/smoke-app.json --report
```

产物落在 `smoke-out/`（已 gitignore）：报告 JSON、`<name>.report.html`、`final.png`、事件流 `.live.jsonl`。

**没有源码、只有测试环境？** 任意空目录放 flow，远程线直连：

```bash
node node_modules/fast-smoke/dist/bin/run.cjs --url https://test-env.example.com scripts/flows/login.json --report
```

## 写 flow

```json
{
  "kind": "smoke-flow",
  "version": 1,
  "name": "login",
  "expected": "输入正确账号密码后进入首页",
  "expectedChecks": [{ "op": "assert", "target": "h1", "contains": "首页" }],
  "steps": [
    { "op": "goto", "path": "/login" },
    { "op": "input", "target": "input[name=user]", "value": "alice" },
    { "op": "input", "target": "input[name=pass]", "value": "secret" },
    { "op": "click", "target": "text=登录" },
    { "op": "wait", "target": "h1" },
    { "op": "screenshot", "name": "home" }
  ]
}
```

常用 op：`goto` · `click` · `input` · `key` · `selectOption` · `upload` · `assert` · `wait` · `waitGone` · `scroll` · `evaluate` · `request` · `mock` · `screenshot` · `sleep` · `log`

选择器优先级：`text=按钮文字` → `data-testid` → 稳定 CSS class。

## 常用命令

| 命令 | 作用 |
| --- | --- |
| `npm run smoke -- scripts/flows/<name>.json` | 正式跑（batch） |
| `... --dry-run` | 只找不点：写 flow 时秒级验选择器 |
| `... --report` | 产自包含 HTML 报告 `smoke-out/<name>.report.html` |
| `... --repeat 3` | 连跑 3 遍判 flaky（验收用） |
| `... --trace` | 产 `trace.zip`（`npx playwright show-trace` 回放） |
| `... --live` | 交互模式：卡死时暂停、`state` / 插 `op` / `resume` |
| `... --video --step-interval 800` | 录过程视频 `video.webm` |
| `node node_modules/fast-smoke/dist/bin/feature.cjs <feature>.feature.json` | 多条 flow 聚合功能报告 |
| `node node_modules/fast-smoke/dist/bin/dashboard.cjs` | 聚合项目全部 smoke-out 出看板 |

## 失败怎么读

- **退出码 `2`（环境起不来）**：看报告 `envChecks[]` 的 `hint` 修环境，不要改 flow。
- **退出码 `1`（功能失败）**：看 `step-fail` 与 `fail-step<N>.png`；选择器写错改 flow，页面行为不对才是功能 bug。
- **卡死**：`--live` 交互模式，stalled 时自动暂停并截图，可临时插步骤试探后 `resume`。

## 给 AI 用

- 随包 `smoke-flow` skill（安装即装到 `.claude/skills/smoke-flow/SKILL.md`）
- 内置 MCP stdio 服务：`claude mcp add smoke -- node node_modules/fast-smoke/dist/bin/mcp.cjs --cwd <项目根>`
- 步骤库 `scripts/steps/*.steps.json`：开发提供可复用节点，flow 只写 `{ "use": "步骤名" }`

## 文档

| 文档 | 内容 |
| --- | --- |
| [使用指南](https://github.com/newStu/fast-smoke/blob/main/docs/guide.md) · [English](https://github.com/newStu/fast-smoke/blob/main/docs/guide.en.md) | 安装接入、ops 速查、步骤库、远程线、聚合报告、MCP 工具面、常见坑 |
| [契约参考](https://github.com/newStu/fast-smoke/blob/main/docs/contracts.md) · [English](https://github.com/newStu/fast-smoke/blob/main/docs/contracts.en.md) | flow v1、运行模式（batch / dry-run / live / stall）、live 控制通道、输出与事件、安全 |
| [适配器](https://github.com/newStu/fast-smoke/blob/main/docs/adapters.md) · [English](https://github.com/newStu/fast-smoke/blob/main/docs/adapters.en.md) | `defineAdapter` 契约、静态站 / Electron / dev server 接入、testbed |
| [开发与维护](https://github.com/newStu/fast-smoke/blob/main/docs/development.md) · [English](https://github.com/newStu/fast-smoke/blob/main/docs/development.en.md) | 源码结构、构建链（TS → dist）、测试、发布 |

## 适用边界

冒烟、关键路径回归、UI 改动验收；**不替代**单元测试与全量 E2E。

## License

[MIT](LICENSE)
