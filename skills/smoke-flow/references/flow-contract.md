> smoke-flow skill 按需参考。本文件由单体 SKILL.md 原文拆出（内容逐字保留）；
> 改契约 / 配方时先改这里并同步 SKILL.md 索引行，两份 skill 副本（包源 + 各项目已装）要一起改——包源仓 `npm run skill:sync` 一键同步，不再手工逐项目 `install-skill --force`。

# flow JSON 契约速查（契约 v1：顶层字段 / op 表 / 错误 reason / iframe / `${var}` 插值）

### flow JSON 速查（契约 v1）

顶层：`kind:'smoke-flow'`、`version:1`、`name`、`description?`（内容介绍，进报告 `description`；列表 / 详情页展示，缺省回退 `expected` → 首条 `log` → 步骤摘要）、`target?`（必须等于适配器 name）、`locale?`（`zh`/`en`，走适配器 `castLocale`）、`baseUrl?`、`viewport? {width,height}`、`stopOnFailure?`（默认 true）、`waitTimeout?`（默认 10000）、`stallAfter?`（默认 20000）、`settledQuiet?`（默认 2000）、`stepInterval?`（每步结束后最小停留毫秒，默认 0）、`expected?` / `expectedChecks?`（用例预期结果：文本 + `assert` op 数组，步骤后自动执行，全部通过才算 pass；检查条目可带 `label` / `message` 可读结论，报告优先展示、原始值折叠；见验收纪律 7）、`scenarioType?`（场景类型，字符串或数组可多选；**写 flow 前先定**，见「按场景类型写 flow」）、`trace?`（布尔）、`perf?`（页面加载性能，见文末「加载性能」）、`throttle?`（弱网 / CPU 节流仿真，见文末「加载性能」）、`clock?`（V4 F3 假时钟顶层安装：`{ install: true, time? }`，步骤执行前装被控时钟；sleep op 恒为真实时间）、`setup?[]`、`steps[]`（非空）。

常用 op（目标类都支持 `index` 取第 N 个；`${var}` 来源三选一：前面 `evaluate.save` / 步骤库参数 / 运行时 `--param k=v`（inline flow 同样生效，R7），可插值 `url/path/target/value/label/js/name/message/frame/urlPattern/bodyFile/method`（`files`、`order.urls` 数组项也可；`status` 等数值字段不做字符串插值）：

| op | 字段 | 用途 |
| --- | --- | --- |
| `goto` | `url` 或 `path`（二选一） | 导航 + 等 load（SPA 哈希跳转不重载；需整页重载时给 URL 加查询参数） |
| `click` | `target`，可选 `button:'left'/'right'`、`double`、`offset:{x,y}`、`waitTimeout` | actionability + 真实点击；多匹配报 `target-ambiguous` |
| `transition` | `target`、`settle`（`quietMs` / `selector` 至少其一）、`budget?: { settleMs }`、`waitTimeout?`、`index?`、`frame?` | SPA 软导航 / 交互过渡计时（软导航度量方案）：点击触发 → 等 settle 满足 → 计一次耗时（页面内打点）；`selector` = 落定锚点出现，`quietMs` = 网络+DOM 双静默窗（都写 = 都满足）；`budget.settleMs` 超标该步 fail `transition-budget`（exit 1）；settle 永不满足 `transition-settle-timeout`；详见文末「过渡耗时」 |
| `move` | `target` 或 `x,y` | hover / 鼠标移动 |
| `input` | `target`、`value`，可选 `clear:false`、`pressEnter`、`typeDelay` | 默认 fill 整段；`pressEnter` 追加 Enter；`typeDelay`（ms，非负整数）逐字输入（每字触发 keydown/input，`clear:false` 从末尾追加） |
| `type` | `target`、`value`，可选 `clear:false`、`pressEnter`、`delay` | 逐字输入 op（每字触发 keydown/input，模拟真人打字）；`delay` 每字间隔 ms（缺省 0）；旧 `input` 原样保留 |
| `key` | `key`、`modifiers?`（`Control/Ctrl/Shift/Alt/Meta`） | 键盘 |
| `selectOption` | `target`、`label`、`optionTarget?`（默认 `[role="option"]`） | 点开下拉 → 等选项 → 按归一化文本点项 |
| `scroll` | `target` + `to:'top'/'bottom'` 或 `x/y` | 滚到顶/底或滚轮 |
| `wait` | `target`、`state?:'visible'/'existent'`、`timeout?` | auto-wait 可见/存在 |
| `waitGone` | `target`、`timeout?` | 等元素不可见（遮罩消失 / 列表清空） |
| `assert` | `target` + `exists/hidden/text/contains/count` 任选 | **即时断言**（不等）；`text/contains` 只接受唯一可见匹配；`count` 数全部 DOM 匹配 |
| `evaluate` | `js`（表达式 / 函数字面量 / 语句体）、`save?` | 逃生舱；返回值存流程变量；校验期只编译不执行 |
| `request` | `urlPattern`（子串或 `/pattern/flags` 正则）、`method?`、`status?`、`atLeast?`、`timeout?`、`frame?`、次数断言 `count?`（恰好 N）/ `atMost?`（上限）/ `not?`（禁止请求，命中即失败） | 等 / 断言捕获到的网络请求（status 指定时等响应落地；`frame` 按该 frame 内发出的请求过滤）；次数断言见「网络断言」板块 |
| `mock` | `urlPattern`、`action:'abort'/'fulfill'/'continue'/'hold'`、匹配面 `method?`/`occurrence?`（≥1，只接管第 N 次命中）/`headers?`/`query?`（匹配面不匹配的请求透传真实后端且不计数）、`status?`、`json?`/`bodyFile?`（互斥）、`clear?`、`delayMs?`、`sequence?`（按命中次序分支自带 action，项支持 `'continue'`）/ `failTimes?`（前 K 次失败后恢复；与 sequence/json/bodyFile 互斥）、`id?`（hold 必填） | 主动拦截（`page.route`）；`continue` = 延迟透传真实响应（禁带 json/bodyFile/status）；`hold` = 挂起命中请求等 `mockRelease` 释放（禁带 json/bodyFile/status/delayMs/sequence/failTimes）；`clear:true` 卸载该 urlPattern 的 mock 路由；可叠加；匹配面 / 透传与按次数分支见「网络断言」板块 |
| `mockRelease` | `id`、`status?`、`json?`/`bodyFile?`（互斥）、`headers?`、`delayMs?` | 释放 `id` 规则挂起的第一个请求：带响应字段则伪造响应，不带则透传真实后端；无挂起报 `no-held-request`；收尾未释放的统一放行并标 `released:false` |
| `apiCapture` | `urlPattern?`、`method?` | 网络断言板块：在 op 位置注册流量捕获规则（省略 pattern = 捕获全部 xhr/fetch；其后响应完整落 `traffic/run-<n>/`） |
| `responseOrder` | `first` / `second` 锚点 `{ urlPattern, method?, occurrence? }`、`expect?` 令牌数组 | 网络断言板块（V4 F5）：并发乱序完成断言（后发先回 / 重叠在途；缺省三令牌全查）；锚点挂起中等释放再判；违规 `response-order-violation` 带两锚点 seq/ts/finishedAt 对照；与 `order` 的分工见「网络断言」板块 |
| `apiAssert` | `urlPattern`、`method?`、`status?`、`atLeast?`（默认 1）、`timeout?`、`mode?:'subset'(默认)/'exact'`、`responseJson?`/`requestJson?`、`responseContains?`/`requestContains?`、`headers?`/`requestHeaders?`、`query?`（URL query 参数子集） | 网络断言板块：对真实流量做契约断言（不主动发请求；失败 `api-request-missing` / `api-assert-mismatch`） |
| `sleep` | `ms` | 显式等（少用；时序演示/live 窗口可用）；**恒为真实时间**（不归被控时钟） |
| `clockInstall` | `time?`（epoch 毫秒或时间字符串） | 假时钟（V4 F3）：安装被控时钟（Date / setTimeout / setInterval / rAF / performance 全被控；跨导航持续生效）；顶层 `clock: { install: true, time? }` 等价、步骤前安装 |
| `clockFastForward` | `ms`（正数） | 假时钟跳窗：到期定时器每次调用最多触发一次（setInterval 只走一拍） |
| `clockRunFor` | `ms`（正数） | 假时钟推进并触发过程中回调（轮询一拍一拍推进用这个；跨拍边界留余量，如拍距 8000 推进 8100） |
| `clockPauseAt` | `time` | 假时钟钉死到指定时刻并暂停（不能往回拨；install 后时钟随真实时间流动） |
| `clockResume` | — | 假时钟恢复流动 |
| `addInitScript` | `js` / `file`（二选一；file 相对 cwd） | 导航前主世界注入（V4 F4，`page.addInitScript`）：`goto` 刷新不丢，应用首次脚本执行前生效（替换 Date / fetch / setTimeout、挂 window 测试桩）；内联 js 校验期只编译不执行（抓语法错）；顶层 `initScripts: [...]` 等价（`.js` 结尾按文件读），步骤前注入、不产生步骤记录 |
| `screenshot` | `name`（安全文件名；允许 `${var}` 占位，展开后必须是安全文件名，否则步骤失败 `invalid-screenshot-name`）、`frame?`、`showScrollbars?`（布尔，截前注入并在截后恢复滚动条样式） | 关键步截图到 `smoke-out/<需求|tmp>/<flow>/<name>.png` |
| `setViewport` | `width`、`height` | 改视口 |
| `log` | `message` | 报告备注 |
| `download` | `target`、`filename?`（子串/正则）、`minBytes?`、`containsText?`、`timeout?`、`index?`、`frame?`、`save?` | 点击触发浏览器文件下载并校验文件名 / 体积 / 文本内容（临时文件自动清理；成功自动写 `${lastDownload}`） |
| `expectPopup` | `target`、`urlPattern?`、`timeout?`、`index?`、`frame?`、`switch?`（默认 true）、`name?` | 捕获 `target="_blank"` / `window.open` 新页签并默认切焦点过去（收尾自动清理附属页签） |
| `switchPage` | `index?` / `urlPattern?` / `name?`（至少其一） | 在已打开的多页签间切换当前激活页面（index 0 为主页签） |
| `closePage` | `index?` / `name?`（默认当前激活页签） | 关闭附属页签并自动切回主页面（禁止关闭主页签） |
| `drag` | `source`、`target`、`sourceIndex?`、`targetIndex?`、`sourceOffset?`、`targetOffset?`、`steps?`、`waitTimeout?`、`frame?` | 拖拽交互（默认 `dragTo` 兼容 HTML5 DnD；带 `steps` 走平滑鼠标移动兼容 Pointer 拖拽库；dry-run 验两端选择器） |
| `clipboardWrite` | `text` | 授予剪贴板权限并写入系统剪贴板文本（配合 `key` Ctrl+V 测真实粘贴） |
| `clipboardAssert` | `equals?` / `contains?` / `regex?`（至少其一） | 原生读取系统剪贴板并断言内容（允许进 `expectedChecks`） |
| `expectDialog` | `target?`、`type?`（`alert`/`confirm`/`prompt`/`beforeunload`）、`action?`（`accept`/`dismiss`，默认 `accept`）、`contains?`、`promptText?`、`timeout?`、`index?`、`frame?` | 声明式接管浏览器原生弹窗（带 `target` 时原子挂监听再点击，防弹窗阻塞死锁） |
| `streamCapture` | `urlPattern?`、`kind?`（`sse`/`ws`/`all`，默认 `all`） | 注册 SSE（`text/event-stream`）与 WebSocket 流式捕获规则 |
| `streamAssert` | `urlPattern`、`kind?`、`contains?`、`json?`（子集匹配）、`done?`、`minEvents?`、`timeout?` | 断言捕获到的 SSE / WebSocket 流内容、事件数与终态关闭（允许进 `expectedChecks`） |

- **iframe 内元素（V3 R1）**：定位类 op（`click/input/move/selectOption/upload/scroll/wait/waitGone/assert/evaluate`）与 `request` / `screenshot` 支持可选 `frame` 字段（`main` / frame name / frame URL 子串或 `/re/` 正则 / iframe 元素选择器），flow 顶层 `frame` 设默认（op 级覆盖）；不写保持主 frame 行为。`mock` 是 page 级（本就覆盖所有 frame）。失败诊断 snapshot 带 `frames[]`（各 frame URL / 可见性 / 元素摘要 / 目标命中），HTML 报告失败详情可展开。
- 错误 `reason`：`target-not-found` / `target-ambiguous` / `assert-mismatch` / `request-missing` / `request-count-mismatch` / `request-order-violation` / `request-forbidden` / `param-dep-mismatch` / `api-request-missing` / `api-assert-mismatch` / `no-held-request`（V4 F2：mockRelease 无挂起可释放）/ `download-timeout` / `download-mismatch` / `popup-timeout` / `page-not-found` / `drag-failed` / `clipboard-mismatch` / `clipboard-denied` / `dialog-missing` / `dialog-mismatch` / `stream-missing` / `stream-timeout` / `stream-mismatch` / `page-error`（重试 1 次）/ `target-closed` / `invalid-url` / `selector-suspect`（dry-run）/ `invalid-screenshot-name` / `invalid-url-pattern`（参数展开后非法值，R7）/ `perf-budget`（加载性能超预算，见「加载性能」）/ `throttle-failed`（节流仿真应用失败，首个 goto 步报错）/ `transition-budget`（过渡耗时超预算，见「过渡耗时」）/ `transition-settle-timeout`（settle 永不满足）。`${var}` 没有任何来源 = 未传参数（校验期拒绝并提示 `--param k=值`）；有来源但展开后不合法 = 非法值（运行期按上述 reason 步骤失败）。`console.error` / `pageerror` 全程收集进 `consoleErrors`，5xx/失败请求发 `request` 事件，均不打断流程。
- URL query 值在报告 / 事件 / console 文本里自动打码为 `***`。

### 加载性能（`perf` + `throttle`，方案 F1–F4 + V2 F-A/F-B）

flow 顶层可选 `perf`：**页面级加载度量 + 交互度量 + 预算断言**，与 `trace` 同级（flow 顶层声明，无 CLI 开关）；不带零开销（不注入、不采集）。顶层 `throttle` 声明弱网 / CPU 节流仿真。

```json
"perf": {
  "budget": { "ttfbMs": 500, "fcpMs": 1500, "dclMs": 1500, "loadMs": 3000, "lcpMs": 2500, "resourceCount": 80, "transferKB": 2048, "cls": 0.1, "inpMs": 200 },
  "slowestTopN": 5
},
"throttle": { "profile": "slow-3g", "cpu": 4 }
```

- `perf: true` 等价 `perf: {}`——只采集不断言；`budget` 键全部可选、正数（未知键 / 非正数校验期拒绝）；`slowestTopN` 正整数默认 5（只影响展示）。
- 采集口径：每次 `goto`（load 完成后）采一条导航——`ttfbMs` / `dclMs` / `loadMs`（Navigation Timing v2）、`fcpMs` / `lcpMs`（首个 goto 前注入的 buffered PerformanceObserver，每次整页导航天然隔离）、`resourceCount` / `transferKB` / `slowest[]`（resource 汇总，条目 `{ url, ms, kb, type }`）。`expectedChecks` 不加 perf 检查 op——性能断言统一走 `budget`。
- **交互指标（V2 F-B）**：与加载同一条注入面采集，**flow 收尾统一采一次**——`cls`（`layout-shift` 无输入条目求和，简化口径）、`inpMs`（event timing durationThreshold 40 的 p75 近似，**无真实交互恒 null**，budget 对 null 不判）、`longTasks`（计数）。挂在报告 `perf.interaction` 下；未采到（离屏无渲染帧 / 采集失败）为 null。
- **节流仿真（V2 F-A）**：`throttle` 字符串简写（`"slow-3g"`）或对象；档位 `slow-3g`（400ms/51200Bps）/ `fast-3g`（150ms/200000/93750）/ `offline`（真断网）；自定义 `{ download, upload, latency }` 与 `profile` **互斥**；`cpu` 正数降速倍率可叠加。首个 goto 前 CDP 生效、跨导航持续（仅 Chromium 线）；mock fulfill 不经网络不受影响；`--dry-run` 忽略。
- **budget 超标 = 功能失败**：导航级该 goto 步判 fail（reason `perf-budget`，诊断带 `violations: [{ metric, budget, actual }]`，exit 1，不新增退出码）；交互级 `cls / inpMs` 在 flow 收尾判定，超预算**整个 run 判 fail**（不占 `failedStep`，violations 挂 `perf.interaction.violations`）。
- 已知口径坑：**跨域资源与 mock fulfill 响应不外泄 transferSize** → `transferKB` 偏小，报告标 `transferKBApprox: true` 提示近似；**与 `page.clock` 假时钟同用指标失真**（`performance.now` 被接管）→ 报告标 `clockDistorted: true`，budget 判定仅供参考；**脚本渲染的 SPA 首屏常在 load 之后才绘制**（真机实测 FCP=load+512ms）→ runner 在 paint 指标未出现时有限补采（≤1.5s），仍没绘制就按 null 展示（budget 对 null 指标不判）；**Electron 离屏冒烟窗口（hidden）按规范不产出 paint 帧** → Electron 线 fcpMs / lcpMs 恒为 null，**交互指标 interaction 同样采不到按 null 展示**（无渲染 ≠ 无抖动，不能报 0）。
- 报告：JSON 顶层可选 `perf: { budget?, clockDistorted, transferKBApprox, interaction?, navigations: [{ stepIndex, url, ttfbMs, fcpMs, dclMs, loadMs, lcpMs, resourceCount, transferKB, transferKBApprox?, slowest?, violations? }] }` 与 `throttle` 署名（均不带不出现，旧报告形状零变化）；HTML 报告附「加载性能」板块（指标格子 + ✓/✗ 预算判定 + 最慢资源表 + 交互性能子块，顶部节流档位注记；interaction null 渲染「未采到」注记）；`--repeat` 展示取跨遍中位数（按 stepIndex 对齐、重算 violations；interaction 同取中位、任一遍没采到整体置 null），budget 判定按遍（某遍超标该遍 fail，`--repeat` 沿用「结论一致才 pass」）；`--dry-run` 忽略 perf；remote `--url` 线预算写宽松值（指标随目标环境网络）。data-table 版式有「加载性能」列（无 perf 的 flow 不出现）。

### 过渡耗时（`transition`，软导航度量方案 F1–F3）

新 op `transition`：**显式圈定一次软导航 / 交互过渡**（SPA 路由切换没有 navigation entry，`perf` 覆盖不到；弹窗打开 / tab 切换同款）。

```json
{ "op": "transition", "target": "text=设置", "settle": { "quietMs": 500, "selector": ".settings-panel" }, "budget": { "settleMs": 2000 } }
```

- 语义：点击 target → 等 settle 条件满足 → 计一次耗时。计时口径：页面内 `performance.now()` 打点（点击前 t0 / settle 满足后 t1，`settleMs = t1 - t0`），与 perf 同源、跨浏览器线 / Electron 线统一；**`quietMs` 窗口本身计入 settleMs**（落定 = 安静满 quietMs 的那一刻）。
- `settle` 必填且 `quietMs` / `selector` **至少其一**（都不写校验拒绝——没有落定定义的计时没有意义）：`selector` = 落定锚点元素出现（waitFor visible，最常用）；`quietMs` = 网络 + DOM 双静默窗（无 in-flight / 无新网络活动 + mutation 计数不变持续满 quietMs，沿用 stalled 检测口径，mock fulfill 响应计入网络活动）。都写 = 都满足（落定取较晚者）。
- **budget 超标 = 功能失败**：`budget.settleMs` 超标该 transition 步判 fail（reason `transition-budget`，exit 1，不新增退出码）；settle 永不满足受 `waitTimeout` 约束超时（reason `transition-settle-timeout`）。一次 transition 只计一个触发 → 一个落定，链式跳转写多条。
- 已知口径坑：**有后台轮询的应用上 `quietMs` 永不落定**（周期性 revision / 心跳轮询让网络静默窗永远不满，真机勘误 2026-12-25）→ 轮询应用 settle 用 `selector` 锚点；**与 `page.clock` 假时钟同用 settleMs 失真**（performance.now 被接管）→ 条目标 `clockDistorted: true`，budget 跳过不判（耗时照常展示）；`--dry-run` 跳过不执行（只做 schema 校验）。
- 报告：JSON 顶层可选 `transitions: [{ stepIndex, trigger, settle, settleMs, budget?, violation?, clockDistorted? }]`（无 transition 的 flow 不出现，旧报告零变化）；HTML 报告附「过渡耗时」板块（trigger / settleMs / settle 条件 + ✓ 达标 / ✕ 超预算）；data-table 版式「过渡耗时」列（reportOptional）；`--repeat` 展示取跨遍中位数（按 stepIndex 对齐、重算 violation，对齐不上丢弃），budget 判定按遍。

