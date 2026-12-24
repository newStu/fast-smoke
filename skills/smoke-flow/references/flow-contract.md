> smoke-flow skill 按需参考。本文件由单体 SKILL.md 原文拆出（内容逐字保留）；
> 改契约 / 配方时先改这里并同步 SKILL.md 索引行，两份 skill 副本（包源 + 各项目已装）要一起改——包源仓 `npm run skill:sync` 一键同步，不再手工逐项目 `install-skill --force`。

# flow JSON 契约速查（契约 v1：顶层字段 / op 表 / 错误 reason / iframe / `${var}` 插值）

### flow JSON 速查（契约 v1）

顶层：`kind:'smoke-flow'`、`version:1`、`name`、`description?`（内容介绍，进报告 `description`；列表 / 详情页展示，缺省回退 `expected` → 首条 `log` → 步骤摘要）、`target?`（必须等于适配器 name）、`locale?`（`zh`/`en`，走适配器 `castLocale`）、`baseUrl?`、`viewport? {width,height}`、`stopOnFailure?`（默认 true）、`waitTimeout?`（默认 10000）、`stallAfter?`（默认 20000）、`settledQuiet?`（默认 2000）、`stepInterval?`（每步结束后最小停留毫秒，默认 0）、`expected?` / `expectedChecks?`（用例预期结果：文本 + `assert` op 数组，步骤后自动执行，全部通过才算 pass；检查条目可带 `label` / `message` 可读结论，报告优先展示、原始值折叠；见验收纪律 7）、`scenarioType?`（场景类型，字符串或数组可多选；**写 flow 前先定**，见「按场景类型写 flow」）、`trace?`（布尔）、`setup?[]`、`steps[]`（非空）。

常用 op（目标类都支持 `index` 取第 N 个；`${var}` 来源三选一：前面 `evaluate.save` / 步骤库参数 / 运行时 `--param k=v`（inline flow 同样生效，R7），可插值 `url/path/target/value/label/js/name/message/frame/urlPattern/bodyFile/method`（`files`、`order.urls` 数组项也可；`status` 等数值字段不做字符串插值）：

| op | 字段 | 用途 |
| --- | --- | --- |
| `goto` | `url` 或 `path`（二选一） | 导航 + 等 load（SPA 哈希跳转不重载；需整页重载时给 URL 加查询参数） |
| `click` | `target`，可选 `button:'left'/'right'`、`double`、`offset:{x,y}`、`waitTimeout` | actionability + 真实点击；多匹配报 `target-ambiguous` |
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
| `mock` | `urlPattern`、`action:'abort'/'fulfill'`、`status?`、`json?`/`bodyFile?`（互斥）、`clear?`、`delayMs?`（延迟 fulfill）、`sequence?`（按命中次序分支，自带 action）/ `failTimes?`（前 K 次失败后恢复；与 sequence/json/bodyFile 互斥） | 主动拦截（`page.route`）；`clear:true` 卸载该 urlPattern 的 mock 路由；可叠加；延迟与按次数分支见「网络断言」板块 |
| `apiCapture` | `urlPattern?`、`method?` | 网络断言板块：在 op 位置注册流量捕获规则（省略 pattern = 捕获全部 xhr/fetch；其后响应完整落 `traffic/run-<n>/`） |
| `apiAssert` | `urlPattern`、`method?`、`status?`、`atLeast?`（默认 1）、`timeout?`、`mode?:'subset'(默认)/'exact'`、`responseJson?`/`requestJson?`、`responseContains?`/`requestContains?`、`headers?`/`requestHeaders?` | 网络断言板块：对真实流量做契约断言（不主动发请求；失败 `api-request-missing` / `api-assert-mismatch`） |
| `sleep` | `ms` | 显式等（少用；时序演示/live 窗口可用） |
| `screenshot` | `name`（安全文件名；允许 `${var}` 占位，展开后必须是安全文件名，否则步骤失败 `invalid-screenshot-name`） | 关键步截图到 `smoke-out/<需求|tmp>/<flow>/<name>.png` |
| `setViewport` | `width`、`height` | 改视口 |
| `log` | `message` | 报告备注 |

- **iframe 内元素（V3 R1）**：定位类 op（`click/input/move/selectOption/upload/scroll/wait/waitGone/assert/evaluate`）与 `request` / `screenshot` 支持可选 `frame` 字段（`main` / frame name / frame URL 子串或 `/re/` 正则 / iframe 元素选择器），flow 顶层 `frame` 设默认（op 级覆盖）；不写保持主 frame 行为。`mock` 是 page 级（本就覆盖所有 frame）。失败诊断 snapshot 带 `frames[]`（各 frame URL / 可见性 / 元素摘要 / 目标命中），HTML 报告失败详情可展开。
- 错误 `reason`：`target-not-found` / `target-ambiguous` / `assert-mismatch` / `request-missing` / `request-count-mismatch` / `request-order-violation` / `request-forbidden` / `param-dep-mismatch` / `api-request-missing` / `api-assert-mismatch` / `page-error`（重试 1 次）/ `target-closed` / `invalid-url` / `selector-suspect`（dry-run）/ `invalid-screenshot-name` / `invalid-url-pattern`（参数展开后非法值，R7）。`${var}` 没有任何来源 = 未传参数（校验期拒绝并提示 `--param k=值`）；有来源但展开后不合法 = 非法值（运行期按上述 reason 步骤失败）。`console.error` / `pageerror` 全程收集进 `consoleErrors`，5xx/失败请求发 `request` 事件，均不打断流程。
- URL query 值在报告 / 事件 / console 文本里自动打码为 `***`。

