---
name: smoke-case
description: 用例设计（fast-smoke 场景探测与配方库）——触发于「给这个页面 / 功能设计冒烟用例」「挑场景」「这个页面有什么可测」「出个用例清单」。负责 probe → 节点 → 组合 → dry-run 的冷启动到 flow 草稿；flow JSON 契约 / op 纪律 / batch·live·triage 执行面在 smoke-flow，本 skill 不复制。
---

# smoke-case —— 用例设计（fast-smoke 场景探测与配方库）

> fast-smoke 随包分发的用例设计 skill（场景探测方案 F3/F4）：触发于「给这个页面 / 功能设计冒烟用例」「挑场景」「这个页面有什么可测」。
> 与 `smoke-flow`（执行与契约）分工：本 skill 负责 **probe → 节点 → 组合 → dry-run** 的冷启动到 flow 草稿；flow JSON 契约 / op 纪律 / batch·live·triage 一律在 smoke-flow（见下方单源引用），本 skill 不复制。

## 标准链路（探 → 节点 → 组合 → 展开 → dry-run → batch）

```bash
npx smoke-probe --url http://localhost:5173/login        # ① 探测 → 场景清单 + 节点库（smoke-out/probe/）；动态 Tab/弹窗可加 --probe-expand 或 --probe-setup <json>
# ② 读 probe.json 的 nodes 索引（一行一节点：名字 / intent / 数据档），按功能路线挑节点
# ③ 写 flow：use 序列组合节点 + 补业务 expected 判定
npx smoke-run --url <base> scripts/flows/login-case.json \
  --steps smoke-out/probe/localhost-5173-login.steps.json --dry-run   # ④ 验选择器
npx smoke-run --url <base> scripts/flows/login-case.json \
  --steps smoke-out/probe/localhost-5173-login.steps.json --report # ⑤ batch 收尾出账
```

项目线（有适配器）用 `npm run smoke -- --probe scripts/flows/<已有>.json` 借 flow 的 baseUrl 起探（flow 只取连接信息不执行）。

MCP 线（架构治理方案 F3）：`smoke_probe({ url } 或 { flow })` 一步替代 ①——直接返回精简 `nodes[]` 索引 + `patterns` 摘要 + 产物地址（不用再读 probe.json 原始证据），产物仍落 `smoke-out/probe/`；之后 ②–⑤ 照旧（MCP 用 `smoke_dry_run` / `smoke_run_flow` 替代 CLI ④⑤）。

## 交付硬门禁：探测结果必须落节点库（不许只交 `.md` 总结）

「扫描 / 探测页面」的交付物**只有一种**：`smoke-out/probe/<base>.steps.json` 物化节点库（+ `.probe.json` 场景清单）。只交一份手写 Markdown 总结 = 没交付——节点库才是 flow 可直接 `use`、可校验、可复跑的单源，散文总结会漂移且无法被 dry-run 验证。

## 测试交接：导出节点库给测试走 `smoke-kit`

用户说「导出节点库给测试」「打个交接包」「让测试自己跑冒烟」时，不要手工挑文件压缩——**手工压缩容易把 `smoke-env.local.json` / `.env` / storageState 真实凭据一起发出去**。走确定性 CLI：

```bash
npx smoke-kit                                   # 收集 scripts/steps/ + 脱敏模板 + README/NODES 渲染 + 黑名单安检 + zip
npx smoke-kit --url https://test.example.com/login   # 先现场探一个页面，probe 节点库一并并入
npx smoke-kit --no-zip                          # 只出目录：AI 在 README.md 末尾补一小段业务说明后再压
```

- AI 分工：机器侧 `smoke-kit` 干完 90%（收集 / 校验 / 脱敏 / 文档 / 安检 / zip）；AI 只做 10% 可选补写（README 末尾补「本轮建议优先覆盖的业务路线」，不改 JSON 契约）；补写完对目录重新 `npx smoke-kit --no-zip`（覆盖式重建会丢手写内容，补写内容写在最终 zip 前完成，或自行 `zip` 该目录）；
- 包内绝不带真实凭据：`--env` 源只取字段结构，baseUrl / headers / 敏感参数一律 `env:SMOKE_*` 占位；打包前黑名单二次扫描（`.env` / `*storageState*` / `*secret*` / 明文 Bearer token），命中即中止 exit 1；
- 交付三件套说清楚：zip 路径、包含节点数、待测试自行填写的变量清单（manifest.json `pendingVars`）；
- 测试侧自助闭环：解压 → 按 README.md 三步填账号 → `npm run list-steps` / `dry-run` / `smoke --report`。

## 节点索引阅读法

- probe 产物 `<base>.probe.json`：`patterns[]`（模式 / 置信度 / 匹配选择器 / 挂的配方 id）+ `nodes[]`（物化节点索引：name / recipeId / intent / datasets / selector）；
- **AI 上下文只装索引**：配方细节、坑注记已物化在节点 steps 里，不进上下文；节点覆盖不到的缝隙才翻 smoke-flow 的 recipes.md；
- 节点 selector 已代入真实值；`params` 里 `null` 的参数是 flow use 条目必须给的业务参数（如 submitApi / hintTarget）；
- `datasets` 是标准数据表（等价类 / 边界值）：`expectHint` 是**提示不是断言**，业务语义由 AI / 人拍板；逐档跑 = 同节点多条 use 条目覆盖 `caseValue`（报告按「节点 × 数据档」分组展示）；
- 置信度 **medium / low 的探测结论必须先 `--dry-run` 或判图确认，不允许直接采信**（probe 只读不点击，结论是建议不是事实）。

## 组合粒度与边界

- 组合是**路线不是单页**：按功能路线把多页节点串进一条 flow（登录输入节点 → 提交 → 列表断言节点），页间缝隙（路由跳转 / 等待）才手写 op；
- expected 判定永远是 AI / 人按业务补——节点只负责操作面；
- 引擎已原生覆盖下载 / 多页签 / 拖拽 / 剪贴板 / 原生弹窗 / SSE·WS 流式断言，可用 op 清单见 smoke-flow references/flow-contract.md。

## 配方族总表

见 [references/families.md](references/families.md)（66 配方 id 对照；包内数据 `node_modules/fast-smoke/dist/src/recipes/data.cjs` 是唯一真源，防漂移测试锁多头）。

## 单源引用（不复制）

以下路径随包存在（安装器同足迹落点）；不存在时 `npx smoke-skill --print` 查包内路径：

- flow JSON 契约 / op 原语 / 场景类型：`skills/smoke-flow/references/flow-contract.md`
- 步骤库（use / params / requires / checks）：`skills/smoke-flow/references/steps-library.md`
- 人读场景配方与坑（弱网 / occurrence / 输入框+弹出菜单 / 结构化配方库对照）：`skills/smoke-flow/references/recipes.md`
- 探测 / dry-run / live / triage 操作法：`skills/smoke-flow/references/live.md`、`skills/smoke-flow/references/triage.md`、`skills/smoke-flow/references/mcp.md`
