/**
 * smoke-kit 搭建手册渲染（测试交接包方案 K1，纯函数 node --test 直测）：
 * 渲染测试向 README.md——环境要求、自助填账号 3 步（方案 §4.2）、命令速查、
 * 内网 / 离线安装提示、多测试共用环境提示、排错与三态退出码说明。
 * 全部内容来自导出元信息（包名 / 节点数 / 待填变量 / 示例 flow 清单），零手工漂移。
 */

import type { KitEnvVar } from './sanitizeEnv.cjs'

export interface RenderReadmeMeta {
  /** 包基名（<project>-smoke-kit-<YYYYMMDD>） */
  name: string
  /** 导出日期 YYYY-MM-DD */
  date: string
  /** 导出时 fast-smoke 版本 */
  fastSmokeVersion: string
  /** 节点库文件清单（包内相对路径） */
  stepLibraries: string[]
  /** 节点总数 */
  nodeCount: number
  /** 是否含 probe 物化节点 */
  hasProbeNodes: boolean
  /** 示例 flow 清单（包内相对路径） */
  flows: string[]
  /** 待测试自行填写的变量清单 */
  envVars: KitEnvVar[]
}

/** 命令清单行（方案 §4.2 第 3 步；示例 flow 名用真实挑中的，骨架场景才是 example.json） */
function commandLines(firstFlow: string | null): string[] {
  const flowArg = firstFlow || 'scripts/flows/example.json'
  return [
    '```bash',
    'npm run list-steps                                            # 查看可用节点（名称 / 参数 / 依赖）',
    'npm run dry-run -- ' + flowArg + '   # 秒级校验连通性与选择器（不点击）',
    'npm run smoke -- ' + flowArg + ' --report   # 正式跑并产出自包含 HTML 报告',
    'npm run probe -- --url https://<你的页面地址>                  # 现场探测页面，生成可测节点库',
    '```',
    '',
  ]
}

function renderReadme(meta: RenderReadmeMeta): string {
  const out: string[] = []
  out.push('# 冒烟测试交接包：' + meta.name)
  out.push('')
  out.push('> ' + meta.date + ' 由 fast-smoke smoke-kit v' + meta.fastSmokeVersion + ' 导出：' +
    meta.stepLibraries.length + ' 个节点库 / ' + meta.nodeCount + ' 个节点' +
    (meta.hasProbeNodes ? '（含 probe 现场物化节点）' : '') +
    '，' + meta.flows.length + ' 条示例 flow。')
  out.push('')
  out.push('解压后**按下面 3 步填好自己的测试账号即可开跑**，不需要向开发要任何口口相传的信息。')
  out.push('> 自动检测是保护措施，不等于任意业务文本的凭据证明。共享前人工核对业务描述、内联 JS、外部文件依赖；不得把填写后的 .env 或登录态重新压入交接包。')
  out.push('')

  out.push('## 第 1 步：装环境')
  out.push('')
  out.push('- 本机 Node ≥ 18（推荐 22 LTS）与 Edge / Chrome 浏览器可用；')
  out.push('- 在本目录运行 `npm install`（会装 fast-smoke 与 playwright-core，不需要下载浏览器内核——直接驱动本机 Edge/Chrome）。')
  out.push('')

  out.push('## 第 2 步：填你自己的测试账号与环境')
  out.push('')
  out.push('1. 把 `smoke-env.example.json` 复制一份重命名为 `smoke-env.local.json`；')
  out.push('2. 把 `.env.example` 复制一份重命名为 `.env`；')
  out.push('3. 在 `.env`（或 `smoke-env.local.json`）里填入**你自己的**测试环境地址、测试账号与密码' +
    '（这些待填变量就是上面清单里的 `SMOKE_*`，报告与日志里的敏感值会自动打码为 `***`）。' +
    '这两个文件已被 `.gitignore` 忽略，不会被提交。' +
    '有已登录 storageState 文件而不想填账号密码时：在 `smoke-env.local.json` 里加 `"storageState": "<文件路径>"`。')
  out.push('')
  out.push('待填变量清单（共 ' + meta.envVars.length + ' 个）：')
  out.push('')
  out.push('| 变量 | 用途 |')
  out.push('| --- | --- |')
  if (meta.envVars.length) {
    for (const v of meta.envVars) out.push('| `' + v.name + '` | ' + v.purpose + ' |')
  } else {
    out.push('| （无） | 本包没有待填变量 |')
  }
  out.push('')
  out.push('> 建议每位测试填写**各自独立的测试账号**：多个测试共用同一账号同时跑会互相踢下线，导致用例假失败。')
  out.push('')
  out.push('> `.env.example` 末尾还有「按需开启」注释区（`SMOKE_API_TOKEN` / `SMOKE_STORAGE_STATE`）：'
    + '当前用例线没声明这些变量时保持注释即可；遇到需要鉴权 / 登录态的用例，按注释说明在 `smoke-env.local.json` 接线后取消注释填值。')
  out.push('')

  out.push('## 第 3 步：验证并开跑')
  out.push('')
  out.push(...commandLines(meta.flows.length ? meta.flows[0] : null))
  out.push('示例 flow：' + (meta.flows.length ? meta.flows.map((f) => '`' + f + '`').join('、') : '（无，可把你的用例放进 `scripts/flows/`）') + '。')
  out.push('')

  out.push('## 节点怎么拼用例')
  out.push('')
  out.push('看 [NODES.md](NODES.md)：每个节点有作用说明、参数表（必填 / 默认值 / 环境变量覆盖名）与最小 use 粘贴示例；' +
    'flow 里写 `{ "use": "<节点名>", ...参数 }` 即可组合。参数默认值改对应的 `scripts/steps/*.steps.json`。')
  out.push('')

  out.push('## 内网 / 离线环境')
  out.push('')
  out.push('无法访问公网 npm 时：让开发提前准备 `fast-smoke-<版本>.tgz`，把本包 `package.json` 里 `dependencies.fast-smoke` 改成 ' +
    '`"file:./fast-smoke-<版本>.tgz"` 再 `npm install`（playwright-core 会随其依赖一并装；或同样用 file: 指向内网镜像包）。')
  out.push('')

  out.push('## 排错与退出码')
  out.push('')
  out.push('- `npm run dry-run` 报选择器 0 匹配：页面结构可能变了，先对照 NODES.md 里的参数（可用 `npm run probe -- --url ...` 重新探测）；')
  out.push('- 报环境变量缺失：第 2 步没填全，对照上面的待填清单；')
  out.push('- 三态退出码：`0` 全部通过 / `1` 用例失败或用法错误 / `2` 环境问题（不可达、加载失败）；')
  out.push('- 产物都在 `smoke-out/`（HTML 报告、截图、失败诊断包），不会弄脏用例目录。')
  out.push('')
  return out.join('\n')
}

export { renderReadme, commandLines }
