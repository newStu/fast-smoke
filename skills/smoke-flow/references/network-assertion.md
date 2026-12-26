> smoke-flow skill 按需参考。本文件由单体 SKILL.md 原文拆出（内容逐字保留）；
> 改契约 / 配方时先改这里并同步 SKILL.md 索引行，两份 skill 副本（包源 + 各项目已装）要一起改——包源仓 `npm run skill:sync` 一键同步，不再手工逐项目 `install-skill --force`。

# 网络断言（请求时序 / 契约断言，独立能力板块）

## 网络断言（请求时序 / 契约断言，V3 R2/R4，独立能力板块）

> 网络类断言独立成板块：`request` 次数断言 + `expectedChecks` 的 `order / forbid / paramDep` + `apiCapture / apiAssert`。**不要写负向 `evaluate` 或靠 `sleep` 猜时序**。报告同样独立「网络断言」板块（环境与 mock 摘要、可展开时间轴、违规高亮、`requestSequence` JSON 字段）；feature / dashboard 聚合时精简时序链跟随各自场景行，不堆顶部大表。

**选哪个**：只等请求发生 / 只看状态码 / 次数 → `request`；要断言响应体 / 请求体 / 请求头 / 响应头 → `apiAssert`（配 `apiCapture`，完整流量落 `smoke-out/<需求|tmp>/<flow>/traffic/run-<n>/`）；两者可同 flow 并用。

**`responseOrder` 与 `order` 怎么选（V4 F5）**：`order` 查**数据依赖序**（A 响应完成 → B 才发起，B 不等 A 会坏的场景）；`responseOrder` 查**竞态**——两请求同时在途、后发先回覆盖状态（旧响应不覆盖新状态）。写法：`{ "op": "responseOrder", "first": { "urlPattern", "occurrence?" }, "second": { ... }, "expect?" }`，令牌 `first-starts-before-second` / `second-finishes-before-first` / `second-starts-before-first-finishes`（缺省全查 = 完整「重叠且逆序完成」语义）；锚点按 ts 序取第 occurrence 条（`first-starts-before-second` 需要发起间隔可分辨——同 tick 连发的事件到达序亚毫秒可互换，这种场景错开发起或改用其余两令牌）。确定「旧响应被新状态覆盖」的编排：`hold` 挂起先发请求 → 触发后发请求 → 释放旧响应 → `responseOrder` 断言逆序完成；违规 `response-order-violation` 带 `actual.first / actual.second` 的 `seq` / `ts` / `finishedAt` 对照。

**语义口径：只断言「数据依赖序」，不断言时间轴**

- `order`（放 `expectedChecks`）：`{ "op": "order", "urls": ["/api/a", "/api/b"] }`；锚点 = 前者按**响应完成时间**、后者按**请求发起时间**；链式 `["A","B","C"]` 展开逐对约束；违规 reason `request-order-violation`（`actual.violations` + `actualSequence`）。
- 写 `order` 前问「B 不等 A 会坏吗？」——会坏才写；并行竞速 / 预取 / 重试顺序不同是正常现象，**多发默认不失败**，不靠 `order` 拦。完整时间轴逐条比对用显式 `strict: true`（默认关，仅确定性管线用）。
- `forbid`：`{ "op": "forbid", "urlPattern": "/api/deprecated" }` 禁止请求一次都不出现（出现即 `request-forbidden`，`actual.matched` 列出命中条目）。
- `paramDep`：`{ "op": "paramDep", "request": "/api/detail", "from": "/api/list", "field": "items[0].id", "in": "query.id" }` —— B 的请求携带 A 响应字段值；`from` 响应体自动隐式捕获（无需另写 `apiCapture`）；`in` 支持 `query.<名>` / `body.<路径>` / `body`（原文子串）；失败 `param-dep-mismatch`。`query.*` 按字符串比较。
- 次数断言放 `request`：`count`（恰好 N）/ `atLeast`（≥N）/ `atMost`（≤N，隐含 ≥1）/ `not: true`（命中数必须为 0）。缓存 / 去重会让二次运行不发请求时用 `atLeast: 1`，别写精确 `count`。

**mock 增强（R4）**：`delayMs`（fulfill 延迟，弱网主手段——`wait` 的 `timeout` 必须大于它）；`sequence: [{action,status?,json?,bodyFile?,delayMs?}, ...]` 按命中次序分支（超出沿用最后一项，用于测前端自动重试）；`failTimes: K` 前 K 次 abort 后恢复（与 `sequence` / `json` / `bodyFile` 互斥）。mock 响应仍被网络捕获，`requestSequence.mocks[]` 记规则与 `hits`。

**mock 匹配面与透传（V4 F1）**：mock 支持匹配面 `method` / `occurrence`（≥1）/ `headers` / `query`——匹配面不匹配的请求直接放行真实后端且不计数（同 path 的 GET / POST 可分开接管；`occurrence: N` 只接管第 N 次命中，其余全部放行）；`action: 'continue'` + `delayMs` = 延迟透传真实响应——真实动态接口要拖慢 / 控序时不再手写固定 body fixture（`sequence` 项的 action 同样支持 `'continue'`，可造「先慢后改答」；continue 带 json / bodyFile / status 是死配置，校验期拒绝）。`apiAssert` 新增 `query` 条件：URL query 参数子集断言（值字符串全等；是断言条件不是候选过滤，side 记 `request`）。报告 `requestSequence.mocks[]` 匹配面只记形状（`method` / `occurrence` / `hasHeaders` / `hasQuery`），头与 query 的值不进报告。

**竞态挂起与释放（V4 F2）**：`mock` + `action: 'hold'` + `id`（必填）命中后挂起请求（页面侧 promise pending），**flow 立即继续**——先冻结竞态现场再走流程；`{ "op": "mockRelease", "id", "status?", "json?"/"bodyFile?", "headers?", "delayMs?" }` 释放该规则当前挂起的第一个请求（带响应字段则伪造响应，不带则透传真实后端）；无挂起报 `no-held-request`。同一规则多次命中需多次挂起时用不同 `id` 注册多条规则（或配 `occurrence` 只挂起第 N 次）。断言联动：`request` / `order` 遇挂起中的请求等释放完成再判（沿用各自 timeout），不把 in-flight 当失败；flow 结束仍有未释放挂起时统一放行真实后端（防进程悬挂），报告条目标 `released: false`（红色徽章）、正常释放标 `released: true`（黄色 `挂起→已释放` 徽章），`finishedAt` 补在释放后。报告 `requestSequence.mocks[]` 带规则 `id`。

**假时钟与时序确定性（V4 F3）**：应用内 `setTimeout` / `setInterval` 轮询间隔写死、只能真实等待时，用假时钟把观察窗变成确定性推进——顶层 `clock: { install: true, time? }` 或 `clockInstall` op 安装（`Date` / 定时器 / rAF 全被控，跨导航持续生效）；`clockRunFor { ms }` 一拍一拍推进轮询、`clockFastForward { ms }` 跳窗（每定时器一次）、`clockPauseAt { time }` 钉死 / `clockResume` 恢复。推荐节奏 = `hold` 挂起关键请求 → 走流程 → `clockRunFor(轮询间隔)` 推进一拍 → `mockRelease` 补答 → 再推进一拍断言旧回调不再发新请求。契约注记：`sleep` op 恒为真实时间（driver 侧等待）；install 后未暂停时时钟随真实时间流动，精确拍数断言用 runFor 或先 pauseAt；跨拍边界留余量（拍距 8000 推进 8100），边界恰在窗口边缘偶发不触发；flow 结束前停掉页面轮询（如点停止按钮），否则收尾网络静默等待要等满上限。

**apiAssert 两档 JSON 匹配**：`mode: 'subset'`（默认：对象子集 + 数组位置前缀；真实后端首选，id / 时间戳可变）/ `'exact'`（完全匹配，mock 或稳定 fixture 用）；头断言 `headers` / `requestHeaders` 头名大小写不敏感、值子串包含（不区分大小写）；`responseContains` / `requestContains` 原文子串。失败 `api-request-missing`（无候选）或 `api-assert-mismatch`（`actual.mismatches[]` 带 `$.path` 与期望 / 实际，`trafficFile` 指向原始流量文件）。

**接口契约文档（P2，flow 含 apiCapture / apiAssert 自动产出，失败也产）**：收尾写 `smoke-out/<需求|tmp>/<flow>/<name>.api.json`（机器可读）+ `smoke-out/<需求|tmp>/<flow>/<name>.api.html`（自包含彩色页）——前端发了什么 / 后端返回什么，每字段按 🟢 已断言 / 🟠 未断言 / 🔴 不符 / ⚪ 非 JSON·二进制 着色（口径是「断言是否覆盖」，不是「前端是否用到」）；敏感头打码；小 body（≤1 MiB）内嵌 JSON 树、大 body 只给大小 / 类型并链到 `<name>/traffic/run-<n>/` 原始文件。AI 排查契约失败先读 `.api.json` 再按需读 traffic 原文；报告页服务静态托管可直接点开 HTML。

**常见坑**

- `mock` / `apiCapture` 放在触发请求的步骤之前；SPA 首屏请求要触达需整页 reload 时在 `goto` URL 加查询参数（同 mock 坑）。
- `apiCapture` 省略 `urlPattern` 捕获全部 xhr/fetch（落盘量大，尽量写精确路径）；只写 `apiAssert` 也会隐式捕获其 pattern（含首屏）。
- 断言用打码前真实值比对；流量 meta / 报告中敏感头（`authorization` / `cookie` / `set-cookie` / `x-api-key` 等）写 `***`，URL query 值打码；请求 / 响应体原样完整落盘不截断（≥1MiB 标 `large`、≥100MiB 标 `huge` 并 stderr 告警）。
- `apiAssert` / `request` 默认 timeout 10s（慢接口调大）；`--repeat` 每遍独立 `traffic/run-<n>/`，报告以第一遍为准。
- `report.requestSequence`：`{ total, entries:[{seq,url,method,status,ts,finishedAt,mockHit?,mockPattern?,occurrence?,duplicateOf?,retryOf?,retryAttempt?,held?,heldId?,released?,releasedBy?}], mocks:[...], checks:[{op,ok,detail?,reason?,expected?,actual?}] }`（仅 flow 用网络断言能力时出现；旧 flow 报告形状不变）。
- **重复 / 重试标注（报告自带，不用自己写断言才能看）**：同 method + 原始 URL 再次出现——前次非错误（成功 / 未完成）标 `重复 第n次`（`duplicateOf` 指前条 seq），前次失败（status 0 或 ≥400）标 `重试 第n次`（`retryOf` + `retryAttempt`）；时间轴徽章、顶部 `重复请求 / 重试` 计数、场景行时序链都带。`request` 次数断言（`count` / `atMost` / `not`）结果自动进网络板块检查表，可和重试时间轴对照；要卡重试上限用 `atMost`，要「初始 + 重试恰好 N 次」用 `count`。

