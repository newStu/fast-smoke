# 契约参考（Contracts）

[简体中文](contracts.md) · [English](contracts.en.md)

flow v1、运行模式、控制通道、输出与安全边界。

## flow 文件（契约 v1）

顶层字段：`kind:'smoke-flow'`、`version:1`、`name`（安全文件名 `[A-Za-z0-9][A-Za-z0-9._-]*`）、`description?`（内容介绍，进报告 `description`；列表 / 详情页展示，缺省回退 `expected` → 首条 `log` 文案 → 步骤摘要）、`target?`、`locale?`、`baseUrl?`、`viewport?`、`frame?`（flow 级默认 frame，见下）、`stopOnFailure?`（默认 true）、`waitTimeout?`（默认 10000）、`stallAfter?`（默认 20000）、`settledQuiet?`（默认 2000）、`stepInterval?`（每步最小停留 ms，默认 0；CLI `--step-interval` 优先）、`expected?` / `expectedChecks?`、`scenarioType?`（场景类型，见下「场景类型」）、`trace?`（布尔）、`perf?`（页面加载性能，见下「加载性能」）、`throttle?`（网络 / CPU 节流仿真，见下「加载性能」）、`setup?[]`、`steps[]`（非空）。

- **用例预期结果**：`expected` 人可读预期文本（可模糊）；`expectedChecks` 只读检查 op 数组，允许 `assert`（`exists/hidden/text/contains/count`）、`evaluate`（谓词不满足 throw）、`request`（接口检查）与网络断言检查 `order` / `forbid` / `paramDep`（见下「网络断言」），字段与 steps 同规则，可插值前序 `${var}`；另允许可选 `label`（检查项短结论，非空字符串）与 `message`（补充说明，非空字符串），报告优先展示可读结论、原始值折叠。运行顺序 setup → steps → expectedChecks（`phase:'expected'`，计入 `steps[]` 与 `failedStep`）；全部通过才 `pass:true`。只写 `expected` 合法（仅说明展示）。
- 目标类 op 可选 `index`（0 起始，`locator.nth`）；`click.offset={x,y}`；`scroll` 用 `to: top|bottom` 或 `x/y`；`selectOption.optionTarget` 默认 `[role="option"]`。
- **iframe / frame 作用域**：`click / move（target 形式）/ input / type / selectOption / upload / scroll / wait / waitGone / assert / evaluate / request / screenshot` 支持可选 `frame` 字段（也可由 flow 顶层 `frame` 设默认；op 级 `frame` 覆盖顶层）。frame 值解析顺序：`main` = 主 frame（缺省行为）→ frame `name` 精确匹配 → frame URL 子串或 `/re/flags` 正则匹配 → iframe 元素选择器（在主 frame 里找 `<iframe>` / `<frame>` 元素，CSS / `text=` 选择器均可）。全部未命中按 `target-not-found` 超时失败（消息附当前 frame 列表）。不写 `frame` 保持主 frame 行为不变；`mock` 是 page 级拦截（本就覆盖所有 frame 的请求），不支持 `frame` 字段。`selectOption` / `evaluate` 在指定 frame 内执行（选项容器、`document` 都取该 frame 的）。
- `request.frame`：按「该 frame 内发出的请求」过滤捕获记录（捕获时记录请求所属 frame URL；URL 匹配不上的 frame 解析失败同样按 `target-not-found` 处理）。
- `assert` 即时断言：`exists / hidden / text / contains / count` 至少其一；`text/contains` 只接受唯一可见匹配；失败 `assert-mismatch`（带 expected / actual）。
- `evaluate.js` 支持函数字面量 / IIFE / 表达式 / 语句体；表达式求值为函数时自动调用；`save` 存变量；detail 截断 200 字符；dry-run 中跳过并置占位 `<dry-run>`。
- `${var}` 插值字段：`url / path / target / value / label / js / name / message / frame / urlPattern / bodyFile / method`（upload 的 `files`、`order` 的 `urls` 数组项也可），引用必须由前面的 `evaluate.save`、运行时 `--param`（inline flow 与步骤库展开期都生效）或步骤库参数定义。`status` / `count` / `timeout` 等数值字段不做字符串插值（步骤库内切换状态码等用整项占位，见使用指南「步骤库」）。校验与运行期错误区分两类：`${var}` 没有任何来源 = **未传参数**（校验期拒绝，提示 `--param k=值` / `evaluate.save` / 步骤库参数）；有来源但展开后不合法 = **非法值**（运行期按步骤失败，reason `invalid-screenshot-name` / `invalid-url-pattern`；数值占位展开后非数字在校验期报类型错）。
- **截图稳定化（screenshot op / `final.png` / `fail-step<N>.png` 共用）**：截图前等字体 ready 与有限时长 CSS 动画 / 过渡结束（上限 1500ms，无限动画忽略）并等两帧渲染；复位 `overflow: hidden/clip` 容器上被程序性滚动（Playwright click 的 `scrollIntoViewIfNeeded` 副作用，会把超宽但隐藏溢出的容器滚走）带偏的 `scrollLeft/scrollTop`；再以 Playwright `animations: 'disabled'`（有限动画快进到终态）+ `caret: 'hide'` 截图。页面有超过 1.5s 的长动画时仍需 flow 里显式 wait。
- `screenshot.name` 允许 `${var}` 占位（如 `${caseId}-result`）：校验期放行整段或含占位的名字，运行期展开后必须是安全文件名 `[A-Za-z0-9][A-Za-z0-9._-]*`，否则步骤失败 reason `invalid-screenshot-name`。
- `request.urlPattern`：`/pattern/flags` 正则，其余子串；`status` 指定时等响应状态，否则 in-flight 也算；超时 `request-missing` 带 `requestsTail`。次数断言（V3 R4）：`count`（恰好 N 次，等满才过）、`atLeast`（默认 1）、`atMost`（上限，超出即失败）、`not: true`（命中数必须为 0，即禁止请求）。`count` 与 `atLeast` / `atMost` 互斥；缓存 / 去重导致二次运行不发请求时用 `atLeast: 1` 而非精确 `count`。
- `mock`：`urlPattern` 同 request 语义；`abort` / `fulfill`（默认 status 200；`json` 或 `bodyFile` 相对 cwd，互斥）；可叠加；`clear:true` 卸载该 `urlPattern` 的路由；mock 响应仍被网络捕获，abort 记 0；dry-run 整条跳过不注册。延迟与按命中次数分支（V3 R4）：`delayMs` 使 `fulfill` 延迟响应（弱网主手段：`wait` 的 `timeout` 必须大于 `delayMs`）；`sequence: [{action,status?,json?,bodyFile?,delayMs?}, ...]` 按命中次序逐次取响应，超出后沿用最后一项；`failTimes: K` 前 K 次命中失败（abort）、之后用本条 `fulfill` 配置——自动重试场景的前提能力；`sequence` 与 `failTimes` / `json` / `bodyFile` 互斥（`sequence` 内各项自带头与体）。挂起（V4 F2）：`action: 'hold'` + `id`（必填）命中后挂起请求（route 不 fulfill 不 abort），flow 立即继续，由 `mockRelease` 释放；hold 不能带 json / bodyFile / status / delayMs / sequence / failTimes（响应由释放步决定），可与 `method` / `occurrence` / `headers` / `query` 匹配面组合（如只挂起第 N 次命中）。
- `mockRelease`（V4 F2）：`{ "op": "mockRelease", "id", "status?", "json?" | "bodyFile?", "headers?", "delayMs?" }`。释放 `id` 规则当前挂起的第一个请求：带响应字段则伪造响应（同 fulfill 语义），不带则透传真实后端；无挂起请求报 `no-held-request`。flow 结束仍有未释放挂起时统一放行真实后端（防进程悬挂），报告条目标 `released: false`。`request` / `order` 断言遇挂起中的请求等释放完成再判（沿用各自 timeout），不把 in-flight 当失败。
- **假时钟（V4 F3，透出 `page.clock`）**：顶层 `clock: { install: true, time? }`（executor 创建后、步骤前安装；dry-run 不装）或运行中 `{ "op": "clockInstall", "time?" }`。操作 op：`clockFastForward { ms }`（跳时间窗，**到期定时器每次调用最多触发一次**——setInterval 只走一拍）/ `clockRunFor { ms }`（推进并触发过程中的回调，一拍一拍推进轮询用这个）/ `clockPauseAt { time }`（钉死到指定时刻并暂停；**不能往回拨**——install 后时钟随真实时间流动，目标时刻早于当前即报错）/ `clockResume`。控制范围继承 Playwright：`Date` / `Temporal.Now` / `setTimeout` / `setInterval` / `requestAnimationFrame` / `performance`。**install 后未暂停时时钟随真实时间自动流动**（页面行为与真实时序一致），精确一拍一拍要么 runFor 要么先 pauseAt 冻结；用 runFor / fastForward 跨拍边界时留一点余量（如拍距 8000 推进 8100），边界恰好落在窗口边缘偶发不触发。**契约注记：`sleep` op 恒为真实时间**（driver 侧等待，不归被控时钟）。Electron（Chromium）可用——真机走查结论：应用启动完成后安装不破启动节奏，被控时钟下 UI 交互照常；推荐应用 boot 完成后再 install 或只在受控段使用。
- **initScript 导航前注入（V4 F4）**：op 形式 `{ "op": "addInitScript", "js" | "file" }`（二选一；file 相对 cwd），或顶层 `initScripts: ["<内联 js 或 .js 文件路径>"]`（以 `.js` 结尾的项按文件读，其余内联；步骤执行前逐条注入，dry-run 不注入、不产生步骤记录）。映射 `page.addInitScript`：每次导航前在页面主世界执行，`goto` 刷新不丢——替换 `setTimeout` / `Date` / `fetch` / `XMLHttpRequest`、向 `window` 挂测试桩都在应用首次脚本执行前生效。内联 js 与 `evaluate` 同款 `new Function` 只编译不执行（校验期 / dry-run 抓语法错）；js 与 file 同给报 schema 错。
- **`responseOrder`（expectedChecks 检查 op，V4 F5）**：`{ "op": "responseOrder", "first": { "urlPattern", "method?", "occurrence?" }, "second": { ... }, "expect?": [令牌] }`。并发乱序完成语义（与 `order` 依赖序并存：order 查「A 完成后 B 才发起」的数据依赖，responseOrder 查竞态——两请求同时在途、后发先回覆盖状态）。锚点按 ts 序取第 occurrence（1 起始缺省 1）条命中；`first-starts-before-second` 比较的发起间隔需要可分辨（同一 tick 连发的两请求，事件到达序在亚毫秒尺度可能互换——这种场景错开发起或改用其余两令牌）；`expect` 令牌白名单 `first-starts-before-second`（A.ts < B.ts）/ `second-finishes-before-first`（B.finishedAt < A.finishedAt）/ `second-starts-before-first-finishes`（重叠在途：B.ts < A.finishedAt），缺省三条全查（完整「重叠且逆序完成」语义）。锚点挂起中（无 finishedAt）等释放完成再判（沿用 waitTimeout）；违规 reason `response-order-violation`，`actual` 带两锚点 `seq` / `ts` / `finishedAt` 对照与实际请求序列。

## 网络断言（V3 R2/R4：请求时序、契约断言、paramDep）

> 断言语义口径（V3「设计口径」）：只断言**数据依赖序**，不断言时间轴。页面并行竞速 / 预取 / 重试的顺序不同是正常现象，断言不拦；需要测的是确定性依赖——A 的响应没落定，B 就不该发出去（B 的参数吃 A 的返回）。写 `order` 前先问「B 不等 A 会坏吗？」——不会坏就不写。严格全序（完整时间轴逐条比对）用显式 `strict: true`，默认关。

- **`order`（expectedChecks 检查 op）**：`{ "op": "order", "urls": ["/api/a", "/api/b"], "strict?": false, "frame?" }`。锚点：前者按**响应完成时间**（`finishedAt`），后者按**请求发起时间**（`ts`）；链式 `["A","B","C"]` 展开成逐对约束。违规 reason `request-order-violation`，`actual` 带实际请求序列与时间差。同 URL 多次请求按首次满足判定（多发默认不失败）。
- **`forbid`（expectedChecks 检查 op）**：`{ "op": "forbid", "urlPattern": "/api/deprecated-**", "method?", "frame?" }`。禁止请求一次都不出现；出现即 `request-forbidden`，`actual` 带命中条目。不要写「捕获不到才通过」的负向 evaluate。
- **`paramDep`（expectedChecks 检查 op）**：`{ "op": "paramDep", "request": "/api/detail", "from": "/api/list", "field": "items[0].id", "in": "query.id", "frame?" }`。断言 B 的请求携带 A 响应中的字段值——比 `order` 更强的数据依赖证据。`from` 的响应体已被网络捕获（与 `apiCapture` 同源，无需再写 apiCapture）；`field` 按 `items[0].id` 点路径 + 下标取值；`in` 支持 `query.<名>` / `body.<路径>` / `body`（请求体原文包含）。违规 reason `param-dep-mismatch`，`actual` 带 expected / actual 值与最近请求。
- **`apiCapture`（steps op）**：`{ "op": "apiCapture", "urlPattern?", "method?" }`。在执行位置注册捕获规则（作用于其后的响应；要抓首屏请求放在 `goto` 之前，与 `mock` 顺序规则一致）；可多次出现累加；省略 `urlPattern` = 捕获全部 xhr/fetch（会放大落盘量，尽量写精确路径）。捕获 `resourceType` 为 `xhr` / `fetch` 的请求，状态码不限（4xx / 5xx / 失败也捕获）。
- **`apiAssert`（steps op）**：对捕获到的真实流量做契约断言（不主动发请求）。`urlPattern` 必填（隐式注册捕获，只写 apiAssert 不写 apiCapture 也能拿到含首屏的流量）；`method?` / `status?` / `atLeast?`（默认 1）/ `timeout?`（默认 10000）；断言字段至少其一：`responseJson` / `requestJson`（Ajv 两档 JSON 匹配，`mode: 'subset'` 默认对象子集 + 数组位置前缀 / `'exact'` 完全匹配——真实后端 id / 时间戳易变，默认用 subset）/ `responseContains` / `requestContains`（原始文本子串）/ `headers` / `requestHeaders`（头名大小写不敏感，值为实际头值的包含匹配）。全部条件通过的已完成条目数 ≥ `atLeast` 即通过；超时无候选 `api-request-missing`，有候选全不符 `api-assert-mismatch`（`actual.mismatches[]` 按路径 `$.runs[0].status` 输出，超 50 条截断）。
- **依赖**：JSON 两档匹配用 Ajv（精确版本钉死；包自带，使用者无需额外安装）。

- 选择器：CSS 直传；`text=xxx` 精确、`text*=xxx` 包含（自定义引擎 `smoke-text` / `smoke-text-contains`，仍走 Playwright strict / auto-wait / actionability）。
- 校验期整体拒绝：未知 op / 未知字段 / 缺必填字段 / 类型不符 / 未定义 `${var}` 引用 / evaluate 语法错。

## 场景类型（V3 R14）

- flow 顶层可选 `scenarioType`：非空字符串或非空字符串数组（可多选），推荐 kebab-case；写 flow 前先定场景类型。
- 内建类型与报告展示重点：`request-order`（请求时序 / 违规高亮）、`api-assert`（命中请求列表 + expected/actual）、`content`（内容断言结论 + 关键截图）、`interaction`（关键交互步骤 + 节点截图）、`navigation`（跳转步骤 + URL）、`error-empty`（错误 / 空态截图 + mock 与请求记录）、`condition`（条件构造步骤）、`visual`（单元格图片切换）、`parameterized`（步骤库来源 + 参数）。
- 类型清单可扩展：未在清单内的类型照常校验通过并原样进报告，报告按内建类型渲染、未知类型只显示 chips。
- 未声明时引擎按 op 集合推断（纯函数）：`order` / `forbid` / `paramDep` → `request-order`；`request` / `apiCapture` / `apiAssert` → `api-assert`；`goto` / `waitGone` → `navigation`；`click` / `input` / `type` / `selectOption` / `upload` / `scroll` / `move` → `interaction`；内容级 `assert`（text / contains / count）或 `evaluate` → `content`；`screenshot` → `visual`。声明优先，推断不合并进声明值。
- 报告 JSON 新增可选 `scenarioTypes: string[]`（声明或推断结果；两者皆空则字段不出现，旧 flow 报告形状不变）。

## 加载性能（perf：页面级加载度量 + 交互度量 + 预算断言 + 节流仿真）

flow 顶层可选 `perf`：`true` 等价 `perf: {}`——只采集不断言；对象可带 `budget`（预算断言）与 `slowestTopN`（正整数，默认 5，只影响展示）。与 `trace` 同级，flow 顶层声明、无 CLI 开关；不带零开销（不注入 initScript、不采集）。

```json
"perf": {
  "budget": { "ttfbMs": 500, "fcpMs": 1500, "dclMs": 1500, "loadMs": 3000, "lcpMs": 2500, "resourceCount": 80, "transferKB": 2048, "cls": 0.1, "inpMs": 200 },
  "slowestTopN": 5
},
"throttle": { "profile": "slow-3g", "cpu": 4 }
```

- **budget**：键白名单 `ttfbMs / fcpMs / dclMs / loadMs / lcpMs / resourceCount / transferKB`（导航级，V2 扩 `cls / inpMs` 交互级；未知键拒绝），值必须正数。导航级判定对**每条 navigation** 逐项比较，任一项超标 → 该 goto 步判 fail：reason `perf-budget`，诊断带 `expected`（budget）与 `actual.violations: [{ metric, budget, actual }]`；交互级 `cls / inpMs` 在 **flow 收尾**判定（`perf.interaction.violations`），超预算整个 run 判 fail（无步骤可归、不占 `failedStep`，exit 1 不新增退出码）；指标未采到（null）不判——budget 对 `inpMs` 设值时 flow 里必须有真实交互步骤（INP 需要点击 / 输入才产生样本）。`expectedChecks` 不加 perf 检查 op——性能断言统一走 `budget`。
- **节流仿真（V2 F-A）**：flow 顶层 `throttle`，字符串简写（`"slow-3g"` 等价 `{ "profile": "slow-3g" }`）或对象。内置档位（对齐 Chrome DevTools 预设）：`slow-3g`（400ms RTT / 51200 B/s 上下行）、`fast-3g`（150ms / 200000 下行 / 93750 上行）、`offline`（真断网，配 mock / 错误态场景）；自定义 `{ download, upload, latency }`（字节/秒、毫秒，正数）与 `profile` **互斥**（同时写校验拒绝）；`cpu`（正数降速倍率，如 4 = 4×）可叠加。机制：首个 goto 前经 CDP `Network.emulateNetworkConditions` + `Emulation.setCPUThrottlingRate` 生效、跨导航持续（仅 Chromium 线；应用失败在首个 goto 步报 `throttle-failed`，不静默跑成无节流）。作用于真实网络层——mock 的 `route.fulfill` 不经网络不受影响（弱网 + mock 可组合）；与 `page.clock` 无交互；`--dry-run` 忽略。报告顶层按需署名 `throttle: { profile?, offline?, latency?, download?, upload?, cpu? }`（未声明不出现，旧报告零变化）——性能数据不看档位就是耍流氓。
- **采集**（每次 `goto` 的 `load` 完成后 page.evaluate 采一次，导航条目带 `stepIndex` 归位到 goto 步）：
  - `ttfbMs`（`responseStart`）/ `dclMs`（`domContentLoadedEventEnd`）/ `loadMs`（`loadEventEnd`）——取 Navigation Timing v2 而非 driver 侧等待耗时；
  - `fcpMs`（paint `first-contentful-paint`）/ `lcpMs`（`largest-contentful-paint` 取最后一条）——首个 goto 前 `addInitScript` 注册 `buffered: true` 的 PerformanceObserver，应用脚本执行前就位、首屏 LCP 不丢；整页导航重建页面上下文，缓存天然按导航隔离；
  - 资源汇总：`resourceCount`、`transferKB`（transferSize 求和）、`slowest[]`（按 `responseEnd - startTime` 排序的 topN，条目 `{ url, ms, kb, type }`，`initiatorType`）。
- **交互度量（V2 F-B）**：与加载指标同一条 init 注入面采集（buffered PerformanceObserver），**flow 收尾统一采一次**（`getPerf()` 收尾取，不做逐步归位——CLS / INP 天然是整段运行的量）：
  - `cls`：`layout-shift` 条目 `hadRecentInput === false` 的 `value` 求和（**简化口径**，非 Lighthouse session-window 分组；多数页面两者接近）；无抖动 = 0 是真值；
  - `inpMs`：`event` timing（`durationThreshold: 40`）取事件 duration 的 **p75 近似**（非正式「每交互最差事件 p75」）；无真实交互恒 null；
  - `longTasks`：`longtask` 计数（只计数不断言）；
  - 采到的键挂 `perf.interaction: { cls, inpMs, longTasks? }`（未采到的键为 null，budget 对 null 不判）；整段未采到（离屏无渲染帧 / evaluate 失败）挂 `interaction: null`。
- **交互口径坑（沿用 V1 注记模式）**：Electron 离屏冒烟窗口不产出渲染帧 → layout-shift / event timing 无样本 → interaction 按 null 展示（与 V1 paint 勘误同源，不能把「无渲染」当「无抖动」报 0）；`page.clock` 假时钟同用失真沿用 `clockDistorted` 注记。
- **已知口径坑**：跨域资源（无 Timing-Allow-Origin）与被 mock fulfill 的请求 `transferSize` 为 0 → `transferKB` 偏小，报告标 `transferKBApprox: true`（近似口径注记）；与 `page.clock` 假时钟同用时 `performance.now` 被接管、nav timing 数值不可信 → 报告标 `clockDistorted: true`（指标照常展示、budget 判定仅供参考）；脚本渲染的 SPA 首屏常在 load 之后才绘制（2026-12-25 真机实测某 Electron 内嵌 SPA FCP=load+512ms）→ runner 对 paint 指标未出现的导航做有限补采（≤1.5s 内每 100ms 重采一次，nav timing 取自 navigation entry 不受等待影响），补采后仍为 null 时按 null 展示、budget 对 null 指标不判；Electron 离屏冒烟窗口（hidden）按规范不产出 paint 帧 → Electron 线 `fcpMs` / `lcpMs` 恒为 null（nav timing 与资源汇总不受影响，budget 不要对 fcp / lcp 设值）。`--keep` / `--live` 暂停不影响采集（只在 goto 完成后采一次）。
- **报告**：JSON 顶层可选 `perf: { budget?, clockDistorted, transferKBApprox, interaction?, navigations: [{ stepIndex, url, ttfbMs, fcpMs, dclMs, loadMs, lcpMs, resourceCount, transferKB, transferKBApprox?, slowest?, violations? }] }` 与 `throttle`（见上；均无声明 / 无导航 / dry-run 不出现，旧报告形状零变化）。HTML 报告附「加载性能」板块：每条导航一张卡片（指标格子 + ✓ 达标 / ✕ 超预算 + 违规红标 + 最慢资源表，顶部节流档位 / 近似体积 / 假时钟注记）+ 交互性能子块（CLS / INP / 长任务格子 + budget 判定；interaction null 渲染「未采到」注记；旧 V1 报告无 interaction 键不渲染子块）。
- **`--repeat N`**：perf 展示取跨遍**中位数**（按 `stepIndex` 对齐各遍 navigation、逐指标取中位、重算 violations 与 slowest——slowest 取 loadMs 中位那一遍；遍数不一致对齐不上的条目丢弃）；interaction 同取跨遍中位（cls / inpMs 中位、longTasks 中位取整；任一遍没采到 → 整体置 null，对齐丢弃沿用 V1 规则）并重算交互 violations；**budget 判定按遍**（某遍超标该遍 fail，`--repeat` 沿用「结论一致才 pass」，单遍抖动豁免不做）。
- **模式**：`--dry-run` 忽略 perf（不起真实导航）；batch / live 照常；`--trace` / `--video` 无交互；Electron 线同为 Chromium 采集可用；remote `--url` 线无差异（指标随目标环境网络，预算写宽松值）；mock 同用被拦请求计入 `resourceCount`（体积近似口径）。

## 过渡耗时（transition：SPA 软导航 / 交互过渡计时 + 预算断言）

新 op `transition`：显式圈定一次软导航 / 交互过渡（SPA 路由切换、弹窗打开、tab 切换等任意「触发 → 落定」形态）。SPA 路由切换没有 navigation entry，整页加载度量（`perf`）覆盖不到，由本 op 补齐。

```json
{ "op": "transition", "target": "text=设置", "settle": { "quietMs": 500, "selector": ".settings-panel" }, "budget": { "settleMs": 2000 } }
```

- **字段**：`target` 必填（触发动作 = 对 target 执行 click，选择器语义与 `click` 同款，支持 `index` / `frame` / `waitTimeout`）；`settle` 必填且 `quietMs` / `selector` **至少其一**（都不写校验拒绝——没有落定定义的计时没有意义）；`budget` 可选（键白名单只认 `settleMs`，正数，未知键拒绝）。
- **settle 条件**：`selector` = 落定锚点元素出现（`waitFor` visible，最常用的确定性条件）；`quietMs` = 网络 + DOM 双静默窗口（无 in-flight / 无新网络活动 + mutation 计数不变持续满 `quietMs`，轮询 100ms，沿用 stalled 检测口径；mock fulfill 响应计入网络活动）。都写 = 都满足（落定取较晚者）。
- **计时口径**：页面内 `performance.now()` 打点——点击派发前采 t0、settle 满足后采 t1，`settleMs = t1 - t0`（页面内语义时间，两次 evaluate 调度开销毫秒级计入口径不剥离；跨浏览器线 / Electron 线口径统一）。**`quietMs` 窗口本身计入 settleMs**（落定 = 安静满 quietMs 的那一刻）。
- **失败语义**：settle 永不满足（锚点不出现 / 始终不安静）→ 受 `waitTimeout`（默认 10000）约束判 fail，reason `transition-settle-timeout`；`budget.settleMs` 超标 → 该 transition 步判 fail，reason `transition-budget`，诊断带 `expected.settleMs` 与 `actual.settleMs`，**exit 1（不新增退出码）**。
- **已知口径坑（真机勘误 2026-12-25）**：**有后台轮询的应用上 `quietMs` 永不落定**（如周期性 revision / 心跳轮询，网络静默窗永远不满）→ 轮询应用 settle 用 `selector` 锚点（Electron 应用线真机实测抓出）；与 `page.clock` 假时钟同用时 `performance.now` 被接管、settleMs 失真 → 条目标 `clockDistorted: true`（耗时照常展示、budget 跳过不判）。`--dry-run` 跳过不执行（只做 schema 校验）；`--keep` / `--live` 暂停不影响。一次 transition 只计一个触发 → 一个落定；链式跳转写多条 transition。
- **报告**：JSON 顶层可选 `transitions: [{ stepIndex, trigger, settle, settleMs, budget?, violation?: { budget, actual }, clockDistorted? }]`（无 transition 的 flow 不出现，旧报告形状零变化）。HTML 报告附「过渡耗时」板块：每条 transition 一行（trigger / settleMs / settle 条件 / ✓ 达标 / ✕ 超预算红标，假时钟失真带注记）。
- **`--repeat N`**：transitions 展示取跨遍**中位数**（按 `stepIndex` 对齐各遍条目、`settleMs` 取中位、重算 violation；遍数不一致对齐不上的条目丢弃）；**budget 判定按遍**（某遍超标该遍 fail，`--repeat` 沿用「结论一致才 pass」）。

## 运行模式

- **batch（默认）**：完整跑 + 报告 + 事件流（flow 产物文件夹内 `<name>.live.jsonl`）；`page-error` 重试 1 次；失败附 `fail-step<N>.png` + 诊断包 snapshot；结束截 `final.png`。
- **dry-run**：不派发事件 / 不跑 page JS / 不注册 mock；只读 op 照常。派发 op 报 `would <op>: found N (visible|hidden)` / `pending (loading|cascade): ... 0 matches` / `would <op>: 0 matches (suspect) for <target>`（失败 `selector-suspect`）；无目标派发报 `skipped (dry-run)`。报告 `mode:'dry-run'` + `pending[]`；`pass` 仅表示选择器校验通过。
- **live**：控制通道（见下）；stall 默认就地暂停等指令；step-fail 默认暂停等指令；stop 随时生效（`stopped:true`、退出 1）；与 `--repeat` / `--dry-run` 互斥。
- **stall（batch/live）**：步骤进行中超过 `stallAfter` 无进展（无网络活动 + DOM childList/characterData 无变化 + URL 不变）→ 发 `stalled` 事件 + `stall-step<N>.png` + snapshot；batch 不打断记入报告 `stalled[]`，live 额外暂停。
- **trace**：`flow.trace:true` 或 `--trace` → flow 产物文件夹内 `trace.zip`。

### live 控制通道（仅 `--live`）

- 只绑 `127.0.0.1`；端口 `--control-port`（0 随机）或 39800 起后扫；随机 token 走请求头 `x-smoke-token`（不进 query）；要求本机 `Host`（`127.0.0.1` / `localhost` / `[::1]`）。
- 仅 `POST /command`，body `{ "command": "state" | "op" | "pause" | "resume" | "stop", "op"?: {...} }`。
- `state` → `{ok, command:'state', state:{...snapshot, flow, mode, paused, stalled, aborted, stepRunning, pendingOps, currentStep, totalSteps, currentOp, phase}}`（另截 `state-<n>.png`）。
- `op` → 校验 → 入队，步骤边界执行（paused / stalled 即时消化）；不写回 flow。
- `pause` / `resume` 步骤边界生效；`stop` 随时生效。
- 每条指令结果同步回 JSON 并镜像事件 `{type:'control', id, command, ok, result}` 进事件流；token 不进报告 / 事件 / URL query。
- CLI live 就绪时 stderr 打：`[smoke-run] live control ready: http://127.0.0.1:<port>/command token=<token> header=x-smoke-token`。

## 输出（默认 `<cwd>/smoke-out/`）

2026-12-24 V2 起**按需求分文件夹**：flow 源码位置 = 归属声明——`scripts/flows/<需求slug>/<flow>.json` 产物落 `<outDir>/<需求slug>/<flow>/`；flows 根目录的临时 flow 落 `<outDir>/tmp/<flow>/`（`tmp` 是保留组名）；flows 之外的路径（testbed / 库调用）不分组，落 `<outDir>/<flow>/`（V1 布局）。报告 / 事件流 / HTML / 接口契约文档 / 运行日志与截图全部收在 flow 产物文件夹内，根目录不再散件。V0 根平铺与 V1 一页一夹旧产物读侧兼容只读。

```
smoke-out/
  tmp/<flow>/                                # flows 根目录临时 flow 的产物（V2）
  <需求slug>/<flow>/                          # 需求子目录 flow 的产物（V2；需求目录 = scripts/flows/<slug>/）
    <reportBase>.json                        # smoke-report v1（reportBase = --report-name 或 flow 名）
    <reportBase>.report.html                 # --report：自包含 HTML 报告
    <reportBase>.live.jsonl                  # 事件流 JSONL（与 stdout 镜像）
    <reportBase>.api.json / .api.html        # 接口契约文档（flow 含 apiCapture / apiAssert）
    <reportBase>.run.log                     # MCP 后台 run 的 stderr
    final.png / fail-step<N>.png / stall-step<N>.png / state-<n>.png / <shot>.png
    trace.zip                                # --trace / flow.trace
    video.webm                               # --video（浏览器线 recordVideo；Electron 线经 src/electronVideo，失败降级 video:null）
    traffic/run-<n>/…                        # 网络断言流量（meta / req.body / res.body，敏感头打码）
  <需求slug>/<slug>.feature.html              # bin/feature.cjs：功能级报告（V2 需求清单；与 flow 文件夹同层，详情 <flow>/<flow>.report.html）
  <flow>/<flow>.feature.html                 # V1 兼容清单的功能级报告（读侧兼容；详情 ../<flow>/<flow>.report.html）
```

**报告列表服务（只读，`smoke-report` / MCP `pageBaseUrl` 同一实现）**：只绑 `127.0.0.1`、Host 白名单（防 DNS rebinding）、仅 `GET / HEAD`、路径防穿越、`Cache-Control: no-cache` + nosniff；挂载 `<cwd>/smoke-out/`，`/` 为看板式报告列表（含每条 flow 的「内容介绍」列：`description` → `expected` → 首条 `log` / 步骤摘要自动回退）。

**报告字段**：`kind / version / flow / target / pass / env / mode / envChecks / failedStep / steps / network / consoleErrors / screenshots / trace / video / durationMs`；有 `description` 时带内容介绍；有预期结果时带 `expected / expectedChecks`；失败步带 `reason / retried? / expected? / actual? / snapshot`（snapshot 含 `frames[]`：每项 `{ url, name, main, visible, visibleCount, visibleSummary, targetMatched? }`，`targetMatched` = 失败目标的元素在该 frame 内是否命中，仅在目标类 op 失败时尝试）；dry-run 附 `pending[]`；非空 `stalled[]`；stop 附 `stopped:true`；repeat 附 `repeat:{count,consistent,runs[],steps[{index,op,minMs,maxMs}]}`；场景类型见上「场景类型」（可选 `scenarioTypes[]`）；加载性能见上「加载性能」（可选 `perf`，`--repeat` 下取跨遍中位数）；过渡耗时见上「过渡耗时」（可选 `transitions[]`，`--repeat` 下取跨遍中位数）。`steps[]` 每项 `{index, op, ok, ms, detail, phase, retried?, dryRun?, stalled?, reason?...}`，`phase` 为 `setup / steps / expected`（expected 步带 flow 里声明的 `label?` / `message?`）。步骤结束后引擎等 in-flight 请求收到终态事件（上限 1s）再出 `network` 摘要。

**报告环境标识（V3 R6/R13 + R8/R9）**：CLI `--env-label <标签>`（如 `test` / `pre`）→ 报告 JSON 顶层可选 `envLabel`；`--report-name <名字>`（安全文件名，默认 flow 名）改报告文件基名（`<名字>.json` + `<名字>.report.html`）并作为报告标题（JSON 可选字段 `reportName`）；`--out-dir <目录>` 改输出目录（默认 `smoke-out`）。报告另记录：`baseUrl`（实际解析的目标 URL，已打码）、`authSource`（登录态来源：`--storage-state <file>` 时为 `storage-state: <file>`，`--storage-state env:<名>` 时为 `storage-state: env:<名>`，未注入不出现）。同一 flow 以不同 `--report-name` / `--out-dir` / `--env-label` 跑多环境产出独立报告（同 flow 的 `<reportBase>.*` 都在该 flow 产物文件夹内），互不覆盖。

**请求头注入（V3 R8）**：CLI `--header "名字: 值"`（可多次）→ 浏览器 context 级 `extraHTTPHeaders`（远程线与浏览器线适配器；同名头后值覆盖先值）。报告 JSON 可选 `extraHeaders: [{ name, value: '***' }]` —— 只记头名，值一律打码为 `***`，stderr / 事件流 / live 控制通道同样不出现明文头值。

**环境配置（V3 R15：JSON profile + 原项目环境文件复用）**：CLI `--env <file>` 显式指定 JSON 环境配置；缺省自动发现 cwd 下 `smoke-env.json`，若同目录存在 `smoke-env.local.json` 则在其上覆盖（本地优先）；`--no-env` 关闭自动发现（与 `--env` 互斥）。profile 字段均可选：`envFiles`（dotenv 语法环境文件路径数组，相对 cwd，后者覆盖前者）、`baseUrl`、`headers`（对象，并入 context `extraHTTPHeaders`）、`storageState`（文件路径或 `env:<名>`）、`params`（运行时参数默认值）；未知字段校验报错。CLI `--env-file <file>`（可多次）直接读取原项目已有的环境文件（兼容 `KEY=VALUE` / 整行 `#` 注释 / 单双引号 / `export K=V`），不用新建配置。
- 环境变量引用 `env:<名>`：可写在 profile 的 `baseUrl` / `headers` 值 / `storageState` / `params` 值里，以及 CLI 的 `--url` / `--header` 值 / `--param` 值 / `--storage-state`（整值，沿用 R8）；值内可嵌（如 `"Authorization": "Bearer env:SMOKE_TOKEN"`）。变量缺失时校验期报错，列出变量名与已加载的环境文件。
- 优先级：显式 CLI 参数（`--url` / `--header` / `--param` / `--storage-state`）> profile（`smoke-env.local.json` > `smoke-env.json`）> flow；环境变量解析：进程环境变量（非空）> CLI `--env-file`（后者优先）> profile `envFiles`（后者优先）；步骤库参数：use 条目字段 > CLI `--param` > `SMOKE_PARAM_<NAME>` 环境变量 > profile `params` > 步骤库默认值 > 自动变量（本地环境仍高于 profile 默认）。
- **`--url` 不要带 query / fragment（拼接基座净化）**：`--url` / 环境配置 `baseUrl` / flow `baseUrl` 任一带了 query 或 fragment，进 runner 时都会被剥离只留 origin+path 做拼接基座（否则与 flow 里带 query 的 `path` / `url` 拼接会拼坏，如 `http://host/?role=coding` + `/?role=coding` → `role` 值非法），stderr 打一行「已剥离」提示（只显示剥离后 URL，不回显原始 query，防值泄漏）。
- 合并后的 headers 与 `--header` 同语义（同名大小写不敏感覆盖，CLI 胜 profile），报告 `extraHeaders` 只记头名、值 `***`；环境配置解析结果不落盘、不进报告 / 事件流 / stderr。

**preflight 重试与跳过（V3 R9）**：远程线可达性预检默认有限退避重试（共 3 次，退避 500ms 起步逐次加倍）；瞬时抖动不再直接判 ENV-ERROR。失败 `envChecks[].hint` 按错误分类给修复提示（DNS 解析失败 / 连接被拒 / 连接超时 / TLS 证书问题 / 网关 5xx），并注明已重试次数。`--skip-preflight` 逃生口：跳过 preflight 正常跑功能流程，报告 `envChecks` 带跳过标注 `{ check: 'preflight', ok: true, skipped: true, hint: '--skip-preflight 已跳过预检' }`。

**HTML 报告失败详情**：失败步骤行带可展开的 `<details>` 诊断块（现场 URL / readyState / 请求尾部 / console 错误 / `frames[]` 各 frame 的 URL、可见性与元素摘要、目标命中情况）。

**网络断言板块（V3 R3/R13 + 重复请求 / 错误重试标注 + V4 F2 挂起标注）**：报告 JSON 新增可选 `requestSequence` 字段：`{ total, entries: [{ seq, url, method, status, ts, finishedAt, mockHit?, mockPattern?, occurrence?, duplicateOf?, retryOf?, retryAttempt?, held?, heldId?, released?, releasedBy? }], mocks: [{ urlPattern, action, id?, delayMs?, sequence?, failTimes?, hits }], checks: [{ op, ok, ...violations }], environment?: { targetUrl?, envLabel?, stepLibraryFiles? } }`（仅 flow 用了网络断言能力时出现；重复请求逐条保留不合并；`environment` 供报告网络板块顶部追溯本次运行配置）。**重复 / 重试标注**：按打码前原始 `method + URL` 归组（query 值不同不算同 key），同 key 再次出现时看前一条同 key 条目的状态——前次非错误（成功或未完成）标**重复**（`occurrence` 第 n 次 + `duplicateOf` 前条 seq）；前次失败（`status` 0 网络失败或 ≥400）标**重试**（`occurrence` + `retryOf` 前条 seq + `retryAttempt` 第几次重试）。**挂起标注（V4 F2）**：被 `mock hold` 挂起的条目带 `held: true` + `heldId`，`released: true`（mockRelease 释放，`finishedAt` 补在释放后）或 `released: false`（收尾统一放行）。HTML 报告对应独立「网络断言」板块：顶部环境与 mock 摘要（目标 URL、mock 规则清单与命中次数、`重复请求：N · 重试：M` 计数）、可展开的完整请求时间轴（URL / 方法 / 状态码 / 相对时间 / 是否命中 mock / `重复 第n次` 或 `重试 第n次` 徽章，行带 `data-repeat="duplicate|retry"`，重试用 warn 徽章；挂起条目 `挂起→已释放` warn 徽章 / `未释放` 失败徽章）、`order` / `forbid` / `paramDep` 违规高亮；`request` 次数断言（`count` / `atMost` / `not`）结果也进 `checks`（要求列展示 `count=N` / `atMost=N` / `not=true`，与重试时间轴对照）；场景表格内附精简顺序链（`GET /a 200 → GET /b 200`，重复 / 重试条目附 `（重复 第n次）` / `（重试 第n次）`，最多 5 条）。feature / dashboard 聚合报告的网络信息跟随各自场景单元格展示，不堆全局大表。

**流量落盘（V3 接口契约线）**：flow 含 `apiCapture` / `apiAssert` / `paramDep` 时，命中捕获规则的 xhr/fetch 请求完整落盘 `traffic/run-<n>/`（`--repeat` 每遍独立子目录；运行前清理旧 traffic）；meta 记 url / method / 状态 / 请求与响应头（敏感头打码）/ 体文件名 / 大小 / `large`（≥1 MiB）与 `huge`（≥100 MiB，stderr 告警，均不截断）/ 耗时 / 捕获错误。`requestfailed` 记 `status: 0` 无体文件。body 读取失败记 `captureErrors`，断言遇之报 `capture-unavailable` 不静默放行。

**HTML 报告**（`--report`）判定标记：**通过**（`✓`：步骤与预期检查全部满足）/ **失败**（`✕`）/ **无法识别**（`?`：环境挡板、dry-run 分诊、运行被停止）。固定「检查功能介绍」板块说明 `expected` / `expectedChecks`；有目标时「用例预期结果」表带「是否通过」列（检查项 / 说明 / 是否通过 / 详情，优先展示 `label` / `message` 可读结论，原始值折叠，失败检查展示 expected / actual 摘要）。同一 flow 多份报告（`--report-name` 多环境 / 多次运行）自动汇总进同一详情页：场景表格每份一行，点击行切换下方步骤明细与检查项面板（上限 12 份，当前报告默认选中）。功能清单 `scripts/flows/<name>.feature.json` 把 flow 归属到功能：报告列表同功能运行成组（组头含「功能报告↗」链到功能详情），功能详情页验收表格每功能点一行（`point-row[data-point-idx]`），点击行切换下方该功能点的完整详情面板（`report-panel` 同款：检查项 / 网络断言 / 步骤明细）。顶部 meta 展示环境标签 / 实际 URL / 登录态来源（有则显示）；网络断言板块的 `order` 检查单独用「请求顺序要求」表（要求链 / 是否通过 / 实际时序或违规），其它网络检查用带「是否通过」列的检查表。

**报告版式与数据表导出（导出模板方案 P1，2026-12-24；V2 复制弹窗 + 双产物互链 2026-12-26）**：`--report-style`（MCP `reportStyle`）切 `--report` 产物的版式——`full`（默认，完整报告）/ `data-table`（冒烟结果数据表：单张干净表格，无页头页脚装饰）。**V2 双产物**：带 `--report` 跑总是产出主文件 `<reportBase>.report.html`（按所选版式渲染）+ 姊妹文件另一版式（`<reportBase>.report.table.html` 数据表 / `<reportBase>.report.full.html` 完整报告），两页顶部互链跳转（full 页 topbar「▦ 数据表」↔ 数据表页「完整报告」按钮）；主文件命名契约不变（报告列表 / 托管 / 聚合只认 `.report.html`）。复制可直接粘贴进在线文档，表格结构与内嵌图片保留。`data-table` 自带**列管理器**（「列 ▾」菜单：显隐勾选 / ↑↓ 调序 / 显示名改名；状态记 localStorage `smokeExport:<reportBase>` 重开保持，复制即所见——隐藏列不进剪贴板）与**复制弹窗**（V2：「复制」按钮 → 勾列 + 拖拽排序 → 确定 → 离屏表格 `document.execCommand('copy')` 直接写剪贴板；只影响本次复制，不写 localStorage 不动「列 ▾」视图；零勾选提示不关闭，execCommand 缺失 / 失败降级提示 Ctrl+A 手动复制）。行粒度 `--report-rows`（MCP `reportRows`）：`detail`（默认，expected 检查项 + 失败步，按 index 归位；无 expected 无失败回退全部步骤）/ `summary`（flow 汇总单行）。列默认集优先级：CLI `--report-columns`（逗号分隔键）> 项目 `scripts/report-export.json` > 全部可用列；配置形状 `{ kind:'smoke-export', version:1, html:{ style, rows, columns:[键名 或 {label,value,format}] } }`，`value` 非法键校验报错列出合法清单。**可用列说明**（flow 级：`flow` 用例 / `pass` 结果 / `env` 环境 / `mode` 模式 / `envLabel` 环境标签 / `failedStep` 失败步 / `durationMs` 耗时（format=seconds 显示秒）/ `stepCount` 步骤数 / `scenarioTypes` 场景类型 / `perf` 加载性能（reportOptional：报告带 `perf` 才进缺省列集，可读结论「N 次导航全达标」或超标项明细）/ `transitions` 过渡耗时（reportOptional：报告带 `transitions` 才进缺省列集，可读结论「N 次过渡全达标」或超标项明细）/ `target` 目标 / `finalPng` 截图（image）/ `video` 视频 / `reportPath` 报告路径；行级（仅 detail）：`index` 序号 / `op` 操作 / `ok` 检查结果 / `ms` 步耗时 / `label` 检查点 / `message` 说明 / `detail` 明细 / `failPng` 失败截图（image））。image 列渲染内嵌缩略图（同图去重只内嵌一份，点击放大）。版式只影响 HTML 呈现，报告 JSON / 判定语义零变化。

**图片查看器（lightbox，V3 R5）**：缩略图按所在单元格分组（`data-lb-group` 容器）；点击打开定位到被点图片；`‹` / `›` 按钮与 `ArrowLeft` / `ArrowRight` 在**当前单元格**图片集合内切换（不跨单元格 / 跨场景）；单图隐藏切换按钮与计数；首尾禁用对应箭头（不循环）；显示 `当前 / 总数`；切图重置缩放与拖拽偏移；保留滚轮缩放 / 拖拽平移 / 双击复位 / `Esc` 关闭。单场景报告与 feature 聚合报告同一套查看器行为（dashboard 无缩略图，不涉及）。

**事件**（`{ kind:'smoke-event', version:1, flow, ts, type, ... }`，repeat 带 `run`）：`started` / `step-start` / `step-waiting`（心跳，`elapsedMs`）/ `step-ok` / `step-fail` / `stalled` / `console-error` / `request`（仅 5xx 或失败）/ `control` / `done`。步骤事件带 `stepIndex / totalSteps / op / phase`（+`target?`），环境事件不带。

## 安全与脱敏

- flow 文件按代码对待（`evaluate` 可执行任意页面 JS）；跑外来 flow 前先读。
- 报告与事件里 URL query 值一律打码为 `***`（保留 path / 参数名 / hash）；console 文本内嵌 URL 同规则。
- 流量 meta / 契约产物里敏感头（`authorization` / `proxy-authorization` / `cookie` / `set-cookie` / `x-api-key`，大小写不敏感）值打码为 `***`；断言仍用打码前的真实捕获值比对。请求体 / 响应体原样完整落盘（`smoke-out/` 仅本机，不入库）。
- CLI 注入的请求头（`--header`）值视为敏感：报告 / 事件流 / stderr / 控制通道只出现头名，值一律 `***`；`--storage-state env:<名>` 的内容只在内存里传给 Playwright，不落盘、不进报告。
- 控制通道三件套：只绑 127.0.0.1 + Host 校验 + 自定义头 token（不进 URL query）。
- 浏览器实例 / 临时 profile / 临时资料根归适配器 `launch` / `close` 管理，用完即杀（`--keep` 除外）；适配器启动前清扫超过 24h 的同前缀残留。
