# 确定性测试专题（Determinism）

[简体中文](advanced-determinism.md) · [English](advanced-determinism.en.md)

入门看 [README](../README.md)，op 全表与参数细节看[使用指南](guide.md)，完整字段契约看[契约参考](contracts.md)。本页只讲一类问题：**怎么让 UI 冒烟的结论可复现**——竞态、时间、网络、加载预算四族确定性能力。

## 竞态控制（mock hold / sequence / responseOrder）

**解决什么问题**：接口时序不确定是 UI 冒烟 flaky 的最大来源——请求慢半拍、并发完成顺序随机、自动重试撞上固定的 mock。三件工具分别管三件事：

- **`mock` 的 `hold` + `mockRelease`**（挂起释放）：把请求挂起在半路（route 既不 fulfill 也不 abort），页面停在「处理中」态，flow 立即继续，再由 `mockRelease` 按需释放——确定性复现 loading / 竞态窗口，不再靠 sleep 猜。
- **`mock` 的 `sequence` / `failTimes`**（按命中次序分支）：`sequence` 按命中次序逐次取响应、超出后沿用最后一项；`failTimes: K` 前 K 次命中失败、之后用本条 `fulfill` 配置——自动重试场景的前提能力。
- **`responseOrder`**（并发乱序完成断言，expectedChecks 检查 op）：与 `order` 并存的两套语义——`order` 查**数据依赖序**（A 响应完成后 B 才发起）；`responseOrder` 查**竞态**：两请求同时在途（重叠）、后发先回覆盖状态。

**怎么写**：

```json
{ "op": "mock", "urlPattern": "/api/submit", "action": "hold", "id": "submit" },
{ "op": "click", "target": "text=提交" },
{ "op": "assert", "target": "text=处理中…" },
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

契约要点（详见[契约参考](contracts.md) flow v1 节）：

- `hold` 不能带 json / bodyFile / status / delayMs / sequence / failTimes（响应由释放步决定）；可与 `method` / `occurrence` / `headers` / `query` 匹配面组合（如只挂起第 N 次命中）。
- `mockRelease` 带响应字段则伪造响应（同 fulfill 语义），不带则透传真实后端；无挂起请求报 `no-held-request`。flow 结束仍有未释放挂起时统一放行真实后端（防进程悬挂），报告条目标 `released: false`；`request` / `order` 断言遇挂起中的请求等释放完成再判，不把 in-flight 当失败。
- `sequence` 与 `failTimes` / `json` / `bodyFile` 互斥（`sequence` 内各项自带头与体）。
- `responseOrder` 的 `expect` 令牌白名单：`first-starts-before-second`（A 先发起）/ `second-finishes-before-first`（后发先回）/ `second-starts-before-first-finishes`（重叠在途），缺省三条全查（完整「重叠且逆序完成」语义）；同一 tick 连发的两请求发起间隔在亚毫秒尺度可能互换，这种场景错开发起或改用其余两令牌。

**判定与报告表现**：`responseOrder` 违规 reason `response-order-violation`，`actual` 带两锚点 `seq` / `ts` / `finishedAt` 对照与实际请求序列。HTML 报告「网络断言」板块：mock 摘要带规则清单与命中次数，可展开时间轴上挂起条目带「挂起→已释放」/「未释放」徽章，重复请求与错误重试直接标注（`重复 第n次` / `重试 第n次` + 顶部计数）。

## 假时钟（clock* 五 op + 顶层 clock.install）

**解决什么问题**：轮询刷新、倒计时、超时提示——真实等待要么慢、要么不可复现。假时钟把页面里的时间源接管，由 flow 推进。

**怎么写**：

```json
{ "kind": "smoke-flow", "version": 1, "name": "poll-refresh",
  "clock": { "install": true },
  "steps": [
    { "op": "goto", "path": "/dashboard" },
    { "op": "clockRunFor", "ms": 8100 },
    { "op": "assert", "target": "text=已刷新" }
  ] }
```

- 顶层 `clock: { install: true, time? }` = executor 创建后、步骤前安装（dry-run 不装）；运行中安装用 `{ "op": "clockInstall", "time?" }`。
- 五 op：`clockFastForward { ms }`（跳时间窗，**到期定时器每次调用最多触发一次**——setInterval 只走一拍）/ `clockRunFor { ms }`（推进并触发过程中的回调，一拍一拍推进轮询用这个）/ `clockPauseAt { time }`（钉死到指定时刻并暂停；**不能往回拨**）/ `clockResume`。
- 控制范围继承 Playwright：`Date` / `Temporal.Now` / `setTimeout` / `setInterval` / `requestAnimationFrame` / `performance`。

**判定与报告表现**（口径与坑，详见[契约参考](contracts.md)「假时钟」）：

- install 后未暂停时时钟随真实时间自动流动（页面行为与真实时序一致）；精确一拍一拍要么 `clockRunFor`、要么先 `clockPauseAt` 冻结。
- 用 runFor / fastForward 跨拍边界时留一点余量（如拍距 8000 推进 8100）：边界恰好落在窗口边缘偶发不触发。
- **契约注记：`sleep` op 恒为真实时间**（driver 侧等待，不归被控时钟）。
- 与 `perf` / `transition` 同用时 `performance.now` 被接管、指标失真——报告标 `clockDistorted: true`（指标照常展示，budget 判定仅供参考 / 跳过）。
- Electron（Chromium）可用：应用启动完成后安装不破启动节奏，被控时钟下 UI 交互照常；推荐应用 boot 完成后再 install 或只在受控段使用。

## 弱网节流（顶层 throttle）

**解决什么问题**：性能与错误态结论必须带网络 / CPU 档位才有意义；真断网测离线兜底，不发真流量也能测弱网。

**怎么写**（flow 顶层，与 `perf` 同级）：

```json
"throttle": { "profile": "slow-3g", "cpu": 4 }
```

- 字符串简写 `"slow-3g"` 等价 `{ "profile": "slow-3g" }`。
- 内置档位（对齐 Chrome DevTools 预设）：`slow-3g`（400ms RTT / 51200 B/s 上下行）、`fast-3g`（150ms RTT / 200000 B/s 下行 / 93750 B/s 上行）、`offline`（真断网，配 mock / 错误态场景）。
- 自定义 `{ download, upload, latency }`（字节/秒、毫秒，正数）与 `profile` **互斥**（同时写校验拒绝）；`cpu`（正数降速倍率，如 4 = 4×）可叠加。

**判定与报告表现**（详见[契约参考](contracts.md)「加载性能」）：

- 机制：首个 goto 前经 CDP `Network.emulateNetworkConditions` + `Emulation.setCPUThrottlingRate` 生效、跨导航持续（仅 Chromium 线）；应用失败在首个 goto 步报 `throttle-failed`，不静默跑成无节流。
- 作用于真实网络层——mock 的 `route.fulfill` 不经网络不受影响（弱网 + mock 可组合）；`--dry-run` 忽略。
- 报告顶层按需署名 `throttle: { profile?, offline?, latency?, download?, upload?, cpu? }`（未声明不出现，旧报告零变化）——性能数据不看档位就是耍流氓。

## 性能与过渡预算（顶层 perf + transition op）

**解决什么问题**：加载快慢、过渡快慢没有断言就只是展示——`perf` 把加载指标变 budget 断言；SPA 路由切换没有 navigation entry、`perf` 覆盖不到软导航 / 弹窗 / tab 切换，由 `transition` op 补齐。

**怎么写**：

```json
"perf": {
  "budget": { "ttfbMs": 500, "fcpMs": 1500, "loadMs": 3000, "lcpMs": 2500, "resourceCount": 80, "transferKB": 2048, "cls": 0.1, "inpMs": 200 },
  "slowestTopN": 5
}
```

```json
{ "op": "transition", "target": "text=设置", "settle": { "quietMs": 500, "selector": ".settings-panel" }, "budget": { "settleMs": 2000 } }
```

- `perf: true`（或 `{}`）只采集不断言；`budget` 键白名单 `ttfbMs / fcpMs / dclMs / loadMs / lcpMs / resourceCount / transferKB`（导航级）+ `cls / inpMs`（交互级），未知键拒绝；`slowestTopN` 只影响展示。
- `transition` 的 `settle` 必填且 `quietMs`（网络 + DOM 双静默窗）/ `selector`（落定锚点）**至少其一**；`budget` 键白名单只认 `settleMs`。

**判定与报告表现**（详见[使用指南](guide.md)「页面加载性能 / 过渡耗时」与[契约参考](contracts.md)）：

- 导航级 budget 对每条 navigation 逐项比较，任一超标该 goto 步判失败（reason `perf-budget`，exit 1）；交互级 `cls / inpMs` 在 flow 收尾判定、超预算整个 run 判失败；指标未采到（null）不判——`inpMs` 设值时 flow 里必须有真实交互步骤。
- `budget.settleMs` 超标该 transition 步判失败（reason `transition-budget`，exit 1）；settle 永不满足超时（`transition-settle-timeout`）；`quietMs` 窗口本身计入 settleMs。
- **有后台轮询的应用上 `quietMs` 永不落定**（如周期性 revision / 心跳轮询）——轮询应用 settle 用 `selector` 锚点。
- 报告：「加载性能」板块逐导航出指标格子 + ✓/✗ 预算判定 + 最慢资源表 + 交互性能子块；「过渡耗时」板块逐条出 trigger / settleMs / settle 条件与判定。
- `--repeat N`：两族展示均取跨遍**中位数**（按 `stepIndex` 对齐），**budget 判定按遍**——某遍超标该遍 fail，沿用「结论一致才 pass」。
- 与假时钟同用失真（`clockDistorted`）、跨域与 mock fulfill 体积近似（`transferKBApprox`）等口径坑见[契约参考](contracts.md)「加载性能」。
