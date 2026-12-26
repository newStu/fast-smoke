> smoke-flow skill 按需参考。本文件由单体 SKILL.md 原文拆出（内容逐字保留）；
> 改契约 / 配方时先改这里并同步 SKILL.md 索引行，两份 skill 副本（包源 + 各项目已装）要一起改——包源仓 `npm run skill:sync` 一键同步，不再手工逐项目 `install-skill --force`。

# 按场景类型写 flow + 特殊场景配方 + 游戏场景编排

## 按场景类型写 flow（V3 R14，写 flow 前先定类型）

**写 flow 前先定场景类型**：flow 顶层 `scenarioType`（字符串或数组，可多选，kebab-case）。类型决定必用 op 组合、必选判定面与报告展示重点。未声明时引擎按 op 集合推断（纯函数）；报告 JSON 带 `scenarioTypes[]`，HTML / feature / dashboard 按类型渲染 chips 与展示要点；清单外类型照常进报告（可扩展）。

| 场景类型 | 必用 op 组合 | 必选判定面 | 报告重点与坑 |
| --- | --- | --- | --- |
| 请求顺序型 `request-order` | `request`（status / atLeast）+ `expectedChecks` 的 `order` / `forbid` 检查项；禁止请求用 `forbid`，不写负向 `evaluate` | 接口返回（顺序 / 次数 / 状态码）+ 报告呈现 | 单元格内请求时序 + 违规高亮；坑：SPA 首屏请求要整页 reload 才能被捕获 / mock |
| 接口断言型 `api-assert` | `request` 断言命中 / 状态码 / 次数；`mock` 造指定响应后断言前端消费结果 | 接口返回（响应体 / 状态码）+ 页面展示 | 命中请求列表 + expected/actual；坑：`request` 是「等捕获到的请求」，放步骤后不等未来请求 |
| 页面内容型 `content` | `wait`（内容级：业务文案 / 列头）+ `assert text/contains/count` + `evaluate` 组合断言 | 页面展示 + 报告呈现 | 内容断言结论 + 关键截图；坑：加载态 / 骨架屏 / 残留文本不算通过（验收纪律 1） |
| 交互流程型 `interaction` | `click` / `input` / `selectOption` / `scroll` / `upload`；弹窗类入口 → 容器内操作 → 关闭恢复 | 交互流转 + 页面展示 | 关键节点截图（弹窗打开 / 筛选 / 终态各一张）；坑：`input` 后必须 evaluate 校验 value |
| 路由跳转型 `navigation` | `click`/`goto` 触发 → `waitGone` 旧界面特征 → `wait` 新页面业务内容 + URL 断言 | 交互流转 + 页面展示 | 跳转前后截图 + URL；坑：SPA hash 跳转不重载，需整页重载时加查询参数 |
| 错误态 / 空态型 `error-empty` | `mock`（abort / fulfill 造失败与空数据）前置 → `wait` 错误 / 空态特征 → `assert` / 截图；重试类加 `request` 次数断言 | 错误态空态 + 接口返回 | 错误 / 空态截图 + 请求记录（报告时间轴标 `重试 第n次` 与次数要求对照）；坑：`fulfill` 的 bodyFile 相对 cwd；abort 后 fetch reject 是页面行为不是 bug |
| 权限 / 条件态 `condition` | 构造前置状态（登录态 `--storage-state` / 选择切换 / 不同参数）→ `assert` 条件结果 → 用完恢复 | 页面展示 + 交互流转 | 条件构造步骤 + 截图；坑：前置状态写进 `setup`，不要在 steps 中途换登录态 |
| 视觉截图型 `visual` | 关键节点 `screenshot`（派发后 / 弹窗 / 空态 / 终态）+ 结构断言合议（收尾判图） | 报告呈现 + 页面展示 | 单元格内图片左右切换（R5 lightbox）；坑：不要每步都截，`final` / `fail-step` 自动必截 |
| 参数化复用 `parameterized` | 步骤库 `use` + `params`（含 `--param` / use 条目覆盖）；数据驱动靠参数不靠复制 flow | 回归不破 + 报告呈现 | 步骤库来源 + 参数值展示；坑：共用节点只留一个模板 |

**报告按类型渲染的对应关系**：`request-order` / `api-assert` → 网络断言板块 + 场景行时序链（重复请求 / 错误重试直接标 `重复 第n次` / `重试 第n次` + 顶部 `重复请求 / 重试` 计数）；`content` → 内容断言通过计数；`interaction` → 交互步骤计数 + 关键节点截图；`navigation` → 跳转步骤；`error-empty` → mock 规则数 + 错误空态截图 + 重试标注；`condition` → setup 条件构造步骤数；`visual` → 截图数 + 单元格内切换提示；`parameterized` → 步骤库文件。要点行只在有数据时渲染，未知类型只显示 chips。

**特殊场景择要**（配方要点）：

- **弱网 / 慢接口三段式**：`mock` + `delayMs` 拖慢指定接口 → 断言加载态出现（skeleton / loading）→ `wait` 数据渲染（`timeout` 必须大于 `delayMs`）→ 断言加载态消失；离线降级用 `abort` 全量或指定接口后断言降级 UI，配 `request` 确认前端确实发过请求。前端自身有请求超时时把 `delayMs` 拖过阈值测超时提示。被拖慢的接口要保真实响应体时用 `action:'continue'`（见「延迟真实接口」条）。`--step-interval` / `sleep` 不要用来「等弱网过去」——一律等真实 UI 状态。
- **延迟真实接口（不改响应体）**：真实动态数据只需拖慢 / 控序时，用 `mock` + `action:'continue'` + `delayMs` 透传真实后端，**不再手写固定 bodyFile fixture**（真实数据结构变化不破 flow）；弱网三段式照用，`wait` 的 `timeout` 仍须大于 `delayMs`；要在真实响应上断数据配 `apiAssert`（`responseJson` subset 档）。`sequence` 里混排 `[{action:'continue',delayMs:50},{action:'fulfill',...}]` 可造「第一次真实但慢、第二次改答」。
- **同 URL 第 N 次请求差异化接管（轮询 / 连发场景）**：`mock` 带 `occurrence: N` 只接管第 N 次命中，其余命中全部透传真实后端（竞态断言的前置手段：先让前几次走真实、在关键一次上造指定响应）；叠 `method` / `headers` / `query` 匹配面可同 path 分流——只接管 GET 不动 POST、只接管带某参数的那次。匹配面不匹配的请求不计数也不标 `mockHit`；报告 `requestSequence.mocks[]` 的 `hits` 记该规则全部匹配命中（含放行的）。apiAssert 侧用 `query` 条件可对「同 URL 不同参数」的流量分别断响应体。
- **前端自动重试（重试次数有要求）**：`mock` 的 `sequence: [{action:'abort'},{action:'abort'},{action:'fulfill',...}]`（或 `failTimes: K`）造「失败 K 次后成功」，`request` 的 `count: K+1`（初始 + 重试恰好 N 次）/ `atMost`（上限）双保险；中间态提示往往一闪而过别硬断言，终态 + 次数断言足够；`wait` 的 `timeout` 覆盖「K 次退避 + 成功」总时长。报告网络板块自动标注重试链：前次失败（status 0 或 ≥400）后的同 URL 再发标 `重试 第n次`（`retryOf` / `retryAttempt`）、顶部 `重试：M` 计数、场景行时序链附标注；`count` / `atMost` / `not` 结果自动进网络板块检查表（`count=N` / `atMost=N` / `not=true`），可一眼对照次数要求是否满足。
- **页面依赖 / 竞态导致的重复请求**：同一接口被多发时报告网络板块时间轴直接标出——同 `method + 原始 URL` 再次出现且前次非错误 → `重复 第n次`（`duplicateOf` 指向首次）+ 顶部 `重复请求：N` 计数；前次失败后的再发归为重试而不是重复。要卡死「只发一次」写 `request count: 1`（或 `atMost: 1`，结果进板块检查表）；注意 `order` 默认只判数据依赖序，重复请求不会触发 `order` 违规（只有 `strict: true` 全序才拦）。query 值不同的请求不算同一个 key（按打码前原始 URL 判定）。
- **旧响应覆盖新状态（responseOrder 竞态断言）**：切上下文后「后发先回的旧响应把新状态盖掉」这类竞态，用 `responseOrder`（V4 F5）确定性断言而不是猜时间窗：`hold` 挂起先发的请求（冻结竞态现场）→ 走触发后发请求的流程 → `mockRelease` 补旧响应 → expectedChecks 里 `responseOrder { first: 先发锚点, second: 后发锚点 }` 缺省三令牌全查（先发起 + 重叠在途 + 逆序完成）。与 `order` 的分工：`order` 查「A 完成后 B 才发起」的数据依赖，`responseOrder` 查「两请求同时在途、完成序与发起序相反」的竞态——两者可同 flow 并用。锚点挂起中等释放再判，不用自己写等待；违规 `response-order-violation` 报告直接给两锚点 `seq` / `ts` / `finishedAt` 对照，一眼看出谁先谁后。
- **竞态挂起编排（hold / release，轮询回调泄漏 / 旧响应覆盖新状态）**：竞态类行为从「猜时间窗口」变「确定性挂起 → 走流程 → 精确释放」。三段式：①`mock` + `action: 'hold'` + `id`（配 `occurrence: N` 只挂起第 N 次命中）冻结竞态现场——命中后请求 pending、**flow 立即继续**，紧跟 `assert` 锁住「数据未变」的旧状态（如 loading / 旧文案）；②照常走会触发同类请求的流程步骤（切列表 / 切 tab / 重试按钮）；③`mockRelease` 释放队首（带 `json` 伪造「旧响应」、不带则透传真实后端），再 `wait` / `assert` 断言页面终态，配 `request count` / `order` 卡「旧响应不覆盖新状态」「释放前没有第二次请求」。要点：同一规则多次命中多次挂起用不同 `id` 各注册一条；无挂起可释放会报 `no-held-request`（把「必须先有请求被挂起」变成可断言的前置）；忘记释放不打死流程——收尾统一放行并标 `released: false`，报告网络板块挂起徽章（黄 = 已释放 / 红 = 未释放）一眼看出编排是否走完。`request` / `order` 遇挂起等释放再判，不用自己写等待。
- **轮询确定性推进（假时钟，setInterval / setTimeout 轮询场景）**：应用内轮询间隔写死、`sleep` 真实等待又慢又 flaky 时用假时钟（V4 F3）：顶层 `clock: { install: true, time? }` 或 `clockInstall` op 安装——`Date` / 定时器 / rAF 全被控、跨导航持续生效；`clockRunFor(轮询间隔+余量)` 一拍一拍推进，每拍紧跟 `assert` 断言计数 / 状态；`clockFastForward` 跳窗但**每定时器只走一拍**（造「长时间过去但只发生一次轮询」用它）；`clockPauseAt` 钉死 / `clockResume` 恢复。要点：①install 后未暂停时时钟随真实时间流动，拍距远大于步骤耗时时可免冻结，否则先 `pauseAt` 再 runFor；②跨拍边界留余量（拍距 8000 推进 8100），边界恰在窗口边缘偶发不触发；③`sleep` op 恒为真实时间——反着用它验证「真实时间流逝不触发被控 interval」（sleep 过后计数不变）；④flow 结束前停掉页面轮询（点停止按钮 / evaluate clearInterval），否则收尾网络静默等待会等满上限；⑤与竞态挂起组合见「竞态挂起编排」——hold 挂起 → clock 推进一拍 → 释放补答 → 再推进一拍断言旧回调不再发新请求。Electron（Chromium）可用，真机走查结论：boot 完成后安装不破启动、交互照常。
- **导航前打桩（initScript，应用首脚本执行前替换全局）**：`evaluate` / `setup` 都在页面加载后执行、`goto` 刷新即丢——要在应用首次脚本执行**之前**替换 `Date` / `setTimeout` / `fetch` / `XMLHttpRequest` 或往 `window` 挂测试桩，用 `addInitScript`（V4 F4）：op 形式 `{ "op": "addInitScript", "js" 或 "file" }` 写在首个 `goto` 前，顶层 `initScripts: [...]` 等价；映射 `page.addInitScript`，每次导航前主世界执行、刷新不丢（SPA 整页 reload 后桩还在）。要点：①内联 js 校验期只编译不执行，语法错 dry-run 就拦；②桩的应用侧配合——页面首跑读 `window.<桩名>` 渲染出来（能读到 = 注入先于应用脚本），断言这个渲染结果而不是直接 evaluate 桩值（后者证明不了时序）；③替换 `Date.now` 后所有依赖当前时间的 UI（倒计时 / 时间戳）都按桩时间走，注意与假时钟二选一别打架——语义上「换实现」用 initScript，「控时间流」用 clock。
- **瞬态提示（toast / loading）**：断言 / 截图紧跟触发步骤，中间不插 `sleep`；`assert` 是即时断言，渲染可能跑在前面时先 `wait` 再 `assert`。
- **输入框 + 弹出菜单（斜杠指令 / @ 引用 / 自动补全）三件套**：①唤出必须逐字触发键盘事件——`input`+`typeDelay` 或 `key` op，默认 `fill` 不触发 keydown，菜单根本不弹；②选中（Enter 或鼠标点选项）后**紧跟 `waitGone` 菜单容器**——「选中后弹窗不关」是这类最高频 bug；③继续输入补充文案，断言文案不被吞且菜单不弹回（锁定态回归）。注意：富文本 composer（contenteditable，非 `<input>`）的逐字 / 追加直接用 `input` op 正面解——`typeDelay` 逐字、`clear:false` 末尾追加（runner 键盘置尾）、默认清空是全选删除，2026-12-26 富文本修复单后全路径支持、不再需要 `key` op 逐字绕行（CJK 文案也照常可用）；鼠标点选中还要断言焦点回到输入框（选项按钮被移除后焦点掉 body，后续打字会整段丢失，2026-12-23 真机实录）。回归流样板：宿主项目 `scripts/flows/coding-slash-panel.json`（Enter 选中与鼠标点选中两条路径都覆盖）。
- **滚动条观感验证（headless 默认无滚动条）**：Playwright headless 默认带 `--hide-scrollbars`，DOM 里可滚动的容器在截图里一律看不到滚动条——判图原则是「截图什么样 = 用户看到什么样」，滚动条本身是验收点（双层滚动观感 / 占位宽度 / 布局塌陷）时，先注入样式再截：

  ```json
  { "op": "evaluate", "js": "() => { const s = document.createElement('style'); s.textContent = '::-webkit-scrollbar{width:12px;height:12px}::-webkit-scrollbar-thumb{background:#8a8f98;border-radius:6px}::-webkit-scrollbar-track{background:transparent}'; document.head.appendChild(s); return 'scrollbars-visible' }" },
  { "op": "screenshot", "name": "scrollbars-visible" }
  ```

  全局 `::-webkit-scrollbar` 样式对所有滚动容器生效，页面级 + 面板级的多层滚动条会一起显形；注入步必须紧贴验收截图之前。已知案例：双层滚动容器截图只见一条滚动条观感，注入后两层都显形（2026-12-23）。注意这是**截图验证手段**，不是页面修复——页面自身样式别动。


## 游戏场景配方（场景编排）

游戏类 UI（状态在 canvas / 闭包、键盘驱动、时序敏感）不走「找 DOM 元素断言」的路子，走**场景编排**：JSON 定义「初始局面 + 时间轴动作 + 期望结果」，游戏按 JSON 摆局面，冒烟按 JSON 演剧本。

1. **受控场景入口（游戏侧）**：`window.__scene = { apply(board), state() }`，用 `?smoke=1` 之类的 URL 门禁挂载，不带参数整段不存在。`apply` 按 JSON 摆初始局面并 stub `Math.random`（固定种子 LCG）让后续随机确定可复现；`state()` 只返回**语义视图**（`score` / `dead` / `dir`…），断言不碰内部实现结构。
2. **场景 → flow 编译器（项目侧）**：场景 JSON（`board` / `actions[{at,key}]` / `settleMs` / `expect`）编译成 flow：`evaluate` 调 `apply` → `sleep` 差值 + `key` 时间轴 → `evaluate` 读 `state()` → 每条 expect 一个「不满足就 throw」的 evaluate（落 page-error 诊断包，expected/actual 进报告）。未知 expect 字段编译期报错（拼错悄悄丢断言比失败危险）。
3. **最薄静态站适配器**：临时 http 服务 + headless Edge 开 `?smoke=1`，与 testbed 适配器同构。

时序模型有两种，按游戏选：

- **实时 tick 型**：`actions` 带 `at` 毫秒时间轴，编译成 `sleep` 差值 + `key`；expect 面是 score / dead / dir 这类演化语义。
- **回合制**：keydown 同步落定，`actions` 就是纯按键序列，**无 sleep 无截图**，没有时序漂移问题；expect 面加 `grid` 逐格对比（盘面本身是游戏语言，不算实现耦合）。

时序铁律（吃过亏的）：

- **动作点截图默认关**（场景 `capture: true` 才开）：截图耗时百毫秒级不可控，插在动作之间会把后续动作推迟若干 tick、破坏编排；要看过程图用 `--video`。
- **几何留裕量**：动作间隔按 tick 数取整且离边界 ≥2 格，容忍 setInterval 只慢不快（方格缩小 = 安全方向）。
- **断言用 AtLeast / 不变量兜随机扰动**：种子钉死后局面确定，但「种子刷出的后续食物恰在路径上」这类扰动用 `scoreAtLeast` / `foodEatenAtLeast` 兜。
- 编排型 flow 同样 `--dry-run` 只验编译 / 选择器面，时轴行为必须 batch；验收 `--repeat 3`（种子确定，应全绿）。


## 结构化配方库对照（场景探测方案 F3）

上面是**人读叙事版**配方；结构化真源在包内 `dist/src/recipes/data.cjs`（66 条配方，参数化节点模板 + dataSets 数据表），probe 物化成步骤库节点后 flow 用 `use` 序列组合（AI 链路见 `skills/smoke-case/SKILL.md`，族总表见其 `references/families.md`）。本节是 id 对照锚点——防漂移测试锁「包内数据 ↔ 本文件 ↔ families.md ↔ flow-contract.md」多头；配方散文只在节点覆盖不到的缝隙才读。

`input-text-basics` · `input-text-required-submit` · `input-rich-typing` · `input-ime-composition` · `number-input-bounds` · `email-input-format` · `password-visibility-toggle` · `input-clear-reset` · `phone-url-input-format` · `select-change-trigger` · `select-multi-tag-remove` · `cascader-linked-select` · `switch-toggle-rollback` · `tab-switch-basic` · `tab-switch-competition`（需 ≥0.5.0，降级 `tab-switch-basic`）· `submit-double-click-guard` · `dialog-open-esc-mask` · `dialog-focus-cycle` · `popover-tooltip-hover` · `context-menu-right-click` · `nested-dialog-esc-order` · `session-expired-401` · `permission-403-deny` · `logout-session-guard` · `locale-theme-switch-keep` · `upload-success-fail` · `upload-type-size-reject` · `form-mock-500-error` · `form-cross-field-validate` · `form-422-field-error-bind` · `checkbox-select-all-indeterminate` · `pagination-state-keep` · `reload-state-keep` · `list-lazy-scroll-count` · `large-list-render` · `scroll-container-visual` · `search-debounce-count` · `date-pick-boundary` · `date-range-order-guard` · `table-sort-toggle` · `table-filter-batch-expand` · `poll-until-done` · `poll-stop-on-switch` · `export-download-verify` · `open-new-tab-and-return` · `drag-sort-reorder` · `upload-drag-drop` · `copy-to-clipboard-verify` · `paste-structured-text` · `native-confirm-cancel-exec` · `ai-sse-stream-complete` · `ws-realtime-push` · `list-empty-state` · `slow-api-loading-state` · `api-auto-retry-recover` · `offline-degrade-recovery` · `combobox-trigger-select-close` · `route-detail-and-back` · `unsaved-leave-guard` · `route-404-fallback` · `delete-confirm-cancel-exec` · `inline-edit-save-cancel` · `page-load-perf-budget` · `soft-nav-transition-budget` · `responsive-viewport-switch` · `iframe-interaction-basic`
