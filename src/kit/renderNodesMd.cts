/**
 * smoke-kit 节点速查表渲染（测试交接包方案 K1，纯函数 node --test 直测）：
 * 消费已通过 validateStepLibrary 的步骤库（*.steps.json），渲染中文 NODES.md——
 * 来源单一是 *.steps.json 本身，零人工维护、零漂移；测试同学不打开 JSON 也能拼 flow。
 *
 * 每个节点固定输出：节点名 + 来源徽标（项目沉淀 / probe 配方 <recipeId>）→ 作用说明 →
 * 参数表（参数名 | 必填 | 默认值 | 环境变量覆盖）→ 前置依赖与内置校验 →
 * meta.probe 节点附最小 use 粘贴示例（null 参数以 "<待填>" 占位）。
 */

import { envParamName } from '../lib/stepLibrary.cjs'

export interface KitStepLibraryInput {
  /** 来源文件（kit 包内相对路径，如 scripts/steps/auth.steps.json） */
  path: string
  /** 已校验通过的步骤库本体 */
  lib: any
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** 转义表格单元格内的竖线与换行 */
function escapeCell(text: string): string {
  return String(text).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

/** 默认值展示：null → 「必填（无默认）」；其余字符串原样 */
function defaultCell(value: unknown): string {
  if (value === null || value === undefined) return '是（无默认，必须提供）'
  return '否：' + escapeCell(String(value))
}

/** 节点来源徽标：meta.probe 溯源 → probe 配方；否则项目沉淀 */
function sourceBadge(def: any): string {
  if (isPlainObject(def.meta) && isPlainObject(def.meta.probe) && typeof def.meta.probe.recipeId === 'string') {
    return 'probe 配方 `' + def.meta.probe.recipeId + '`'
  }
  return '项目沉淀'
}

/** 最小 use 粘贴示例（meta.probe 节点）：null 参数以 "<待填>" 占位，可直接复制进 flow */
function pasteExample(name: string, def: any): string | null {
  if (!(isPlainObject(def.meta) && isPlainObject(def.meta.probe))) return null
  const entry: Record<string, unknown> = { use: name }
  const declared = isPlainObject(def.params) ? def.params : {}
  for (const key of Object.keys(declared)) {
    if (declared[key] === null || declared[key] === undefined) entry[key] = '<待填>'
  }
  return '```json\n' + JSON.stringify(entry, null, 2) + '\n```'
}

/** 单个节点 → md 片段 */
function renderNode(name: string, def: any): string {
  const lines: string[] = []
  lines.push('### `' + name + '`')
  lines.push('')
  if (typeof def.description === 'string' && def.description.trim()) {
    lines.push('- 作用：' + def.description.trim())
  }
  lines.push('- 来源：' + sourceBadge(def))
  const requires: string[] = Array.isArray(def.requires) ? def.requires : []
  lines.push('- 前置依赖（requires）：' + (requires.length ? requires.join('、') : '无'))
  const checks: any[] = Array.isArray(def.checks) ? def.checks : []
  if (checks.length) lines.push('- 随节点执行的内置校验（checks）：' + checks.length + ' 项')
  const declared: Record<string, any> = isPlainObject(def.params) ? def.params : {}
  const keys = Object.keys(declared)
  if (keys.length) {
    lines.push('- 参数：')
    lines.push('')
    lines.push('| 参数 | 必填 | 默认值 | 环境变量覆盖 |')
    lines.push('| --- | --- | --- | --- |')
    for (const key of keys) {
      const required = declared[key] === null || declared[key] === undefined
      lines.push('| `' + key + '` | ' + (required ? '是' : '否') + ' | ' + (required ? '—' : escapeCell(String(declared[key]))) + ' | `' + envParamName(key) + '` |')
    }
  } else {
    lines.push('- 参数：无（裸 use 即跑）')
  }
  const example = pasteExample(name, def)
  if (example) {
    lines.push('')
    lines.push('最小 use 粘贴示例（复制进 flow 的 setup / steps 后按需补 `<待填>` 参数）：')
    lines.push('')
    lines.push(example)
  }
  return lines.join('\n')
}

/**
 * 渲染 NODES.md。libraries 为空时也产出可用骨架（提示先跑 smoke-probe / 让开发沉淀步骤库）。
 */
function renderNodesMd(libraries: KitStepLibraryInput[]): string {
  const out: string[] = []
  out.push('# 节点速查表（NODES）')
  out.push('')
  out.push('> 由 `*.steps.json` 自动渲染（smoke-kit 导出）。flow 里用 `{ "use": "<节点名>", ...参数 }` 引用节点，')
  out.push('> 参数优先级：use 条目 > `--param` > `SMOKE_PARAM_<参数名大写>` 环境变量 > 步骤库默认值。')
  out.push('> 改参数默认值请直接改对应的 `scripts/steps/*.steps.json`，本表由工具重生成，不要手改。')
  out.push('')
  if (!libraries.length) {
    out.push('（本包暂无节点库：跑 `npm run probe -- --url <你的页面地址>` 生成 probe 节点库，或让开发提供 `scripts/steps/*.steps.json` 后重新导出。）')
    return out.join('\n') + '\n'
  }
  let total = 0
  for (const input of libraries) {
    const steps: Record<string, any> = isPlainObject(input.lib) && isPlainObject(input.lib.steps) ? input.lib.steps : {}
    total += Object.keys(steps).length
  }
  out.push('共 ' + libraries.length + ' 个节点库 / ' + total + ' 个节点。')
  out.push('')
  for (const input of libraries) {
    const steps: Record<string, any> = isPlainObject(input.lib) && isPlainObject(input.lib.steps) ? input.lib.steps : {}
    const names = Object.keys(steps)
    out.push('## ' + input.path + (input.lib.name ? '（' + input.lib.name + '）' : ''))
    out.push('')
    for (const name of names) {
      out.push(renderNode(name, steps[name]))
      out.push('')
    }
  }
  return out.join('\n') + '\n'
}

export { renderNodesMd }
