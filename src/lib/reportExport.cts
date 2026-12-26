/**
 * 冒烟结果导出（data-table 版式）纯函数层：可用列注册表 / 行构造 / 列解析与校验。
 * - 数据源 = 报告 JSON（smoke-report v1）既有字段，不新增数据面；
 * - 行粒度：detail（检查项 + 失败步，默认）/ summary（flow 汇总单行）；
 * - 列 = { key, label, format? } 数组（顺序即列序）；字符串简写 = 默认列名；
 * - 纯函数、零 I/O，node --test 直测；配置文件发现（scripts/report-export.json）在 bin 层做。
 */

import { perfReadoutOf } from '../perf/metrics.cjs'
import { transitionReadoutOf } from '../transition/metrics.cjs'

export type ExportColumnType = 'text' | 'number' | 'duration' | 'verdict' | 'image'

export interface ExportColumnDef {
  key: string
  type: ExportColumnType
  label: string // 默认列名（用户未改名时显示）
  rowMode: 'both' | 'detail' // both = flow 级（两种行模式可用）；detail = 仅明细行
  description: string
  /** reportOptional 列只在报告带对应数据时进缺省列集（availableKeys 传 report 才生效）；显式指定仍可用 */
  reportOptional?: boolean
}

export interface ExportColumn {
  key: string
  label: string
  format?: string
}

export type ExportRowMode = 'detail' | 'summary'

export interface ExportRow {
  cells: Record<string, string | number | null>
  image: Record<string, string | null> // image 键 → 相对路径（渲染端内嵌 data URI）
}

/** 可用列注册表（单源；contracts / skill 的「可用列说明」由这里导出文案）。 */
const COLUMN_REGISTRY: ExportColumnDef[] = [
  // ---- flow 级（summary / detail 通用）----
  { key: 'flow', type: 'text', label: '用例', rowMode: 'both', description: 'flow 名' },
  { key: 'pass', type: 'verdict', label: '结果', rowMode: 'both', description: 'pass / fail / env-error' },
  { key: 'env', type: 'verdict', label: '环境', rowMode: 'both', description: 'envChecks 是否报环境错（env-error = 环境没起来）' },
  { key: 'mode', type: 'text', label: '模式', rowMode: 'both', description: 'batch / dry-run / live' },
  { key: 'envLabel', type: 'text', label: '环境标签', rowMode: 'both', description: '--env-label 值（未带为空）' },
  { key: 'failedStep', type: 'number', label: '失败步', rowMode: 'both', description: '失败步 index（无失败为空）' },
  { key: 'durationMs', type: 'duration', label: '耗时', rowMode: 'both', description: '总耗时毫秒；format=seconds 显示为秒' },
  { key: 'stepCount', type: 'number', label: '步骤数', rowMode: 'both', description: 'steps 总条数' },
  { key: 'scenarioTypes', type: 'text', label: '场景类型', rowMode: 'both', description: '报告 scenarioTypes 逗号连' },
  { key: 'perf', type: 'text', label: '加载性能', rowMode: 'both', reportOptional: true, description: '页面加载指标结论（带 perf 的 flow 才有：「3 次导航全达标」或超标项明细）' },
  { key: 'transitions', type: 'text', label: '过渡耗时', rowMode: 'both', reportOptional: true, description: 'transition 过渡耗时结论（带 transition 的 flow 才有：「2 次过渡全达标」或超标项明细）' },
  { key: 'target', type: 'text', label: '目标', rowMode: 'both', description: '报告 target 适配器 / 远程标签' },
  { key: 'finalPng', type: 'image', label: '截图', rowMode: 'both', description: '终态全页截图相对路径（渲染内嵌缩略图）' },
  { key: 'video', type: 'text', label: '视频', rowMode: 'both', description: 'video.webm 相对路径（未录为空）' },
  { key: 'reportPath', type: 'text', label: '报告', rowMode: 'both', description: '报告 JSON cwd 相对路径' },
  // ---- 行级（仅 detail）----
  { key: 'index', type: 'number', label: '序号', rowMode: 'detail', description: '步 index（0 起始）' },
  { key: 'op', type: 'text', label: '操作', rowMode: 'detail', description: 'op 名' },
  { key: 'ok', type: 'verdict', label: '检查结果', rowMode: 'detail', description: '该检查项通过 / 未通过' },
  { key: 'ms', type: 'duration', label: '步耗时', rowMode: 'detail', description: '该步毫秒；format=seconds 显示为秒' },
  { key: 'label', type: 'text', label: '检查点', rowMode: 'detail', description: 'expected 步 label（缺省用 op 名）' },
  { key: 'message', type: 'text', label: '说明', rowMode: 'detail', description: 'expected 步 message（预期说明）' },
  { key: 'detail', type: 'text', label: '明细', rowMode: 'detail', description: '步 detail（失败含 reason）' },
  { key: 'failPng', type: 'image', label: '失败截图', rowMode: 'detail', description: '失败步 fail-step<N>.png 相对路径（仅失败行有）' },
]

/**
 * 行模式下的合法键（flow 级 + 该模式行级）。
 * report 可选：传入报告时按数据显隐 reportOptional 列（如 perf 无数据不进缺省列集，perf 方案 F3）；
 * 不传 report（错误提示列合法清单等场景）只按行模式过滤。
 */
function availableKeys(rowMode: ExportRowMode, report?: any): string[] {
  return COLUMN_REGISTRY
    .filter((def) => (def.rowMode === 'both' || def.rowMode === rowMode))
    .filter((def) => !(def.reportOptional && !(report && report[def.key])))
    .map((def) => def.key)
}

export type ResolveColumnsResult =
  | { ok: true; columns: ExportColumn[] }
  | { ok: false; error: string }

/**
 * 列集解析（顺序 = 数组序）。entries 支持：
 * - 字符串简写（键名，label 用注册表默认列名）；
 * - 对象 { label?, value: 键, format? }（label 缺省默认列名；image 键不可带 format）。
 * 未知键 → 报错并列出该行模式合法清单。
 */
function resolveColumns(entries: unknown, rowMode: ExportRowMode): ResolveColumnsResult {
  if (!Array.isArray(entries) || !entries.length) {
    return { ok: false, error: 'columns 必须是非空数组（键名或 { label, value, format } 对象）' }
  }
  const columns: ExportColumn[] = []
  for (const entry of entries) {
    let key: string
    let label: string | null = null
    let format: string | null = null
    if (typeof entry === 'string') {
      key = entry.trim()
    } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const obj = entry as Record<string, unknown>
      if (typeof obj.value !== 'string' || !obj.value.trim()) {
        return { ok: false, error: '列对象的 value 必须是非空键名: ' + JSON.stringify(entry) }
      }
      key = obj.value.trim()
      if (typeof obj.label === 'string' && obj.label.trim()) label = obj.label.trim()
      if (typeof obj.format === 'string' && obj.format.trim()) format = obj.format.trim()
    } else {
      return { ok: false, error: '列项必须是键名字符串或 { label, value, format } 对象: ' + JSON.stringify(entry) }
    }
    const def = COLUMN_REGISTRY.find((d) => d.key === key)
    if (!def) {
      const legal = availableKeys(rowMode).join(', ')
      return { ok: false, error: `未知列键「${key}」（${rowMode} 行模式可用：${legal}）` }
    }
    if (def.rowMode === 'detail' && rowMode !== 'detail') {
      return { ok: false, error: `列键「${key}」只在 detail 行模式可用（summary 是 flow 汇总单行）` }
    }
    if (format && def.type === 'image') {
      return { ok: false, error: `图片列「${key}」不支持 format（渲染为内嵌缩略图）` }
    }
    columns.push({ key, label: label || def.label, ...(format ? { format } : {}) })
  }
  return { ok: true, columns }
}

/** 值格式化：duration + format=seconds → 秒（一位小数）；其余直出。 */
function formatCell(def: ExportColumnDef, value: string | number | null, format: string | null): string {
  if (value === null || value === undefined || value === '') return ''
  if (def.type === 'duration' && format === 'seconds' && typeof value === 'number') {
    return (value / 1000).toFixed(1)
  }
  return String(value)
}

function verdictCell(value: string | number | null): { text: string; tone: 'good' | 'bad' | 'warn' | '' } {
  const text = String(value)
  if (text === 'true' || text === 'pass') return { text: '通过', tone: 'good' }
  if (text === 'env-error') return { text: '环境错误', tone: 'warn' }
  return { text: '未通过', tone: 'bad' }
}

/**
 * 行构造。detail = steps 里 phase==='expected' 的检查项 + 失败步（去重：失败步若本身是 expected 段只出现一次）；
 * 无 expected 项且无失败步 → 回退全部步骤（保证表非空）。summary = flow 汇总单行。
 */
function buildRows(report: any, rowMode: ExportRowMode): ExportRow[] {
  const steps: any[] = Array.isArray(report && report.steps) ? report.steps : []
  const failedStep = report && typeof report.failedStep === 'number' ? report.failedStep : null
  const flowCells: Record<string, string | number | null> = {
    flow: (report && report.flow) || '',
    pass: report && report.env ? 'env-error' : (report && report.pass ? 'pass' : 'fail'),
    env: report && report.env ? 'env-error' : 'ok',
    mode: (report && report.mode) || 'batch',
    envLabel: (report && report.envLabel) || null,
    failedStep,
    durationMs: report && typeof report.durationMs === 'number' ? report.durationMs : null,
    stepCount: steps.length,
    scenarioTypes: Array.isArray(report && report.scenarioTypes) && report.scenarioTypes.length ? report.scenarioTypes.join(',') : null,
    perf: perfReadoutOf(report),
    transitions: transitionReadoutOf(report),
    target: (report && report.target) || null,
    finalPng: (report && report.env === true) || !Array.isArray(report && report.screenshots)
      ? null
      : ((report.screenshots as string[]).find((r) => r.endsWith('final.png')) || null),
    video: (report && report.video) || null,
    reportPath: (report && report.reportPath) || null,
  }
  if (rowMode === 'summary') {
    return [{ cells: flowCells, image: { finalPng: flowCells.finalPng as string | null, failPng: null } }]
  }
  // detail：expected 段 + 失败步（失败步已属 expected 段则不重复）；都缺 → 回退全部步骤；按 index 归位排序
  let picked = steps.filter((step) => step && step.phase === 'expected')
  if (failedStep !== null && !picked.some((step) => step && step.index === failedStep)) {
    const failed = steps.find((step) => step && step.index === failedStep)
    if (failed) picked = [...picked, failed]
  }
  if (!picked.length) picked = steps
  return picked
    .filter((step) => step && typeof step === 'object')
    .sort((a: any, b: any) => (typeof a.index === 'number' && typeof b.index === 'number' ? a.index - b.index : 0))
    .map((step: any) => {
    const failShot = step.ok === false && Array.isArray(report && report.screenshots)
      ? ((report.screenshots as string[]).find((r) => r.endsWith(`fail-step${step.index}.png`)) || null)
      : null
    return {
      cells: {
        ...flowCells,
        index: typeof step.index === 'number' ? step.index : null,
        op: step.op || '',
        ok: step.ok === true ? 'pass' : 'fail',
        ms: typeof step.ms === 'number' ? step.ms : null,
        label: (typeof step.label === 'string' && step.label) || step.op || '',
        message: (typeof step.message === 'string' && step.message) || null,
        detail: [step.reason, step.detail].filter((part) => typeof part === 'string' && part).join(' · ') || null,
        failPng: failShot,
      } as Record<string, string | number | null>,
      image: { finalPng: flowCells.finalPng as string | null, failPng: failShot },
    }
  })
}

export type ExportConfigResult =
  | { ok: true; config: { style: string; rows: ExportRowMode; columns: ExportColumn[] | null; template: string | null } }
  | { ok: false; error: string }

/**
 * 配置校验（bin 层读入 JSON 后调用）。宽松已知字段：html.style / html.rows / html.columns / html.template；
 * kind 必须是 smoke-export、version 1；columns 在此校验（style / rows / template 的取值校验也在这一步）。
 */
function validateExportConfig(data: unknown): ExportConfigResult {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, error: '配置必须是对象' }
  }
  const obj = data as Record<string, unknown>
  if (obj.kind !== 'smoke-export') return { ok: false, error: 'kind 必须是 "smoke-export"' }
  if (obj.version !== 1) return { ok: false, error: 'version 必须是 1' }
  const html = (obj.html && typeof obj.html === 'object' && !Array.isArray(obj.html) ? obj.html : {}) as Record<string, unknown>
  const style = html.style === undefined ? 'data-table' : html.style
  if (typeof style !== 'string' || !['data-table', 'brief', 'full'].includes(style) && !style.endsWith('.html') && !style.includes('/')) {
    // 版式名或模板文件路径（P2 起支持模板文件；P1 只认 data-table / full / brief 占位）
    if (style !== 'data-table' && style !== 'brief' && style !== 'full') {
      return { ok: false, error: 'html.style 只支持 data-table / brief / full（自定义模板文件 P2 起）: ' + String(style) }
    }
  }
  const rows = html.rows === undefined ? 'detail' : html.rows
  if (rows !== 'detail' && rows !== 'summary') {
    return { ok: false, error: 'html.rows 只支持 detail / summary: ' + String(rows) }
  }
  let columns: ExportColumn[] | null = null
  if (html.columns !== undefined && html.columns !== null) {
    const resolved = resolveColumns(html.columns, rows)
    if (!resolved.ok) return { ok: false, error: 'html.columns: ' + resolved.error }
    columns = resolved.columns
  }
  const template = html.template === undefined || html.template === null ? null : String(html.template)
  return { ok: true, config: { style, rows, columns, template } }
}

export {
  COLUMN_REGISTRY,
  availableKeys,
  resolveColumns,
  formatCell,
  verdictCell,
  buildRows,
  validateExportConfig,
}
