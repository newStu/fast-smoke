> smoke-flow skill 按需参考。本文件由单体 SKILL.md 原文拆出（内容逐字保留）；
> 改契约 / 配方时先改这里并同步 SKILL.md 索引行，两份 skill 副本（包源 + 各项目已装）要一起改——包源仓 `npm run skill:sync` 一键同步，不再手工逐项目 `install-skill --force`。

# 排查面：dry-run / mock / trace / repeat

## dry-run / mock / trace / repeat

- **`--dry-run`（选择器分诊）**：起环境但只找不点。只读 op（`goto/wait/waitGone/assert/screenshot/...`）照常执行；派发 op（`click/move/input/key/selectOption/scroll/evaluate/request/mock`）只做「找目标 + 可见性」，不派发事件 / 不跑 JS / 不注册路由。
  - 每步 detail：`would click: found 1 (visible)` / `would click: found 2 (hidden)` / `skipped (dry-run): mock（不注册路由）` / `pending (loading|cascade): ...` / `would click: 0 matches (suspect) for <target>`。
  - 0 matches 三分判据（按序）：① 有 in-flight 或 `settledQuiet` 内刚有请求完成 → `pending (loading)`；② 更早派发 op 已 0 matches → `pending (cascade)`；③ 网络静默且更早派发全命中 → `suspect`（步骤失败 `reason:'selector-suspect'`，退出 1）。
  - 报告 `mode:'dry-run'`、`pending[]`；`pass` 仅代表「没有 suspect 且只读步骤通过」，不代表功能正确。**依赖前序点击后才出现的只读 wait/assert 会如实挂起**（因为没真点），这是预期语义——整条功能验收要跑 batch；dry-run 专门在写 flow 时秒级抓 class 写错 / 等待态问题。`evaluate.save` 在 dry-run 里置占位 `<dry-run>`。
- **`mock`（错误态 / 空态 / 离线重试）**：`mock` 放在会触发请求的步骤之前；SPA 已在 launch 时加载过初始数据的，要 `goto` 带查询参数触发整页 reload 让首屏请求也被拦截（例：`/app/?mock=1`）。`fulfill` 用 `json` 或 `bodyFile`（相对 cwd，按扩展名推 Content-Type）；`abort` 让 fetch reject；`clear:true`（仍带 `action` 字段）按原 `urlPattern` 卸载该 pattern 的全部 mock 路由。网络捕获仍旁听记录（abort 记 status 0）。
- **`trace`（人的排查面）**：`--trace` 或 flow `trace:true` → `smoke-out/<需求|tmp>/<flow>/trace.zip`（路径在报告 `trace` 与 `done.trace`）；用 `npx playwright show-trace smoke-out/<需求|tmp>/<flow>/trace.zip` 看逐步快照 / 网络 / console。
- **功能级报告（`bin/feature.cjs`）**：功能 = 多个功能点（每点一条 flow），**清单与它的 flow 同放一个需求子目录** `scripts/flows/<slug>/<slug>.feature.json`（slug 英文、`name` 中文作报告标题；V1 兼容 flows 根目录清单）。先逐 flow 跑冒烟（可带 `--report --video`），再跑 `node node_modules/fast-smoke/dist/bin/feature.cjs <feature.json>`（项目根 cwd）→ 产五板块 `smoke-out/<slug>/<slug>.feature.html`（V1 兼容清单产 `smoke-out/<feature>/<feature>.feature.html`）；验收表格列含「冒烟问题 / 修复情况 / 待确定项」（自动提取 + 清单注记，一眼可见），点功能点行切换下方该点的步骤明细 / 检查项面板；「查看详情」进单报告页并带回本功能详情（返回按钮回功能详情而非列表）。存量迁移：`node node_modules/fast-smoke/dist/bin/flows-migrate.cjs`（dry-run 预览，`--apply` 执行）。
- **数据看板（`bin/dashboard.cjs`）**：`node node_modules/fast-smoke/dist/bin/dashboard.cjs`（项目根 cwd，缺省聚合 cwd 下 `smoke-out/`；`--roots` 换项目根清单、`--out` 换输出目录）→ `dashboard.html` 数据看板（tiles / 运行明细按项目分组 / 耗时 / op 分布 / 最慢步骤 / 未通过与挡板带 envChecks，详情链到各 flow `.report.html`）。跑完冒烟想「看整体盘面」用它，不用再手填 DATA。
- **`--video / --report（交付面）`**：`--video` 给场景表挂过程视频（浏览器线 + Electron 线适配器都支持，Electron 线经公共 helper `src/electronVideo.cts`；缺 ffmpeg 或录制失败自动降级不录制）；`--report` 自动产 HTML 冒烟报告（标题/介绍/场景表格/步骤明细/待确定点，图可点击放大），随公共核迁移自带，无需各项目单独配；未带 `--report` 结束时 stderr 会提示「未生成 HTML 报告」及补加方式。
- **`--repeat 3`（验收）**：每遍完整重启环境，只比结论（pass / failedStep / exitCode），报告 `repeat:{count,consistent,runs[],steps[{minMs,maxMs}]}`；结论不一致整体 fail。验收 / 交付前再跑（是 3× 时间，不是每次迭代都跑）。
- **`--keep`**：保留进程排查（默认跑完即杀并清临时目录）。

