# 契约参考（Contracts）

[简体中文](contracts.md) · [English](contracts.en.md)

flow v1、运行模式、控制通道、输出与安全边界。

## flow 文件（契约 v1）

顶层字段：`kind:'smoke-flow'`、`version:1`、`name`（安全文件名 `[A-Za-z0-9][A-Za-z0-9._-]*`）、`target?`、`locale?`、`baseUrl?`、`viewport?`、`stopOnFailure?`（默认 true）、`waitTimeout?`（默认 10000）、`stallAfter?`（默认 20000）、`settledQuiet?`（默认 2000）、`stepInterval?`（每步最小停留 ms，默认 0；CLI `--step-interval` 优先）、`expected?` / `expectedChecks?`、`trace?`（布尔）、`setup?[]`、`steps[]`（非空）。

- **用例预期结果**：`expected` 人可读预期文本（可模糊）；`expectedChecks` 只读检查 op 数组，允许 `assert`（`exists/hidden/text/contains/count`）、`evaluate`（谓词不满足 throw）、`request`（接口检查），字段与 steps 同规则，可插值前序 `${var}`。运行顺序 setup → steps → expectedChecks（`phase:'expected'`，计入 `steps[]` 与 `failedStep`）；全部通过才 `pass:true`。只写 `expected` 合法（仅说明展示）。
- 目标类 op 可选 `index`（0 起始，`locator.nth`）；`click.offset={x,y}`；`scroll` 用 `to: top|bottom` 或 `x/y`；`selectOption.optionTarget` 默认 `[role="option"]`。
- `assert` 即时断言：`exists / hidden / text / contains / count` 至少其一；`text/contains` 只接受唯一可见匹配；失败 `assert-mismatch`（带 expected / actual）。
- `evaluate.js` 支持函数字面量 / IIFE / 表达式 / 语句体；表达式求值为函数时自动调用；`save` 存变量；detail 截断 200 字符；dry-run 中跳过并置占位 `<dry-run>`。
- `${var}` 插值字段：`url / path / target / value / label / js / name / message`（upload 的 `files` 数组也可），引用必须由前面的 `evaluate.save` 或步骤库参数定义。
- `request.urlPattern`：`/pattern/flags` 正则，其余子串；`status` 指定时等响应状态，否则 in-flight 也算；超时 `request-missing` 带 `requestsTail`。
- `mock`：`urlPattern` 同 request 语义；`abort` / `fulfill`（默认 status 200；`json` 或 `bodyFile` 相对 cwd，互斥）；可叠加；`clear:true` 卸载该 `urlPattern` 的路由；mock 响应仍被网络捕获，abort 记 0；dry-run 整条跳过不注册。
- 选择器：CSS 直传；`text=xxx` 精确、`text*=xxx` 包含（自定义引擎 `smoke-text` / `smoke-text-contains`，仍走 Playwright strict / auto-wait / actionability）。
- 校验期整体拒绝：未知 op / 未知字段 / 缺必填字段 / 类型不符 / 未定义 `${var}` 引用 / evaluate 语法错。

## 运行模式

- **batch（默认）**：完整跑 + 报告 + 事件流 `smoke-out/<name>.live.jsonl`；`page-error` 重试 1 次；失败附 `fail-step<N>.png` + 诊断包 snapshot；结束截 `final.png`。
- **dry-run**：不派发事件 / 不跑 page JS / 不注册 mock；只读 op 照常。派发 op 报 `would <op>: found N (visible|hidden)` / `pending (loading|cascade): ... 0 matches` / `would <op>: 0 matches (suspect) for <target>`（失败 `selector-suspect`）；无目标派发报 `skipped (dry-run)`。报告 `mode:'dry-run'` + `pending[]`；`pass` 仅表示选择器校验通过。
- **live**：控制通道（见下）；stall 默认就地暂停等指令；step-fail 默认暂停等指令；stop 随时生效（`stopped:true`、退出 1）；与 `--repeat` / `--dry-run` 互斥。
- **stall（batch/live）**：步骤进行中超过 `stallAfter` 无进展（无网络活动 + DOM childList/characterData 无变化 + URL 不变）→ 发 `stalled` 事件 + `stall-step<N>.png` + snapshot；batch 不打断记入报告 `stalled[]`，live 额外暂停。
- **trace**：`flow.trace:true` 或 `--trace` → `smoke-out/<name>/trace.zip`。

### live 控制通道（仅 `--live`）

- 只绑 `127.0.0.1`；端口 `--control-port`（0 随机）或 39800 起后扫；随机 token 走请求头 `x-smoke-token`（不进 query）；要求本机 `Host`（`127.0.0.1` / `localhost` / `[::1]`）。
- 仅 `POST /command`，body `{ "command": "state" | "op" | "pause" | "resume" | "stop", "op"?: {...} }`。
- `state` → `{ok, command:'state', state:{...snapshot, flow, mode, paused, stalled, aborted, stepRunning, pendingOps, currentStep, totalSteps, currentOp, phase}}`（另截 `state-<n>.png`）。
- `op` → 校验 → 入队，步骤边界执行（paused / stalled 即时消化）；不写回 flow。
- `pause` / `resume` 步骤边界生效；`stop` 随时生效。
- 每条指令结果同步回 JSON 并镜像事件 `{type:'control', id, command, ok, result}` 进事件流；token 不进报告 / 事件 / URL query。
- CLI live 就绪时 stderr 打：`[smoke-run] live control ready: http://127.0.0.1:<port>/command token=<token> header=x-smoke-token`。

## 输出（默认 `<cwd>/smoke-out/`）

```
smoke-out/<name>.json              # smoke-report v1
smoke-out/<name>.report.html       # --report：自包含 HTML 报告
smoke-out/<name>.feature.html      # bin/feature.cjs：功能级报告（五板块）
smoke-out/<name>.live.jsonl        # 事件流 JSONL（与 stdout 镜像）
smoke-out/<name>/final.png         # 终态全页截图（无论 pass/fail）
smoke-out/<name>/fail-step<N>.png  # 失败步截图（N = steps[].index，0 起始）
smoke-out/<name>/stall-step<N>.png # stalled 时刻截图
smoke-out/<name>/state-<n>.png     # live state 指令截图
smoke-out/<name>/<shot>.png        # screenshot op
smoke-out/<name>/trace.zip         # --trace / flow.trace
smoke-out/<name>/video.webm        # --video（浏览器线适配器）
```

**报告字段**：`kind / version / flow / target / pass / env / mode / envChecks / failedStep / steps / network / consoleErrors / screenshots / trace / video / durationMs`；有预期结果时带 `expected / expectedChecks`；失败步带 `reason / retried? / expected? / actual? / snapshot`；dry-run 附 `pending[]`；非空 `stalled[]`；stop 附 `stopped:true`；repeat 附 `repeat:{count,consistent,runs[],steps[{index,op,minMs,maxMs}]}`。`steps[]` 每项 `{index, op, ok, ms, detail, phase, retried?, dryRun?, stalled?, reason?...}`，`phase` 为 `setup / steps / expected`。步骤结束后引擎等 in-flight 请求收到终态事件（上限 1s）再出 `network` 摘要。

**HTML 报告**（`--report`）判定标记：**通过**（`✓`：步骤与预期检查全部满足）/ **失败**（`✕`）/ **无法识别**（`?`：环境挡板、dry-run 分诊、运行被停止）。

**事件**（`{ kind:'smoke-event', version:1, flow, ts, type, ... }`，repeat 带 `run`）：`started` / `step-start` / `step-waiting`（心跳，`elapsedMs`）/ `step-ok` / `step-fail` / `stalled` / `console-error` / `request`（仅 5xx 或失败）/ `control` / `done`。步骤事件带 `stepIndex / totalSteps / op / phase`（+`target?`），环境事件不带。

## 安全与脱敏

- flow 文件按代码对待（`evaluate` 可执行任意页面 JS）；跑外来 flow 前先读。
- 报告与事件里 URL query 值一律打码为 `***`（保留 path / 参数名 / hash）；console 文本内嵌 URL 同规则。
- 控制通道三件套：只绑 127.0.0.1 + Host 校验 + 自定义头 token（不进 URL query）。
- 浏览器实例 / 临时 profile / 临时资料根归适配器 `launch` / `close` 管理，用完即杀（`--keep` 除外）；适配器启动前清扫超过 24h 的同前缀残留。
