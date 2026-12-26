---
name: smoke-flow
description: 用 fast-smoke 给 UI 功能写/跑冒烟流程（flow JSON）时使用——覆盖真流程生成（节点盘点 → 步骤库模板 → flow 拼装）、batch / dry-run / live 交互、mock 拦截、trace 排查、失败诊断包阅读、AI 收尾判图，以及交付 / 验收选项提醒（HTML 报告 --report、关键节点截图、--video / --trace / --repeat 等影响面选项）与契约速查（fast-smoke + 项目 scripts/smoke-adapter.cjs + scripts/flows/*.json + scripts/steps/*.steps.json）。只要用户说「冒烟一下这个页面 / 给这个功能写冒烟 / 写个冒烟 flow / 步骤库 / 跑个 smoke flow / live 看看卡在哪 / mock 个接口测错误态 / dry-run 验一下选择器 / 判图 / 出冒烟报告」，就先用本 skill；非 UI 的模型行为面真机冒烟不属于本 skill。
---

# smoke-flow —— 用流程 JSON 做 UI 冒烟

> 工具：`fast-smoke`（npm 包 `node_modules/fast-smoke/`；唯一第三方依赖 `playwright-core@1.65.1`）。
> 完整用法与契约：`node_modules/fast-smoke/README.md`。
> 公共核零项目知识：适配器与 flow 归各项目所有。安装 npm 包即装好本 skill（按项目足迹落位：Claude Code 装 `.claude/skills/smoke-flow/SKILL.md` 完整版；AGENTS.md / Cursor / Copilot / Gemini 等写指向包内 `skills/smoke-flow/SKILL.md` 的指针区块；`npx smoke-init` 也会确保它在位，`--force-skill` / `npx smoke-skill --force` 更新，`npx smoke-skill --print` 查路径）。

**按任务找章节**（正文高频流程 + `references/` 按需读；参考文件按任务取用，不要整包塞进上下文）：

| 任务 | 读哪里 |
| --- | --- |
| 写新 flow | 正文「两种使用场景」→「三阶段写 flow」→「工作流」+ `references/flow-contract.md`（op 速查）+ `references/recipes.md`（场景类型 / 配方） |
| 建 / 用步骤库 | `references/steps-library.md` |
| 网络断言（顺序 / 契约 / mock 造错态 / 匹配面 occurrence·method·headers·query / continue 透传） | `references/network-assertion.md` |
| 交付 / 验收选项（--report / --video / --repeat 等） | `references/options-and-delivery.md` |
| 远程线（零项目文件跑测试环境 / 免登录） | `references/remote-line.md` |
| 失败 / 卡死排查 | `references/triage.md`；交互式探查 `references/live.md` |
| 收尾判图 | 正文「收尾判图配方」 |
| 游戏场景编排 | `references/recipes.md`（游戏节） |
| MCP 接入 | `references/mcp.md` |

## 红线（先过一遍）

- **flow 文件按代码对待**：`evaluate` 可执行任意页面 JS，跑别人给的 flow 前先读一遍。
- **只碰临时数据**：适配器负责临时 profile / 临时资料根 / 临时 userData，用完即删；不要指向用户真实数据目录。
- **不改存量手写冒烟**（`scripts/*-smoke.cjs`、`ui-smoke.cjs` 等继续有效）；新冒烟写 flow。
- 产物（报告 / 截图 / `.live.jsonl` / `trace.zip` / `.api.*`）**按需求分文件夹**（V2）：`scripts/flows/<需求slug>/<flow>.json` 落 `<cwd>/smoke-out/<需求slug>/<flow>/`，flows 根目录临时 flow 落 `smoke-out/tmp/<flow>/`（需求归属 = 目录结构，功能报告 `<需求slug>/<slug>.feature.html` 与 flow 文件夹同层），仅本机，**不进库**。
- **功能报告自动聚合（V5）**：带 `--report` 跑属于功能清单的 flow（`scripts/flows/<slug>/` 下有 `<slug>.feature.json` 且 points 引用它），run 收尾自动重产 `<slug>.feature.html`——不用再手动跑 `bin/feature.cjs`；清单里没跑的点宽容跳过、报告标「尚未跑」；`--no-feature-report` 关闭；手动聚合（`bin/feature.cjs` / MCP `smoke_feature_report`）保持全齐严格语义，用于交付前校验。
- `evaluate` / control 通道是工具合法的逃生舱；不要为了一个选择器大量改业务组件（打点 `data-testid` 仅限高频/图标类锚点，且一个打点当轮要被 flow 消费）。

## 开工前先向用户确认交付选项（调用本 skill 即提醒）

动笔 / 开跑前用一句话向用户确认这次要开哪些（用户没特别要求就按**默认组合**）：

- **HTML 报告 `--report`**：默认**必带**（交付 / 验收都交 `smoke-out/<需求|tmp>/<flow>/<name>.report.html`；MCP `report: true`）。
- **数据表版式 `--report-style data-table`**：默认**关**（默认 `full` 完整报告）——用户要「冒烟结果表 / 汇总表 / 贴在线文档」时开：单张干净数据表 + 列管理器（页面里显隐 / 调序 / 改名列，记忆保持）+ 复制弹窗（「复制」按钮 → 勾列 / 拖拽排序 → 确定 → 直接进剪贴板，只影响本次复制），浏览器全选复制也可直接粘贴进腾讯在线文档；行粒度 `--report-rows detail|summary`，列默认集 `--report-columns` 或项目 `scripts/report-export.json`（可用列清单见 contracts「可用列说明」）。
- **关键节点截图**：默认**开**——在 flow 关键阶段写 `screenshot` 步骤（派发、弹窗打开、筛选 / 搜索、空态、终态各一张，不要每步都截）；`final.png` / `fail-step<N>.png` 自动必截、无开关。
- **过程录屏 `--video`**：默认**关**——只在用户要录屏 / 验证动画、闪烁、滚动类问题时开（浏览器线 + Electron 线都支持，2026-12-23 起；Electron 线 CDP screencast 主路线、失败自动降级不录制）。
- **`--trace`**：默认**关**——只在排查失败 / 卡死时开，体积大。
- **`--repeat 3`**：验收 / 归档前**开**，日常迭代跑 1 遍即可。
- **环境身份（R6）**：跑测试 / 预发等多环境时带 `--env-label <标签>`（进报告顶部与 JSON）；要独立报告文件名再带 `--report-name <名>`（默认 flow 名，重跑会覆盖）。

## 两种使用场景（先判断调用方）

| 场景 | 步骤库 | flow 写法 | 跑法 |
| --- | --- | --- | --- |
| **开发自用**（写 flow / 接页面 / 调选择器 / 一次性回归） | **可有可无**：直接 inline `click` / `input` / `assert` / `wait` 等 op 完全允许；复用多了再抽模板 | 任意合法 op | `npm run smoke -- scripts/flows/<name>.json --report` |
| **测试使用**（测试同学跑用例 / 给测试写用例 flow / 把测试用例落成冒烟） | **必须有步骤库**：项目 `scripts/steps/*.steps.json` 非空或显式 `--steps`；没有就停下找开发要，或按阶段 2 先建节点模板并请开发确认——**不能凭感觉写裸选择器** | setup / steps **只允许步骤库节点 `{"use":"步骤名"}`**（另允许 `screenshot` / `log`）+ 顶层 `expected` / `expectedChecks`；不写裸 `click/input/assert/...` | 加 `--require-steps`（MCP：`requireSteps: true`）把关：缺步骤库或出现裸 op 直接校验失败；先 `--list-steps` 看可用节点 |

## 三阶段写 flow：节点盘点 → 节点模板 → 拼 flow

页面冒烟不要直接开写 steps；先节点化，再模板化，再拼装。**节点 = 一个可复用的业务 / 交互动作**（带前置条件与预期），不是一条 op 的别名。

### 阶段 1：盘点功能节点

先读需求 / 用例 / 源码，列出要覆盖的**节点清单**（节点名 / 类型 / 入口或前置条件 / 选择器依据 / 预期）。**先查已有步骤库**：看项目 `scripts/steps/*.steps.json`（有就 `run.cjs --list-steps` 自动发现，列可选步骤名 / 参数 / requires / 说明），能复用的节点直接用 `use`，不重复造；没有再进入阶段 2 新建模板。类型至少覆盖：

| 类型 | 例子 | 处理要点 |
| --- | --- | --- |
| 常驻节点 | 列表行、筛选框、按钮 | 打开页面即可操作；模板参数化（行文案 / 关键词） |
| 入口触发节点 | 点「新建」出弹窗、hover 展开菜单、滚动加载 | 节点含触发动作 + 等容器出现；hover 用 `move` 再点；容器出现后的选择器限定在容器内 |
| 依赖节点（弹窗 / 抽屉内） | 弹窗里的输入框、保存按钮 | 前置节点 = 打开弹窗；模板显式 `wait` 容器可见，**不能只靠 `requires` 顺序**；操作完给关闭节点（× / Esc）恢复页面，避免污染后续节点 |
| 瞬态节点 | toast、loading、一次性提示 | 出现即走：紧接断言 / `evaluate` 抽文本 / 截图，下一步前不要先 `sleep` 或长 `stepInterval`，否则会错过 |
| 异步节点 | 接口返回后出现的行 / 空态 | 入口条件 + 内容级 `wait` / `request`，不要用 `sleep` 猜时间 |
| 条件 / 状态节点 | 筛选后空态、权限隐藏、分页 | 先构造状态（选择 / 清空 / 搜索），用完恢复；写清前置状态 |

输出：节点清单与依赖链，例如「打开弹窗 → 弹窗内表单 → 保存 → 关闭弹窗」。

### 阶段 2：编写节点基础模板与说明

把复用节点写成 `scripts/steps/<feature>.steps.json`（契约见 `references/steps-library.md`）。**动手前先提醒用户**：说明要建哪个文件、建议哪些节点（名称 / 参数 / `requires`），等用户确认再落文件。

- 一个节点 = 一个有业务语义的步骤条目（`steps` 可多条 op）；`description` 写清「前置条件 / 进入方式 / 作用范围 / 失败看什么」；
- `requires` 只保顺序、不保状态：依赖节点（如弹窗内节点）模板自己显式 `wait` 入口容器可见，选择器限定在容器作用域内（如 `.modal` 内），避免匹配到背景同名元素；
- 可变项（行文本、关键词、期望值）走 `params`，不把用例数据写死；共用节点只留一个模板，flow 不复制选择器；步骤库内不允许嵌套 `use`；
- 瞬态节点模板内先断言 / 截图再收尾，不依赖后续步骤补拍；
- **简单页例外**：≤5 步、无复用节点且为**开发自用**的页面可跳过阶段 2，直接 inline op + `expectedChecks`；**测试使用不可跳过**（必须步骤库；没有就先建模板并请开发确认）。

### 阶段 3：用节点编写页面冒烟 JSON

- flow 顶层写 `description`（内容介绍）+ `expected` / `expectedChecks`（用例预期结果，见验收纪律 7）；
- 步骤按节点依赖顺序拼：入口节点 → 依赖节点（弹窗内节点紧跟入口后、用完关闭）→ 关键节点 `screenshot`（弹窗打开 / 空态 / 错误 / 终态各一张，不要每步都截）；可复用节点用 `use`，页面特有节点 inline；
- 依赖弹窗 / 展开态的节点，入口节点必须在同一 flow 里先执行；`--dry-run` 对「依赖点击后才出现」的只读节点会挂起，属预期语义——整条验收跑 batch；
- 写完先 `--dry-run` 验选择器，再 batch 全链 + `--report`，验收 `--repeat 3`；**测试场景跑法固定加 `--require-steps`**（MCP：`requireSteps: true`），缺步骤库 / 出现裸 op 会直接拦下。

## 验收纪律（每次冒烟必守）

> **硬要求（2026-12-22）：冒烟必须把详情说清楚**——flow 顶层 `description` 写清「测哪个页面/功能 + 做了什么操作 + 验证了什么」，不能只留 flow 名或指标日志；用户给了目标就写 `expected` 并拆多条 `expectedChecks`（带 `label`/`message` 可读结论）；功能清单 `*.feature.json` 顶层写 `description`、每个 `points[].desc` 写清该功能点的场景与验证点。报告列表的内容介绍列 / 功能验收表格 / 详情页全靠这些内容，写不清用户不知道你在冒什么。（V6 起）功能验收表格新增「预期结果」列：直出 `expected` 文本 + `✓/✕ 检查 N/N` 摘要——flow 不写目标，交付表格这列就是「—」。


写 flow / 步骤库时必须按这套验收强度，不满足视为流程没写完（真实案例：搜索跳转只等标题文本被面板残留文本骗过 PASS，其实没跳转）：

1. **强验收等「真实内容」**：跳转类动作先 `waitGone` 旧界面特征（如命令面板输入框消失），再等**业务内容**渲染（列头、文件行、业务文案），加载态/骨架屏/残留文本不算通过。
2. **输入必须带值校验**：凡 `input` 写入，紧跟一条 evaluate 断言输入框 value === 期望值（展开期 `${param}` 已代入）。
3. **最终断言走内容级**：截图前用 evaluate/组合断言页面文本包含业务特征（如列头「文件名」+ 文件行 `.wav`/`.md`），不是只等某个元素 visible。
4. **数据参数用精确值**：宽泛词会撞竞速型 UI（多来源搜索分组按返回先后渲染）造成假失败；流程里 keyword/文件名等用精确值，换数据走 `--param` / use 条目字段，不改编排。
5. **可复用的场景落步骤库**：同一应用的场景写成 `*.steps.json`（`requires` 串依赖、`params` 带默认或 `null` 必填），flow 只写 `use` 组合，放项目 `scripts/steps/` + `scripts/flows/` 随代码走。**新建 / 扩充步骤库前先提醒用户**：列出建议的步骤名 / 参数 / `requires` / 落点文件，用户确认后再写，不静默新建。
6. **交付必带 HTML 报告**：验收 / 交付跑一律加 `--report`（`npm run smoke -- scripts/flows/<name>.json --report`，`--repeat 3` 同带；走 MCP 服务则 `smoke_run_flow({ flow, report: true })`），跑完把 `smoke-out/<需求|tmp>/<flow>/<name>.report.html` 连同 `smoke-out/<需求|tmp>/<flow>/<name>.json` 与截图一起交给用户；只给 JSON / 截图不给 HTML 报告视为没收尾。HTML 报告在场景表格前有判定标记：**通过**（`✓`，确定成功）/ **失败**（`✕`）/ **无法识别**（`?`：环境挡板、dry-run、stopped），场景详情不复述「通过」。
7. **用例预期结果提前写进 flow（`expected` / `expectedChecks`）**：flow 顶层 `expected` 写人可读的预期结果（**可以是测试给的模糊原文**，不要求精确文案），`expectedChecks` 写只读检查 op 数组——`assert`（内容级 `exists/hidden/text/contains/count`）、`evaluate`（自定义谓词，不满足 throw）、`request`（接口检查）；runner 在 steps 跑完后自动执行（`phase:'expected'`，计入 `steps[]` 与 `failedStep`），**全部通过才 `pass:true`**。只写 `expected` 不给 `expectedChecks` 合法（仅预期说明，判定按 steps，HTML 标「未提供 expectedChecks」）。模糊预期处理：优先拆成具体可判定的内容级 `assert`（能从前端源码提取的文案/结构）；写法/状态类不确定的用 `evaluate` 或 `request`；仍无法落成检查的先和测试确认或记入待确定点，**不要硬编造精确文案**。报告 JSON 带 `description`（有写时）/ `expected` / `expectedChecks`，HTML 报告固定有「检查功能介绍」板块 + 带「是否通过」列的「用例预期结果」表（满足 / 未满足 + 逐条检查），无目标时提示在 flow 顶层补写。**有目标就拆多条 `expectedChecks`**（每条带 `label` / `message` 可读结论，多个检查项分条写，不要只写一条 `expected` 文本）；同时写 `description` 让报告列表「内容介绍」列说清这条在测什么（未写时回退 `expected` → 首条 `log` → 步骤摘要）。写目标还有一层展示收益（V6）：功能验收表格「预期结果」列直出 `expected` 文本 + `✓/✕ 检查 N/N` 摘要，交付表格一眼能看到每个功能点的目标与检查通过面。

## 工作流：从源码生成一份 flow

1. **读源码定步骤与选择器**：读目标组件模板（class / 结构层级）、store 动作、触发的 API 路由。
   - 选择器阶梯：`text=` / `text*=`（用户可见语义，首选；innerText trim + 空白折叠 + 大小写敏感）→ `data-testid` 高频锚点 → 稳定容器 CSS class。
   - 没把握的选择器先 `--dry-run` 验，或按 `references/live.md` 用 live `op` 现场探。
2. **按契约写 flow JSON** 到 `<项目>/scripts/flows/`（命名 `[A-Za-z0-9._-]`；正式冒烟放需求子目录 `scripts/flows/<需求slug>/<name>.json`——产物随目录归组；根目录 = 临时冒烟，产物落 `smoke-out/tmp/`）。
3. **跑项目入口**：`npm run smoke -- scripts/flows/<需求slug>/<name>.json --report`（验收 `--repeat 3` 同带 `--report`；每遍完整重启环境，只比结论 pass/failedStep/exitCode；`--report` 产 `smoke-out/<需求slug|tmp>/<flow>/<name>.report.html` 交付报告）。
4. **读报告与事件**：
   - 报告 `smoke-out/<需求|tmp>/<flow>/<name>.json`：`pass` / `env` / `mode` / `failedStep` / `steps[]` / `network` / `consoleErrors` / `screenshots` / `trace`；dry-run 另有 `pending[]`；卡死有 `stalled[]`；live stop 有 `stopped:true`。
   - 事件流 `smoke-out/<需求|tmp>/<flow>/<name>.live.jsonl`（与 stdout 镜像）：`started` / `step-start` / `step-waiting` / `step-ok` / `step-fail` / `stalled` / `console-error` / `request`（仅 5xx 或失败）/ `control` / `done`。
   - 失败看 `step-fail` 的 `reason` + `detail` + `expected`/`actual` + `snapshot`（DOM 摘要 / 请求尾部 / readyState / 截图路径）；对照 `fail-step<N>.png`。
5. **修流程或报 bug**：选择器/等待写错改 flow；源码行为不符才是功能 bug（报告带证据）。


## 项目入口（适配器线）

| 项目 | 适配器 | 跑 flow | 前置 |
| --- | --- | --- | --- |
| 你的项目（npm） | `scripts/smoke-adapter.cjs`（`npx smoke-init` 铺） | `cd <项目> && npm run smoke -- scripts/flows/<name>.json --report` | `npm i -D fast-smoke`；静态目录已构建；非静态站按 README「适配器契约」改写 `launch` |
| 远程测试环境（无源码，V2） | 内置（无需适配器文件） | `node node_modules/fast-smoke/dist/bin/run.cjs --url https://<测试环境> <flow.json>` | 本机 Edge + 环境可达（不可达退 2，`envChecks` 里 `remote.reachable`） |

通用 CLI：`node node_modules/fast-smoke/dist/bin/run.cjs (--adapter <adapter.cjs>|--url <baseUrl>) <flow.json> [--steps <steps.json>] [--param k=v] [--list-steps] [--keep] [--repeat N] [--dry-run | --live] [--control-port N] [--trace] [--video] [--step-interval N] [--report] [--storage-state <file> | --save-state <file>]`（npm 安装后的 bin：`smoke-run` / `smoke-init` / `smoke-skill`；`--video` 录过程 video.webm（浏览器线 + Electron 线适配器），前置 playwright ffmpeg：`node node_modules/playwright-core/cli.js install ffmpeg`，按 browsers.json 的 ffmpeg revision 精确判定——旧 revision 目录不算数，缺时 stderr 打原因与安装命令；`--step-interval <ms>` 每步结束后最小停留毫秒（配合 `--video`）；`--report` 跑完产自包含 HTML 报告 `<name>.report.html`，截图点图放大）


## 收尾判图配方（结构断言之后的最终裁决）

- **截图稳定化**：`screenshot` / `final.png` / `fail-step` 截前自动等字体与有限 CSS 动画/过渡（上限 1.5s）、复位 `overflow:hidden` 容器被 click 自动滚动带偏的位移，并以 `animations:'disabled'` 截图；页面有更长动画时在 flow 里显式 `wait` 业务状态。看板 / 本机报告页运行明细在 flow 名下展示报告的 `expected` 用例说明。

flow 结束无论 pass/fail/stalled 都会截全页 `smoke-out/<需求|tmp>/<flow>/final.png`；失败步另有 `fail-step<N>.png`（dry-run suspect 也是），stalled 有 `stall-step<N>.png`。
用 Read 工具直接看 PNG，与结构断言**合议**：

- **结构断言全过 + 图对** → 出账（pass）。
- **结构对 + 图不对**（布局崩 / 空白 / 明显错位 / 关键区被遮挡 / 文案错）→ 提**视觉 bug**（附报告路径 + 截图）。
- **结构挂** → 按 `step-fail` 诊断包（reason / expected / actual / DOM 摘要 / 请求尾部 / console）判断：
  - `target-not-found`：先看 DOM 摘要里实际渲染了什么；文案变了按新文案改 flow；接口没回看 `requestsTail`/`inFlight`；页面真没渲染 → 功能 bug。
  - `target-ambiguous`：收窄选择器或显式 `index`；若两元素本应唯一 → 可能是功能 bug。
  - `assert-mismatch`：expected vs actual 对照源码 / 接口。
  - `request-missing`：看 `actual.requestsTail` 判断请求是否发出、URL/方法/状态是否符合预期。
  - `page-error`（`retried:1` 仍挂）：页面异常，报 bug 附 console 全文与截图。
  - `selector-suspect`（dry-run）：选择器写错，看 DOM 摘要改 flow。
- 看图是运行后判断，不是像素 diff；排查过程可用 trace（`references/triage.md`），验收看结构 + final/fail 截图。


## 常见环境坑

- Node ≥ 18（建议 22 LTS）；`--video` 需 Playwright 自己的 ffmpeg（按 browsers.json revision 匹配，缺时自动降级不录制）。
- **「按钮点了没反应」**：先强刷页面排除旧资源缓存，再排查；`--dry-run` 显示 `suspect` 说明选择器真没匹配上。
- **SPA 首屏请求要 mock 时**：`goto` 的 URL 加一个查询参数触发整页 reload，否则 launch 时的首屏请求拦不到；同页面 hash `goto` 只是路由切换不重载。
- **`assert` 是即时断言**：刚点击完就 assert 可能跑在渲染前面，用 `wait` 先等元素，或 `waitGone` 等遮罩。
- **`:hover` 展开的菜单**：用 `move` 到触发元素再 `click`，不要直接点隐藏项。
- **Electron 场景**：截图优先走 Electron 原生 `webContents.capturePage()`（CDP `page.screenshot` 在离屏 / 遮挡节流时可能等不到新帧而挂死）；`stalled` 检测看 DOM / 状态变化，不观察 attribute（Playwright 截图会临时改元素 style）。
- **headless 截图没有滚动条**：Playwright headless 默认 `--hide-scrollbars`，截图里看不到滚动条 ≠ 页面没有滚动条；滚动条观感是验收点（双层滚动 / 占位宽度 / 布局塌陷）时，先在 flow 里 `evaluate` 注入 `::-webkit-scrollbar` 样式再截图——截图应呈现真实用户看到的页面（配方见 `references/recipes.md`）。
- `--control-port` 仅 `--live` 用（缺省 39800 起扫，0=随机）；控制通道只接受 `POST /command` + `Host` 本机 + `x-smoke-token` 头，token 进 query 无效。
