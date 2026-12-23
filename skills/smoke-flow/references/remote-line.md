> smoke-flow skill 按需参考。本文件由单体 SKILL.md 原文拆出（内容逐字保留）；
> 改契约 / 配方时先改这里并同步 SKILL.md 索引行，两份 skill 副本（包源 + 各项目已装）要一起改——包源仓 `npm run skill:sync` 一键同步，不再手工逐项目 `install-skill --force`。

# 远程线（零项目文件跑测试环境 / 免登录）

## 远程线（零项目文件跑测试环境，V2）

手里没有源码与构建产物、只有一个部署好的测试环境 URL 时：

1. flow JSON **不写 `baseUrl`**（推荐），地址从 `--url` 注入——同一个 flow 换环境只换 `--url`；flow 里写了 `baseUrl` 也能跑（回退），但 `--url` 同时给出时胜出（stderr 提示覆盖），避免打错环境。`--url` / `baseUrl` **不要带 query / fragment**：带了会被剥离只留 origin+path 做拼接基座（stderr 一行「已剥离」提示），否则与 flow 里带 query 的 `path` 拼坏（`role` 类值非法会被前端归回默认窗口）。
2. 任意空目录放 flow 即可跑，内置适配器（`src/remoteAdapter.cjs`）headless Edge 直连，不起本地服务；V1 能力全可用（`--dry-run` 对远程页面只找不点、`mock` 浏览器层拦接口、`--trace` / `--repeat` / `--report`）；`flow.target` 任意（不校验适配器名）。
3. **登录阻拦**：普通表单登录写 flow `setup` 步骤（goto 登录页 → `input` 账号 → `input` 密码 → `click` 登录 → wait 登录后元素）；验证码 / 扫码 / SSO 这类没法自动填的，复用登录态——`--save-state <file>` 跑登录流程存 storageState JSON，之后 `--storage-state <file>` 注入每次业务 flow（文件也可换 `--storage-state env:<变量名>` 从环境变量读，CI 友好）；token 鉴权环境直接 `--header "Authorization: Bearer xxx"`（可多次，报告只记头名）。
4. 跑前自动探可达性（R9）：有限退避重试（共 3 次）再判失败，瞬时抖动不再直接 ENV-ERROR；失败 hint 按错误分类给修复提示（DNS / 连接被拒 / 连接超时 / TLS / 网关 5xx，附已重试次数）；环境确定在线时可用 `--skip-preflight` 硬跑（报告带跳过标注）。网络不通 / 网关 5xx 重试后仍失败 → 退出 2（环境问题），不算功能失败；给用户的报告建议附 `.report.html`（`--report`）。

**环境问题先看退 2**：退出码 0 pass / 1 功能失败或 flow 校验失败 / 2 环境起不来（报告 `env:true`，`envChecks[]` 每项 `{check, ok, hint}` 就是待修清单，按 hint 修环境，不要改 flow）。

