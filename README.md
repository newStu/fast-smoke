# smoke-runner — 通用冒烟流程 Runner 公共核

> 方案：[tools/docs/处理中/通用冒烟流程Runner方案.md](../docs/处理中/通用冒烟流程Runner方案.md)（P1 公共核已落地；P2a/P2b/P3/P4 未做）。
> 反向依赖：公共核零项目知识，各项目自带 `scripts/smoke-adapter.cjs` 引入本核；不建 workspace、不装 `file:` 依赖。

## 用法

```bash
# 跑一份 flow（事件流 JSONL 写 stdout，摘要写 stderr；报告/截图/事件流落 <cwd>/smoke-out/）
node ../smoke-runner/bin/run.cjs --adapter scripts/smoke-adapter.cjs scripts/flows/<name>.json

# 其他开关（P1 已实现）
#   --keep        跑完保留浏览器 / Electron 进程供人工排查（不 close、不清临时目录；进程常驻，Ctrl+C 结束）
#   --repeat N    连跑 N 遍（每遍完整重启环境，只比结论 pass/failedStep/exitCode）
# 占位未实现（P2b）：--dry-run / --live / --trace（当前报「未实现」退出 1）

# 自测（node --test，含 testbed 真实 Edge 回归）
cd tools/smoke-runner && npm test
```

退出码：`0` pass / `1` 功能失败或 flow 校验失败 / `2` 环境起不来（`env: true`，含适配器 launch 失败、setup 失败）。

程序化入口：`require('./tools/smoke-runner/src/export.cjs')` 导出 `defineAdapter` / `runFlow(flow, { adapter, ... })` / `validateFlow` / 报告纯函数。

## 落点与文件地图

| 文件 | 职责 |
| --- | --- |
| `bin/run.cjs` | CLI：`--adapter` / `--keep` / `--repeat N`；`--dry-run` / `--live` / `--trace` 占位报未实现 |
| `src/export.cjs` | 公共核程序化出口 |
| `src/flowSchema.cjs` | flow / op 定义与校验（纯函数）：未知 op/字段、类型枚举、`${var}` 引用、evaluate js 只编译不执行 |
| `src/engine.cjs` | 流程解释器：逐 op 分发 → executor；事件流 JSONL + step-waiting 心跳 + page-error 重试 1 次 + 诊断包 + repeat 汇总 |
| `src/executor.cjs` | 执行器抽象面方法清单 + `defineAdapter` 适配器契约 |
| `src/executors/playwright.cjs` | 执行内核实现 #1：op → Playwright API；`smoke-text` / `smoke-text-contains` 自定义选择器引擎；网络 / console 捕获；diagnostics |
| `src/report.cjs` | 报告 `smoke-report` v1 组装、退出码映射、repeat 汇总、落盘（纯函数 + 写文件） |
| `src/constants.cjs` | 默认超时 / 心跳 / 重试间隔 / 诊断条数单源 |
| `src/lib/textSelector.cjs` | `text=` / `text*=` 匹配纯函数（trim + 空白折叠 + 大小写敏感；可见；后代数最少） |
| `src/lib/targetSelector.cjs` | target → Playwright 选择器翻译（`text=` → `smoke-text=`，payload encodeURIComponent） |
| `src/lib/network.cjs` | URL query 值打码、请求去重汇总、urlPattern（子串 / `/pattern/flags` 正则）匹配计数 |
| `src/lib/vars.cjs` | `${var}` 插值、evaluate js 编译分类与表达式包装 |
| `src/lib/navigation.cjs` | goto URL 解析（`flow.baseUrl` > launch `baseUrl` > adapter `baseUrl`） |
| `src/testbed/` | 内部适配器 + 埋坑 fixture 页 + `flows/*.json` 回归面 |
| `test/*.test.cjs` | `node --test`：schema / 选择器 / 网络 / 报告 / engine 假 executor / testbed 真 Edge / CLI |

第三方依赖仅 `playwright-core` 一个，`package.json` 钉精确版本 `1.65.1`（与 `tools/mycompany` 的 `^1.49.0` 对齐，升级两侧同批升；升级先跑 `npm test` 全套）。

## 适配器契约（项目侧）

```js
// scripts/smoke-adapter.cjs
const { defineAdapter } = require('../../smoke-runner/src/executor.cjs')
module.exports = defineAdapter({
  name: 'my-project',                       // flow.target 若写必须等于它
  baseUrl: 'http://127.0.0.1:2815',         // 可选默认入口
  async preflight() { return [{ check, ok, hint }] },  // P1 不调用（P2a 做 envChecks）
  async launch({ flow, keep, mode }) {      // 起浏览器 / Electron，返回已连的 Playwright page
    return { page, close: async () => {}, baseUrl }   // baseUrl 可覆盖 adapter.baseUrl；close 杀整树 + 清临时目录
  },
  async castLocale(page, locale) {},        // 可选；flow 写 locale 但适配器没实现 → 校验期报错
})
```

`launch` 负责起进程；executor 拿到 `page` 后只走 Playwright page API。`--keep` 时 engine 不调 `close()`（repeat 只有最后一遍保留进程）。

## flow 文件（契约 v1）与 op 清单

顶层：`kind:'smoke-flow'`、`version:1`、`name`（安全文件名）、`target?`、`locale?`、`baseUrl?`、`viewport?`、`stopOnFailure?`（默认 true）、`waitTimeout?`（默认 10000）、`setup?[]`、`steps[]`（非空）。

op 清单同方案「op 原语（V1 清单）」。P1 实现期钉死的细节（完整说明见方案「实现记录（P1）」）：
- 目标类 op 支持 `index`（0 起始，`locator.nth`）；`click.offset = { x, y }`；`scroll` 用 `to: top|bottom`（置 `scrollTop`）或 `x/y`（hover 后 `mouse.wheel`）；`selectOption.optionTarget` 默认 `[role="option"]`，按归一化文本（trim + 折叠空白 + 大小写敏感）精确匹配可见选项。
- `assert` 是即时断言（不等）：`exists` / `hidden` / `text` / `contains` / `count` 至少其一；`text` / `contains` 只接受唯一可见匹配，否则报 `assert-mismatch`（`expected` / `actual` 进事件与报告）。
- `evaluate.js` 支持函数字面量 / IIFE / 表达式 / 语句体；校验期用 `new Function` 只编译不执行（`${var}` 占位先替换）；表达式求值为函数时自动调用；返回值 `save` 进流程变量；detail 截断 200 字符。
- `${var}` 插值字段：`url` / `path` / `target` / `value` / `label` / `js` / `name` / `message`；引用必须由前面的 `evaluate.save` 定义（setup 在 steps 之前）。
- `request.urlPattern`：`/pattern/flags`（flags ∈ `dgimsuvy`）按正则，其余按子串；`status` 指定时等响应状态，未指定时 in-flight 也算。
- P1 未实现：`mock`（schema 通过，运行报 `not-implemented`）；`--dry-run` / `--live` / `--trace`；非 batch 模式。

选择器：CSS 直传；`text=xxx` 精确、`text*=xxx` 包含（自定义选择器引擎，仍走 Playwright strict / auto-wait / actionability）。

## 输出（默认 `<cwd>/smoke-out/`，`tools/smoke-runner/.gitignore` 已忽略）

```
smoke-out/<name>.json              # smoke-report v1
smoke-out/<name>.live.jsonl        # 事件流 JSONL（与 stdout 镜像）
smoke-out/<name>/final.png         # 终态全页截图（无论 pass/fail）
smoke-out/<name>/fail-step<N>.png  # 失败步时刻截图（N = 报告 steps[].index，0 起始）
smoke-out/<name>/<shot>.png        # screenshot op
```

报告字段见方案「报告契约」；P1 追加字段：失败步带 `reason` / `retried?` / `expected?` / `actual?` / `snapshot`，每步带 `phase: 'setup'|'steps'`；repeat 时附 `repeat: { count, consistent, runs[], steps[{index,op,minMs,maxMs}] }`（顶层主体取第一遍，`durationMs` 为各遍之和）；launch 失败报告 `envChecks` 放 `adapter.launch (<name>)` 失败项。

事件（`{ kind:'smoke-event', version:1, flow, ts, type, ... }`，`ts` 为 epoch ms；repeat 时每条带 `run`）：`started` / `step-start` / `step-waiting` / `step-ok` / `step-fail` / `console-error` / `request`（仅 5xx 或失败请求）/ `done`。步骤事件带 `stepIndex` / `totalSteps` / `op`（另带 `phase`、`target`），环境事件不带。

## 安全与脱敏

- flow 文件按代码对待（`evaluate` 可执行任意页面 JS）；跑外来 flow 前先读。
- 报告与事件里 URL query 值一律打码为 `***`（保留 path / 参数名 / hash）；console 文本内嵌 URL 同规则。
- 浏览器实例与临时 profile / 资料根归适配器 `launch` / `close` 管理，用完即杀（`--keep` 除外）。

## testbed（自测面）

`src/testbed/adapter.cjs` 起临时 http + `fixture.html`，`chromium.launch({ channel: 'msedge', headless: true })`（`SMOKE_RUNNER_CHANNEL` 可覆盖 channel）；`npm test` 里跑 10 份回归 flow：`basic-pass`（auto-wait / 隐藏同名 / 双实例 / 重挂载 / 假下拉 / 输入键盘 / 悬停 / 滚动 / 网络 / 变量插值 / 截图）、`smoke-pass`（repeat / CLI）、`select-option`、`console-error`、`fail-ambiguous`、`fail-not-found`、`fail-assert`、`fail-request`、`fail-page-error`、`setup-fail`。它只验共享引擎 + 执行器映射；适配器层能力（Electron 握手 / 真应用启动 / preflight）留给 P2a/P3 真环境。

## 已知边界（P1 范围）

- 未做 P2a/P2b/P3/P4：agent-console / learning-hub 适配器、preflight envChecks、live 控制通道、trace.zip、mock 拦截、dry-run 三档、locale 锁、`smoke-flow` skill、根文档回写。
- `--keep` 下 CLI 进程会随 Playwright 子进程常驻，按 Ctrl+C 结束。
