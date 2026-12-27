# Changelog

## 0.12.2（2026-12-27）—— smoke-kit 导出包 .env.example 默认提供「按需开启」注释区

- `renderEnvExampleDotenv` 在待填变量清单后追加「按需开启」区（默认注释、不进 README 待填清单）：`SMOKE_API_TOKEN`（附 `headers.Authorization: Bearer env:SMOKE_API_TOKEN` 接线说明）与 `SMOKE_STORAGE_STATE`（附 storageState env 引用 / 文件路径两种接法）。当前用例线未声明时保持注释即可跑；需要鉴权 / 登录态的用例按注释接线后取消注释填值。
- 变量已被源 profile / 节点声明（envVars 里已存在）时不重复出现在按需开启区。
- README 第 2 步补一句按需开启区说明。JSON 模板（smoke-env.example.json）不支持注释，接线说明只写 .env.example。
- 零契约变化：flow v1 / report JSON / 三态退出码不动；新增 kit.sanitize 回归（默认提供 + 已声明去重）。

## 0.12.1（2026-12-27）—— 修复功能分组看板身份、链接与报告管理

- 看板 CLI 与 MCP 本地页共用实体报告扫描，V2 用 `group/flow` 作为稳定管理 ID；V0 / V1 旧单段、同一 flow 的多份 report-name、同名功能分组和步明细均独立识别；失败、慢步骤与 AI 摘要不再丢组。
- detail/feature href 按真实源文件与汇聚位置逐段编码，避免 V2 feature 路径重复编码；旧平铺与单层同名不覆盖，歧义管理入口只读。MCP 报告页保持只读，不跟随外部目录链接。
- 管理 API 保留 full-role 及项目白名单，严格核对 smoke-report 实体、精确单段/两段身份、路径/链接边界；平铺/单层同名拒绝歧义删除，命名报告可识别，功能组和其他场景保留；删除与汇聚串行。静态看板无尾斜杠入口仍 200，修正相对链接基座。
- 本补丁延续精确运行时依赖 playwright-core 1.65.1、ajv 8.20.0，不改 flow v1/report JSON 产出语义或三态退出码。新增三项目临时真实 Edge 链接、mock 管理、Python ASGI 及旧布局兼容回归；本地重打包，不覆盖 0.12.0。

## 0.12.0（2026-12-27）—— 架构治理：执行器拆分 + 内部类型收紧 + MCP smoke_probe + 依赖拍板（架构治理与能力补齐方案）

依赖不变：仍只有 `playwright-core`（精确锁 `1.65.1`）与 `ajv`（精确锁 `8.20.0`）。零破坏性变化：flow v1 schema、报告 JSON 字段、`0 / 1 / 2` 三态退出码契约全部不动。

### 执行器模块化（F1）

- `src/executors/playwright.cts`（2,277 行）拆为「装配壳 + 10 子模块」（`selectorEngine` / `networkState` / `perfBridge` / `diagnostics` / `actions` / `shared` / `mock` / `netAssert` / `control` / `capabilities`），单文件全部 ≤450 行；`createPlaywrightExecutor` 等对外导出与装配时序零变化（setupNetworkState → attachPageListeners → initPerfAndThrottle → 组装 → 回填 rt.executor，跨组协作经 rt 懒调用）。

### 核心内部类型收紧（F2）

- 新增 `src/types/internal.cts` 类型单源：FlowStep 45-op discriminated union、`SmokeExecutor` 接口、StepContext、请求 / 流量 / 流式 / perf / transition 条目、`StepRecord` / `RunReport` / `EnvCheckItem` / `LiveEvent` / `RepeatSummary` / `RunFlowSharedContext` 等；
- `typecheck` 护栏落地：`npm run typecheck` 同时跑 `tsconfig.json` 与 `tsconfig.build.json`（此前只检测试类型面、漏源码自身）；
- 主链路（engine + executors/playwright + mcp + report/executor 契约面）`any` 全清零，全仓 `src/` 与 `bin/` 显式 `any` 经 TypeScript AST 计数压至 237（架构治理阶段复测；动态 JSON / 校验器边界按 `Record<string, unknown>` + 逐点窄断言收口）；执行器方法使用 playwright-core `Page` / `Request` / `Response` / `Frame` / `Route` / `Dialog` / `CDPSession` 真类型；看板、报告渲染/落盘、性能/过渡汇总、步骤库及 CLI 异常边界使用共享类型。新增架构回归门禁：核心零显式 any，全源码 ≤250，执行器子模块 ≤450 行，中英文首页 ≤120 行。

### MCP 工具面补齐 `smoke_probe`（F3）

- 第 8 个 MCP 工具 `smoke_probe`：url / flow 二选一起探（借 flow 顶层 `baseUrl`），只读扫描控件 → 返回 `nodes[]` 物化索引 + `patterns` 摘要 + 产物地址（`smoke-out/probe/`，越界路径拒绝），不回传原始 matches 防爆上下文；AI 冷启动闭环（探测 → 读节点 → 写 flow → `smoke_dry_run` → `smoke_run_flow`）不再退回 CLI；入参 `headers` / `skipPreflight` / `timeoutMs`（≤120000）/ `settleMs`；探测引擎零改动。

### 依赖策略与文档口径（F4）

- **依赖保持精确锁（拍板）**：`playwright-core` 降 1.49.0 实测有假时钟 / CDP 行为差异（全量测试 1 项失败），回退并保持 `"playwright-core": "1.65.1"`、`"ajv": "8.20.0"` 不放宽范围——宿主双份安装问题由宿主升级到同一精确版本的新包解决；
- `CHANGELOG` 口径勘误：0.5–0.10 各版本「仍只有 playwright-core」修正为 `playwright-core` + `ajv`（ajv 实自 0.4.x 网络断言板块已进依赖）；
- README 分层瘦身：首页只留「30 秒定位 / 5 分钟最小闭环 / 进阶索引」，高密度内容下沉 `docs/guide.md`，新增 `docs/advanced-determinism.md`（竞态 hold·responseOrder / 假时钟 / 弱网节流 / 性能与过渡预算专题，中英同步）。双语首页均按 120 行门禁检查。

## 0.12.0（2026-12-27）—— 测试交接包 `smoke-kit`（测试交接包方案）

依赖不变：仍只有 `playwright-core` 与 `ajv`。新 CLI 是旁路能力，不动 runFlow / probe / 步骤库 / flow 契约。

### `npx smoke-kit`：测试交接包一键导出

- 交接加固：先装配暂存、扫描后发布；通过清单指纹确认旧包未改才能重导（不会读取或删除接收人的本地账号文件），同名冲突/缺失节点/无法完整扫描拒绝；节点敏感参数默认值及 use 覆盖脱敏，包依赖精确版本锁。自动扫描不能替代对业务自由文本、内联脚本、外部文件依赖的人工核对。

- **一条确定性 CLI 收口交接链路**：收集 `scripts/steps/*.steps.json`（`--steps` 显式选，逐库 `validateStepLibrary` 校验）→ 脱敏配置模板 → 渲染文档 → 装配包目录 → 黑名单安检 → zip。测试同学解压后按 README.md 三步填自己的测试账号即可开跑，零口口相传。
- **脱敏严格白名单（方案 §4.1）**：`--env` 源（缺省 `smoke-env.json`）只取字段结构——baseUrl 改 `env:SMOKE_BASE_URL`、headers 值一律 `env:SMOKE_HEADER_<头名>`（已有 `Bearer env:X` 形态保留）、storageState 统一 `env:SMOKE_STORAGE_STATE`、敏感名 / 非空参数改 `env:SMOKE_PARAM_<参数名>`、envFiles 只写 `['.env']` 模板引用；所有被引用变量自动汇总进 `.env.example` 待填清单，绝不携带真实值。
- **黑名单硬拦截**：打包前二次扫描待打包目录，命中 `.env`（`.env.example` 放行）/ `smoke-env.local.json` / `*storageState*` / `*secret*` / 明文 `Bearer` 长 token 即中止（exit 1）、不产脏包。
- **NODES.md 单源自动渲染**：由节点库直接生成中文速查表——来源徽标（项目沉淀 / probe 配方）、参数表（必填 / 默认值 / `SMOKE_PARAM_` 覆盖名）、requires / checks、probe 节点附最小 use 粘贴示例；零人工维护零漂移。
- **零依赖确定性 zip**：`src/kit/zip.cts` 用 `zlib.deflateRawSync` 手拼最小 ZIP（UTF-8 文件名 + deflate + CRC-32 查表），不调系统 zip / PowerShell，Windows / CI 输出逐字节一致（同输入同输出）。
- **`--url` 现场探测并入**：先跑 `runProbe` 把物化节点库一并收进包与 NODES.md；目标不可达 exit 2、不产出半包。
- **示例 flow 自动挑拣**：优先含 `use` 节点组合的、其次 steps 最少，挑 1–2 条；项目无 flow 时生成最小骨架（能演示 use 就演示 use）。
- **退出码**：0 成功 / 1 用法错误或安检拦截（错误带校验明细）/ 2 环境（probe 不可达）。
- 步骤库自动发现 `discoverStepLibraries` 从 `bin/run.cts` 下沉 `src/lib/stepLibrary.cts`（与 kit 共用单源，行为零变化）；`smoke-case` skill 增补交付硬门禁（探测只交节点库不许只交 `.md`）与 `smoke-kit` 路由。

## 0.11.0（2026-12-26）—— 引擎缺口全量补齐 + 配方库扩充至 66 条

依赖不变：仍只有 `playwright-core` 与 `ajv`。全部新增 op 与参数可选，既有 flow 与报告零破坏性变化。

### 引擎能力补齐（P0-1 ~ P0-8）

- **文件下载校验（`download`）**：封装 `page.waitForEvent('download')`，支持 `filename`（子串/正则）、`minBytes`、`containsText` 与 `save`；临时文件校验后自动清理，成功自动写入 `${lastDownload}`；错误 `reason`：`download-timeout` / `download-mismatch`。
- **新 Tab / 多页签切换（`expectPopup` / `switchPage` / `closePage`）**：捕获 `target="_blank"` / `window.open` 新页签并默认切焦点过去，支持按 `index` / `name` / `urlPattern` 切换，`dispose()` 自动关闭附属页签防泄漏；错误 `reason`：`popup-timeout` / `page-not-found`。
- **拖拽交互（`drag`）**：默认 `dragTo` 兼容 HTML5 DnD，带 `steps` 走平滑鼠标移动兼容 Pointer 拖拽库，`--dry-run` 同步校验 `source` 与 `target` 两端选择器；错误 `reason`：`drag-failed`。
- **系统剪贴板读写（`clipboardWrite` / `clipboardAssert`）**：Chromium 自动授予剪贴板权限，支持 `equals` / `contains` / `regex` 原生断言（允许进 `expectedChecks`）；错误 `reason`：`clipboard-mismatch` / `clipboard-denied`。
- **浏览器原生弹窗接管（`expectDialog`）**：声明式接管 `alert` / `confirm` / `prompt` / `beforeunload`，先等弹窗并处理再收口点击，避免同步阻塞死锁；错误 `reason`：`dialog-missing` / `dialog-mismatch`。
- **SSE / WebSocket 流式断言（`streamCapture` / `streamAssert`）**：补齐 `text/event-stream` 与 WebSocket 帧捕获，支持 `contains` / `json` 子集 / `minEvents` / `done` 终态断言（允许进 `expectedChecks`）；错误 `reason`：`stream-missing` / `stream-timeout` / `stream-mismatch`。
- **截图滚动条显形（`screenshot.showScrollbars`）**：截前自动注入滚动条样式、截后清理，不污染页面 DOM。
- **Probe 动态入口探测（`--probe-expand` / `--probe-setup`）**：支持安全探索非破坏性 Tab/折叠面板并合并证据，以及传入前置步骤 JSON（如先开弹窗再扫）。

### 场景配方库扩充与防漂移强化

- 结构化配方库由 24 条扩充至 **66 条**（承接新引擎能力 6 族 + 弱网/自动补全/路由导航/CRUD/性能过渡/鉴权/响应式/iframe 7 族 + 现有族 16 条高频变体），同步补齐 probe DOM 证据与模式识别规则、`smoke-case/references/families.md` 与 `smoke-flow/references/flow-contract.md` / `recipes.md`；
- 防漂移测试 `test/recipes-drift.test.cjs` 强化校验 `OP_DEFS ↔ flow-contract.md` 文档一致与全部配方 `scenarioType` 白名单合规。

## 0.10.0（2026-12-26）—— 场景探测 probe + 结构化配方库（场景探测与用例配方辅助方案）

依赖：`playwright-core` + `ajv`（口径勘误见 0.5.0，下同）。probe 是页内 evaluate 扫描、零新增依赖。probe 是旁路能力，不动 runFlow 与既有 flow 契约。

### 冒烟结果导出复制弹窗与双产物互链（V2，冒烟结果导出模板方案_V2）

- data-table 报告页新增**「复制」按钮 + 选列弹窗**：勾选要复制的列 + 拖拽排序 →「确定复制」把选中列拼成表格 HTML（含内嵌截图）直接写进剪贴板，粘贴在线文档即现成表格；只影响本次复制，不写 localStorage、不动「列 ▾」保存的视图；弹窗带「含标题」勾选（默认开，表格上方带用例名 + 日期一行）；
- 复制走离屏表格 + `document.execCommand('copy')`（用户手势内零权限，file:// 可用）；零勾选提示不关闭；execCommand 缺失 / 失败降级提示 Ctrl+A 手动复制；复制单元格文本与页面渲染同源（同一 fmt / verdict 映射）；
- **双产物互链**：带 `--report` 跑总是产出主报告 `.report.html`（按版式渲染）+ 姊妹文件另一版式（`.report.table.html` / `.report.full.html`），full 页 topbar「▦ 数据表」↔ 数据表页「完整报告」按钮互相跳转；主文件命名契约不变；
- data-table 页样式优化：页头（用例名 + 日期 + 行粒度）、粘性表头、斑马纹、行 hover、表格滚动容器；
- 「列 ▾」列管理器与浏览器全选复制两条路保留不变；报告 JSON / 判定语义 / CLI / MCP 入参零变化。

### 功能报告自动聚合（V5，通用冒烟流程Runner方案 V5）

- 带 `--report` 的 flow 属于功能清单（`scripts/flows/<slug>/<slug>.feature.json` 且 points 引用该 flow）时，run 收尾自动重产 `smoke-out/<slug>/<slug>.feature.html`：逐条跑 flow 功能报告保持最新，跑完最后一条即交付态；清单里没跑的点宽容跳过、报告标「尚未跑」（不计入功能点总数）；聚合失败只 stderr 告警，不改 run 三态退出码；`--no-feature-report` 关闭；
- 聚合核下沉 `src/lib/featureAggregate.cjs`（CLI 聚合器与 run 收尾共用）；手动聚合 `bin/feature.cjs` 与 MCP `smoke_feature_report` 保持全齐严格语义（缺任一点报告退出 1），适配交付前校验；
- `renderFeatureReportHtml` 新增可选 `missing`（缺失点名单）：「尚未跑冒烟」注记行 + 待跑 chip，不传时渲染零变化。

### 验收表格「预期结果」列（V6，通用冒烟流程Runner方案 V6）

- 功能报告验收表格新增第 3 列「预期结果」（「功能点介绍」之后）：`expected` 目标文本 + `✓/✕ 检查 N/N` 摘要（检查项结果 = 报告 `steps[]` 里 `phase: 'expected'` 的步，全部通过才判通过）；flow 未声明 expected 且无检查项给「—」占位；预期结果进表格搜索文本；注记行 colspan 7→8、列管理器 8→9。纯渲染增量，报告 JSON 契约零变化。

### 场景探测 probe（F1）

- 新 CLI `npx smoke-probe --url <页面>` 与 `smoke-run --probe <flow.json>`（借 flow baseUrl 起探）：headless 只读扫描（不点击不导航），产出 `smoke-out/probe/<host>-<slug>.probe.json` 场景清单——14 模式（input-text / input-rich / select / tab-switch / dialog / upload / form-validate / table-sort / list-lazy / search-debounce / date-picker / checkbox-group / pagination / poll-status），每条带置信度（high / medium / low）、匹配选择器（text= → testid → id → placeholder / aria-label / name / type 属性段消歧 CSS，页内唯一性回查，全不唯一退 `tag >> nth=` 兜底）与挂的配方 id；
- `SMOKE_PROBE_SKIP_PREFLIGHT=1` 测试逃生口；不可达 / 页面加载失败 exit 2（环境三态口径）。

### 结构化配方库与物化（F2）

- 包内配方库 24 条 / 16 族（输入 text·number·email 数据表 / IME 组合 / 选择 / tab 基础与接口竞争 / 连点防抖 / 弹窗开·焦点·会话过期 / 上传 / 表单 500 / 多选全选 / 分页·刷新保持 / 懒加载·大数据量 / 搜索防抖 / 日期 / 表格排序 / 轮询）：参数化节点模板 + `dataSets` 等价类·边界值数据表（`expectHint` 是提示不是断言）+ 坑注记随骨架；引用 0.5.0 引擎新 op 的配方带 `minRunnerVersion` + `fallbackRecipe` 降级引用；
- probe 自动物化：配方 × 探测证据 → `<base>.steps.json` 步骤库节点（`${selector}` 烘焙真实选择器、`${caseValue}` 首档默认、其余占位声明 null 参数、`meta.probe` 溯源），AI 只读 probe.json `nodes[]` 索引、flow 写 `use` 序列组合。

### smoke-case skill 与报告数据档（F3/F4/F5）

- 随包第二 skill `smoke-case`（用例设计：探 → 节点 → 组合 → dry-run → batch 标准链路 + 节点索引阅读法 + families.md 族总表）；安装器按 `SKILL_NAMES` 清单装两份（claude / skills-dir / agents 目标；agents 目标补 `.agents/skills/` 全量真本，足迹检测加 `.agents/`）；smoke-flow recipes.md 增「结构化配方库对照」24 id 锚点节，防漂移测试锁「包内数据 ↔ recipes.md ↔ families.md ↔ SKILL 清单」；
- use 展开溯源：`expandFlowSteps` 回传 provenance（同参相邻 use 条目各算一档）→ 步骤记录带 `use / useSeq / useParams / useMeta` → 报告「数据档汇总」块（节点 × 数据档分组、组头过 X/N 档、probe 配方标注；无 use 记录渲染零变化）；feature 功能点行与 dashboard 运行行补「档 X/N」计数；判定语义零变化；
- 步骤库契约补可选 `meta` 字段（现只认 `meta.probe`）；`input` / `type` 的 `value` 放宽收数字（步骤库整项占位的数字样数据档值会被自动转型，输入语义仍是文本，执行器统一 String 化）。

## 0.9.0（2026-12-25）—— 节流仿真 + CLS/INP（perf 方案 V2 F-A/F-B）

依赖：`playwright-core` + `ajv`（口径勘误见 0.5.0）。全部新字段可选，不带 `throttle` / `perf` 的 flow 与旧报告形状零变化。

### 节流仿真（F-A）

- flow 顶层 `throttle`：字符串档位简写（`"slow-3g"` 等价 `{ "profile": "slow-3g" }`）或对象。内置档位 `slow-3g`（400ms RTT / 51200 B/s 上下行）/ `fast-3g`（150ms / 200000 下行 / 93750 上行）/ `offline`（真断网）；自定义 `{ download, upload, latency }`（字节/秒、毫秒）与 `profile` 互斥（校验拒绝）；`cpu` 正数降速倍率可叠加。
- 机制：首个 goto 前经 CDP `Network.emulateNetworkConditions` + `Emulation.setCPUThrottlingRate` 生效、跨导航持续（Chromium 线）；应用失败在首个 goto 步报 `throttle-failed`，不静默跑成无节流。作用于真实网络层——mock `route.fulfill` 不经网络不受影响（弱网 + mock 可组合）；`--dry-run` 忽略。
- 报告顶层按需署名 `throttle: { profile?, offline?, latency?, download?, upload?, cpu? }`；HTML meta 行与「加载性能」板块顶部注记档位。

### CLS / INP 交互指标（F-B）

- 与加载指标同一条 init 注入面采集（buffered PerformanceObserver），**flow 收尾统一采一次**：`cls`（layout-shift 无输入条目求和，简化口径）、`inpMs`（event timing `durationThreshold: 40` 的 p75 近似，无真实交互恒 null）、`longTasks`（计数）。
- `perf.budget` 白名单扩 `cls / inpMs`：交互级在 flow 收尾判定，超预算整个 run 判 fail（不占 `failedStep`，violations 挂 `perf.interaction.violations`，exit 1）；null 不判。
- 报告 `perf.interaction: { cls, inpMs, longTasks?, violations? }`（整段未采到挂 null）；HTML「加载性能」板块内交互子块（格子 + budget 判定；null 渲染「未采到」注记）；Electron 离屏窗口无渲染帧 → interaction 按 null（FCP 门：整个 run 无 FCP 即置 null，无渲染 ≠ 无抖动报 0）。
- `--repeat`：interaction 跨遍中位（cls / inpMs 中位、longTasks 中位取整；任一遍没采到整体置 null）并重算交互 violations。

### 真机勘误注记

- Chrome scroll anchoring：滚动态下视口锚点之前插 DOM 的位移被滚动补偿吸收、采不到——需要稳定采到 CLS 的场景把注入放在 scrollY=0（或锚点之后可视区）；注入须晚于输入 500ms（recent input 判定窗口），click 回调内的布局改动会被 hadRecentInput 排除。
## 0.8.0（2026-12-25）—— SPA 软导航度量（transition，SPA软导航度量方案 F1–F4）

依赖：`playwright-core` + `ajv`（口径勘误见 0.5.0）。全部新字段可选，不带 `transition` 的 flow 与旧报告形状零变化。

### transition op（F1/F2）

- 新 op `transition`：显式圈定一次软导航 / 交互过渡——`{ "op": "transition", "target", "settle", "budget"? }`。语义：页面内 `performance.now()` 打点 → 点击 target → settle 条件满足 → 止表，`settleMs` = 触发到落定的毫秒数（页面内语义时间，与 perf 口径同源）。
- `settle` 必填且 `quietMs` / `selector` 至少其一（都不写校验拒绝）：`selector` = 落定锚点元素出现（locator waitFor visible）；`quietMs` = 网络 + DOM 双静默窗口（复用 stalled 检测口径，quiet 窗口本身计入 settleMs）；都写 = 都满足。`budget.settleMs` 可选（单次判定，超标该步 fail：reason `transition-budget`，exit 1）。settle 永不满足 → `transition-settle-timeout`。
- 与 `page.clock` 假时钟同用 `performance.now` 被接管 → settleMs 失真，budget 跳过 + `clockDistorted` 标注（沿 perf 口径）；`--dry-run` 跳过不执行（只做 schema 校验）。

### 报告（F3）

- 报告顶层按需 `transitions: [{ stepIndex, trigger, settle, settleMs, budget?, violation?, clockDistorted? }]`（无 transition 的 flow 不出现，旧报告零变化）；HTML 报告附「过渡耗时」板块（trigger / settleMs / settle 条件 / ✓ 达标 / ✕ 超预算）；data-table 版式「过渡耗时」列（reportOptional）。
- `--repeat N`：展示取跨遍**中位数**（按 `stepIndex` 对齐、重算 violation，遍数不一致对齐不上的丢弃）；budget 判定按遍（沿用「结论一致才 pass」）。

## 0.6.0（2026-12-25）—— 页面加载性能（perf 方案 F1–F4）

依赖：`playwright-core` + `ajv`（口径勘误见 0.5.0）。全部新字段可选，不带 `perf` 的 flow 与旧报告形状零变化。

### 采集（F1）

- flow 顶层 `perf: true`（只采集）或对象：每次 `goto`（load 完成）采一条导航——`ttfbMs` / `dclMs` / `loadMs`（Navigation Timing v2）、`fcpMs` / `lcpMs`（首 goto 前 `addInitScript` 注册 buffered PerformanceObserver）、`resourceCount` / `transferKB` / `slowest[]`（resource 汇总，`slowestTopN` 默认 5）。
- SPA paint 补采：脚本渲染首屏常在 load 后才绘制，paint 指标未出现时有限补采（≤1.5s）；跨域 / mock fulfill 资源不外泄 transferSize 标 `transferKBApprox`；`page.clock` 假时钟同用标 `clockDistorted`；Electron 离屏窗口无 paint 帧（fcp/lcp 恒 null）。

### 预算断言（F2）

- `perf.budget` 键白名单 `ttfbMs / fcpMs / dclMs / loadMs / lcpMs / resourceCount / transferKB`（正数）；任一超标该 goto 步判失败（reason `perf-budget` + violations 明细，exit 1，不新增退出码）。

### 报告（F3）

- 报告顶层按需 `perf: { budget?, clockDistorted, transferKBApprox, navigations[] }`；HTML「加载性能」板块（指标格子 + ✓/✗ 预算判定 + 最慢资源表）；`--repeat` 按 stepIndex 对齐取中位数、重算 violations（budget 判定按遍）；data-table 版式「加载性能」列（reportOptional，无 perf 不出现）。

## 0.5.0（2026-12-25）—— 竞态确定性能力包（V4）

依赖：`playwright-core` + `ajv`（2026-12-26 口径勘误：`ajv` 自 0.4.x 网络断言板块就已进入 dependencies，本条及 0.6–0.10 的「仍只有 playwright-core」表述有误；运行时依赖一直有两个）。全部新字段可选，V1 flow 零改动兼容。

### mock 增强（V4 F1）

- mock 匹配面：`method` / `occurrence`（≥1，只接管第 N 次命中，其余放行真实后端且不计数）/ `headers` / `query`——同 path 的 GET / POST、同 URL 不同参数可分开接管。
- 新 action `continue`：延迟透传真实后端（`delayMs`），不改响应体——真实动态接口要拖慢 / 控序不再手写固定 body fixture（`sequence` 项同样支持）。
- `apiAssert` 新增 `query` 条件（URL query 参数子集断言）。

### 竞态挂起与释放（V4 F2）

- mock 新 action `hold`（必须带 `id`）：命中后挂起请求、flow 立即继续。
- 新 op `mockRelease { id, status?, json?|bodyFile?, headers?, delayMs? }`：释放挂起队首（带响应字段伪造响应，不带透传真实后端）；无挂起报 `no-held-request`；flow 结束未释放的统一放行并标 `released: false`。
- `request` / `order` 断言遇挂起请求等释放再判；报告挂起条目徽章（已释放黄 / 未释放红）。

### 假时钟（V4 F3）

- 顶层 `clock: { install: true, time? }` 或 op `clockInstall`；操作 op `clockFastForward`（跳窗，每定时器每次一拍）/ `clockRunFor`（逐拍推进）/ `clockPauseAt`（钉死）/ `clockResume`。
- `Date` / 定时器 / rAF / performance 全被控，跨导航持续生效；`sleep` op 恒为真实时间。Electron（Chromium）可用。

### initScript 导航前注入（V4 F4）

- op `addInitScript { js | file }` 与顶层 `initScripts: [...]`：每次导航前主世界执行，`goto` 刷新不丢；内联 js 校验期只编译不执行。

### responseOrder 并发乱序完成断言（V4 F5）

- 新 op `responseOrder { first, second, expect? }`（expectedChecks 检查）：锚点 `{ urlPattern, method?, occurrence? }`；令牌 `first-starts-before-second` / `second-finishes-before-first` / `second-starts-before-first-finishes`，缺省三条全查；锚点挂起中等释放再判；违规带两锚点 `seq` / `ts` / `finishedAt` 对照。

### 报告

- mock 规则摘要带 `id`；请求条目带 `held` / `heldId` / `released` / `releasedBy`；HTML 网络板块挂起徽章。

## 0.4.6 及以前

见 npm 版本历史与仓库内方案文档（V1–V3 线：mock 延迟 / sequence / failTimes、live 控制通道、网络断言与接口契约板块、步骤库与参数化、远程线、Electron 录屏等）。
