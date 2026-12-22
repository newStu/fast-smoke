/**
 * 网络断言板块 · 报告纯函数（V3 R3/R13，独立板块不与其他场景类型混排）。
 * - buildRequestSequence：从执行器请求 / mock 清单 / 网络检查步骤组装报告 JSON 字段 requestSequence；
 * - netChainSummary：场景行 / 聚合行里的精简时序链（GET /a 200 → GET /b 200，最多 N 条）；
 * - violationMarksOf / renderNetworkSectionHtml：可展开完整时间轴 + 违规高亮 + 顶部环境 / mock 摘要。
 * 纯函数，node --test 直测；字符串一律 escapeHtml；url 一律打码（redactUrl）。
 */

import C from '../constants.cjs'
import { redactUrl } from '../lib/network.cjs'
import { urlMatches } from './traffic.cjs'

const ARROW = ' → '

export interface RequestSequenceEntry {
  seq: number
  url: string
  method: string
  status: number | null
  ts: number | null
  finishedAt: number | null
  mockHit?: boolean
  mockPattern?: string | null
}

export interface RequestSequenceMock {
  urlPattern: string
  action?: string
  status?: number
  delayMs?: number
  sequence?: number
  failTimes?: number
  bodyFile?: string
  hasJson?: boolean
  hits?: number
}

export interface RequestSequenceCheck {
  op: string
  ok: boolean
  label?: string
  message?: string
  detail?: string
  reason?: string
  expected?: unknown
  actual?: unknown
}

export interface RequestSequenceEnvironment {
  targetUrl?: string
  envLabel?: string
  stepLibraryFiles?: string[]
}

export interface RequestSequence {
  total: number
  entries: RequestSequenceEntry[]
  mocks: RequestSequenceMock[]
  checks: RequestSequenceCheck[]
  environment?: RequestSequenceEnvironment
}

function escapeHtml(value: unknown): string {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 由执行器原始请求条目 / mock 摘要 / 网络检查步骤组装 requestSequence（纯函数）。 */
function buildRequestSequence(input: { entries?: any[]; mocks?: any[]; checks?: any[]; environment?: any; limit?: number } = {}): RequestSequence {
  const rawEntries = Array.isArray(input.entries) ? input.entries : []
  const limit = typeof input.limit === 'number' && input.limit > 0 ? input.limit : C.REQUEST_SEQUENCE_LIMIT
  const clipped = rawEntries.length > limit ? rawEntries.slice(rawEntries.length - limit) : rawEntries
  const offset = rawEntries.length - clipped.length
  const entries: RequestSequenceEntry[] = clipped.map((entry: any, i: number) => ({
    seq: typeof entry.seq === 'number' ? entry.seq : offset + i + 1,
    url: redactUrl(entry.url),
    method: String(entry.method || 'GET').toUpperCase(),
    status: entry.status == null ? null : entry.status,
    ts: typeof entry.ts === 'number' ? entry.ts : null,
    finishedAt: typeof entry.finishedAt === 'number' ? entry.finishedAt : null,
    ...(entry.mockHit ? { mockHit: true, mockPattern: entry.mockPattern || null } : {}),
  }))
  const mocks: RequestSequenceMock[] = (Array.isArray(input.mocks) ? input.mocks : []).map((m: any) => ({
    urlPattern: String(m.urlPattern || ''),
    ...(m.action ? { action: m.action } : {}),
    ...(m.status !== undefined ? { status: m.status } : {}),
    ...(m.delayMs !== undefined ? { delayMs: m.delayMs } : {}),
    ...(m.sequence !== undefined ? { sequence: m.sequence } : {}),
    ...(m.failTimes !== undefined ? { failTimes: m.failTimes } : {}),
    ...(m.bodyFile !== undefined ? { bodyFile: m.bodyFile } : {}),
    ...(m.hasJson ? { hasJson: true } : {}),
    ...(m.hits !== undefined ? { hits: m.hits } : {}),
  }))
  const checks: RequestSequenceCheck[] = (Array.isArray(input.checks) ? input.checks : []).map((c: any) => ({
    op: String(c.op || ''),
    ok: !!c.ok,
    ...(c.label ? { label: String(c.label) } : {}),
    ...(c.message ? { message: String(c.message) } : {}),
    ...(c.detail ? { detail: String(c.detail) } : {}),
    ...(c.reason ? { reason: String(c.reason) } : {}),
    ...(c.expected !== undefined ? { expected: c.expected } : {}),
    ...(c.actual !== undefined ? { actual: c.actual } : {}),
  }))
  const envIn: any = input.environment && typeof input.environment === 'object' ? input.environment : null
  const environment: RequestSequenceEnvironment | undefined = envIn
    ? {
        ...(envIn.targetUrl ? { targetUrl: redactUrl(String(envIn.targetUrl)) } : {}),
        ...(envIn.envLabel ? { envLabel: String(envIn.envLabel) } : {}),
        ...(Array.isArray(envIn.stepLibraryFiles) && envIn.stepLibraryFiles.length ? { stepLibraryFiles: envIn.stepLibraryFiles.map(String) } : {}),
      }
    : undefined
  return {
    total: rawEntries.length,
    entries,
    mocks,
    checks,
    ...(environment && Object.keys(environment).length ? { environment } : {}),
  }
}

interface ViolationMark {
  label: string
  ts?: number
  urlPatterns: string[]
}

/** 从失败的检查项提炼报告行高亮标记（纯函数）。 */
function violationMarksOf(check: RequestSequenceCheck): ViolationMark[] {
  if (!check || check.ok) return []
  const marks: ViolationMark[] = []
  const actual: any = check.actual && typeof check.actual === 'object' ? check.actual : {}
  const expected: any = check.expected && typeof check.expected === 'object' ? check.expected : {}
  if (check.op === 'forbid') {
    const patterns: string[] = []
    if (expected.urlPattern) patterns.push(String(expected.urlPattern))
    if (Array.isArray(actual.matched)) {
      for (const item of actual.matched) {
        if (item && typeof item === 'object' && item.url) patterns.push(String(item.url))
        else if (typeof item === 'string') patterns.push(item.split(' ')[1] || item)
      }
    }
    if (patterns.length) marks.push({ label: 'forbid 违规：' + (expected.urlPattern || patterns[0]), urlPatterns: patterns })
    return marks
  }
  if (check.op === 'order') {
    const violations: any[] = Array.isArray(actual.violations) ? actual.violations : []
    for (const v of violations) {
      if (!v) continue
      const after = String(v.after || '')
      const before = String(v.before || '')
      const ts = typeof v.afterTs === 'number' ? v.afterTs : undefined
      marks.push({
        label: 'order 违规：' + before + ' → ' + after,
        ...(ts !== undefined ? { ts } : {}),
        urlPatterns: ts !== undefined ? [after] : [before, after].filter(Boolean),
      })
    }
    if (!marks.length && Array.isArray(expected.urls)) {
      marks.push({ label: 'order 违规：' + expected.urls.join(' → '), urlPatterns: expected.urls.map(String) })
    }
    return marks
  }
  if (check.op === 'paramDep') {
    const patterns = [expected.request, expected.from].filter(Boolean).map(String)
    marks.push({ label: 'paramDep 违规：' + patterns.join(' → '), urlPatterns: patterns })
    return marks
  }
  if (check.op === 'apiAssert') {
    const patterns = [expected.urlPattern].filter(Boolean).map(String)
    if (patterns.length) marks.push({ label: 'apiAssert 违规：' + patterns[0], urlPatterns: patterns })
    return marks
  }
  if (typeof expected.urlPattern === 'string') {
    marks.push({ label: check.op + ' 违规：' + expected.urlPattern, urlPatterns: [expected.urlPattern] })
  }
  return marks
}

function entryMarked(entry: RequestSequenceEntry, marks: ViolationMark[]): ViolationMark | null {
  for (const mark of marks) {
    if (mark.ts !== undefined && entry.ts === mark.ts) return mark
    if (mark.urlPatterns.some((p) => { try { return urlMatches(p, entry.url) } catch (_err) { return false } })) return mark
  }
  return null
}

/** 场景行精简时序链：`GET /a 200 → GET /b 200`（最多 limit 条，超出加 `… +N`）。 */
function netChainSummary(sequence: RequestSequence | null | undefined, limit = 5): string {
  if (!sequence || !Array.isArray(sequence.entries) || !sequence.entries.length) return ''
  const max = limit > 0 ? limit : 5
  const shown = sequence.entries.slice(0, max).map((entry) => {
    const status = entry.status == null ? '…' : String(entry.status)
    const mockFlag = entry.mockHit ? '（mock）' : ''
    return entry.method + ' ' + entry.url + ' ' + status + mockFlag
  })
  const more = sequence.entries.length > max ? ' … +' + (sequence.entries.length - max) : ''
  return shown.join(ARROW) + more
}

function fmtRelative(ts: number | null, base: number | null): string {
  if (ts == null || base == null) return '—'
  const delta = ts - base
  return (delta >= 0 ? '+' : '') + delta + 'ms'
}

function fmtStatus(status: number | null): string {
  if (status === null || status === undefined) return '…'
  if (status === 0) return '0（失败）'
  return String(status)
}

/**
 * 独立「网络断言」板块 HTML（V3 R3/R13）：
 * 顶部环境与 mock 摘要（目标 / 环境标签 / mock 规则清单与命中次数）+ 网络检查结果 + 可展开完整时间轴（违规行高亮）。
 * 无 requestSequence 返回空串（旧报告展示不变）。
 */
function renderNetworkSectionHtml(sequence: RequestSequence | null | undefined, opts: { targetUrl?: string | null; envLabel?: string | null } = {}): string {
  if (!sequence || typeof sequence !== 'object') return ''
  const entries = Array.isArray(sequence.entries) ? sequence.entries : []
  const mocks = Array.isArray(sequence.mocks) ? sequence.mocks : []
  const checks = Array.isArray(sequence.checks) ? sequence.checks : []
  if (!entries.length && !mocks.length && !checks.length) return ''

  const marks: ViolationMark[] = []
  for (const check of checks) marks.push(...violationMarksOf(check))
  const violated = marks.length > 0 || checks.some((c) => !c.ok)

  const env = sequence.environment || {}
  const targetUrl = opts.targetUrl ? String(opts.targetUrl) : (env.targetUrl ? String(env.targetUrl) : '')
  const envLabel = opts.envLabel ? String(opts.envLabel) : (env.envLabel ? String(env.envLabel) : '')
  const stepFiles: string[] = Array.isArray(env.stepLibraryFiles) ? env.stepLibraryFiles.map(String) : []
  const summaryBits = [
    targetUrl ? '目标 URL：<span class="mono">' + escapeHtml(targetUrl) + '</span>' : '',
    envLabel ? '环境标签：<span class="mono">' + escapeHtml(envLabel) + '</span>' : '',
    stepFiles.length ? '步骤库：<span class="mono">' + escapeHtml(stepFiles.join('、')) + '</span>' : '',
    '请求总数：<span class="mono">' + escapeHtml(sequence.total) + '</span>',
    'mock 规则：<span class="mono">' + escapeHtml(mocks.length) + '</span>',
  ].filter(Boolean).join(' · ')

  const mockHtml = mocks.length
    ? '<div class="net-mocks"><table class="net-table"><thead><tr><th>mock 规则</th><th>动作</th><th>配置</th><th>命中</th></tr></thead><tbody>' +
      mocks.map((m) => {
        const cfg: string[] = []
        if (m.status !== undefined) cfg.push('status=' + m.status)
        if (m.delayMs !== undefined) cfg.push('delayMs=' + m.delayMs)
        if (m.sequence !== undefined) cfg.push('sequence×' + m.sequence)
        if (m.failTimes !== undefined) cfg.push('failTimes=' + m.failTimes)
        if (m.bodyFile) cfg.push('bodyFile=' + m.bodyFile)
        if (m.hasJson) cfg.push('json')
        return '<tr><td class="mono">' + escapeHtml(m.urlPattern) + '</td><td class="mono">' + escapeHtml(m.action || '—') +
          '</td><td class="mono">' + escapeHtml(cfg.join(' ')) + '</td><td class="mono">' + escapeHtml(m.hits == null ? '—' : m.hits) + '</td></tr>'
      }).join('') + '</tbody></table></div>'
    : '<div class="detail">无 mock 规则</div>'

  const orderChecks = checks.filter((c) => c.op === 'order')
  const otherChecks = checks.filter((c) => c.op !== 'order')

  const passBadge = (ok: boolean): string => (ok ? '<span class="badge good">✓ 通过</span>' : '<span class="badge bad">✕ 未通过</span>')
  const requirementOf = (c: RequestSequenceCheck): string => {
    const exp: any = c.expected && typeof c.expected === 'object' ? c.expected : {}
    if (c.op === 'order' && Array.isArray(exp.urls) && exp.urls.length) return exp.urls.map(String).join(ARROW)
    if (c.op === 'forbid' && exp.urlPattern) return '禁止请求 ' + String(exp.urlPattern)
    if (c.op === 'paramDep') {
      const bits: string[] = []
      if (exp.request) bits.push(String(exp.request))
      if (exp.from) bits.push('依赖 ' + String(exp.from) + (exp.field ? '.' + String(exp.field) : '') + (exp.in ? '（' + String(exp.in) + '）' : ''))
      if (bits.length) return bits.join(' ← ')
    }
    if (c.op === 'apiAssert' && exp.urlPattern) {
      return String(exp.urlPattern) + (exp.status !== undefined ? ' · status ' + exp.status : '')
    }
    if (c.op === 'request' && exp.urlPattern) {
      return (exp.method ? String(exp.method) + ' ' : '') + String(exp.urlPattern) + (exp.status !== undefined ? ' · status ' + exp.status : '')
    }
    return c.label || c.message || ''
  }
  const rawDetailBits = (c: RequestSequenceCheck): string => {
    const bits = [
      c.reason ? 'reason=' + c.reason : '',
      c.expected !== undefined ? 'expected=' + JSON.stringify(c.expected) : '',
      c.actual !== undefined ? 'actual=' + JSON.stringify(c.actual) : '',
    ].filter(Boolean).join(' · ')
    return bits ? '<div class="detail">' + escapeHtml(bits) + '</div>' : ''
  }

  // 请求顺序要求：专门表格（order 检查项：要求链 / 是否通过 / 实际时序或违规）
  const orderTableHtml = orderChecks.length
    ? '<h3 class="net-subhead">请求顺序要求（order）</h3>' +
      '<div class="tablebox net-tablebox" data-net-order-table="1"><table class="net-table"><thead><tr><th>检查项</th><th>请求顺序要求</th><th>是否通过</th><th>实际 / 说明</th></tr></thead><tbody>' +
      orderChecks.map((c) => {
        const req = requirementOf(c) || c.detail || '—'
        const act: any = c.actual && typeof c.actual === 'object' ? c.actual : {}
        const actualSeq = Array.isArray(act.actualSequence) ? act.actualSequence.map(String).join(ARROW) : ''
        const violations = Array.isArray(act.violations)
          ? act.violations.map((v: any) => {
            if (!v || typeof v !== 'object') return String(v)
            const delta = typeof v.deltaMs === 'number' ? '（Δ' + v.deltaMs + 'ms）' : ''
            const missing = v.kind === 'missing-url' ? '缺少请求 ' : ''
            return missing + String(v.before || '') + ARROW + String(v.after || '') + delta
          }).join('；')
          : ''
        const noteBits = [c.label, c.message, violations, actualSeq ? '实际时序：' + actualSeq : ''].filter(Boolean).join(' · ')
        const raw = c.detail && c.detail !== noteBits
          ? '<details class="raw-check"><summary>原始值</summary><div class="detail">' + escapeHtml(c.detail) + '</div></details>'
          : ''
        return '<tr class="net-order-row ' + (c.ok ? 'ok' : 'viol') + '"><td class="mono">' + escapeHtml(c.op || 'order') + '</td>' +
          '<td class="mono">' + escapeHtml(req) + '</td><td>' + passBadge(c.ok) + '</td><td>' +
          '<div class="detail">' + escapeHtml(noteBits || c.detail || '—') + '</div>' + raw +
          (c.ok ? '' : rawDetailBits(c)) + '</td></tr>'
      }).join('') + '</tbody></table></div>'
    : ''

  // 其它网络检查（forbid / paramDep / apiAssert / request …）表格：检查项 / 要求 / 是否通过 / 详情
  const checksTableHtml = otherChecks.length
    ? '<div class="tablebox net-tablebox" data-net-checks-table="1"><table class="net-table"><thead><tr><th>检查项</th><th>要求 / 说明</th><th>是否通过</th><th>详情</th></tr></thead><tbody>' +
      otherChecks.map((c) => {
        const req = requirementOf(c)
        const summary = [c.label, c.message].filter(Boolean).join(' · ')
        const main = req || summary || c.detail || c.reason || '—'
        const extra = summary && summary !== main ? '<div class="detail">' + escapeHtml(summary) + '</div>' : ''
        const raw = c.detail && c.detail !== main && c.detail !== summary
          ? '<details class="raw-check"><summary>原始值</summary><div class="detail">' + escapeHtml(c.detail) + '</div></details>'
          : ''
        return '<tr class="net-check-row ' + (c.op === 'forbid' && !c.ok ? 'viol' : (c.ok ? 'ok' : 'bad')) + '"><td class="mono">' + escapeHtml(c.op || '') + '</td>' +
          '<td>' + escapeHtml(main) + '</td><td>' + passBadge(c.ok) + '</td><td>' + extra + raw + rawDetailBits(c) +
          ((!extra && !raw && !rawDetailBits(c)) ? '<span class="detail">—</span>' : '') + '</td></tr>'
      }).join('') + '</tbody></table></div>'
    : ''
  const checksHtml = orderTableHtml + checksTableHtml

  const baseTs = entries.length ? entries[0].ts : null
  const rows = entries.map((entry) => {
    const mark = entryMarked(entry, marks)
    const cls = mark ? ' class="net-row viol"' : ' class="net-row"'
    return '<tr' + cls + '><td class="mono">' + escapeHtml(entry.seq) + '</td>' +
      '<td class="mono">' + escapeHtml(fmtRelative(entry.ts, baseTs)) + '</td>' +
      '<td class="mono">' + escapeHtml(entry.method) + '</td>' +
      '<td class="mono">' + escapeHtml(entry.url) + '</td>' +
      '<td class="mono">' + escapeHtml(fmtStatus(entry.status)) + '</td>' +
      '<td>' + (entry.mockHit ? '<span class="badge">mock</span>' : '') +
      (mark ? ' <span class="badge bad">' + escapeHtml(mark.label) + '</span>' : '') + '</td></tr>'
  }).join('')

  const violationsHtml = violated && marks.length
    ? '<ul class="net-violations">' + marks.map((m) => '<li>' + escapeHtml(m.label) + '</li>').join('') + '</ul>'
    : ''

  return '<section class="net-section' + (violated ? ' has-violation' : '') + '" data-net-section="1">' +
    '<h2>网络断言 <span class="note">请求时序 / 禁止请求 / 参数依赖 / 契约断言（独立板块）</span></h2>' +
    '<p class="detail">' + summaryBits + '</p>' +
    violationsHtml + checksHtml + mockHtml +
    '<details class="net-timeline"' + (violated ? ' open' : '') + '><summary>请求时间轴（' + entries.length + ' 条）</summary>' +
    (entries.length
      ? '<div class="tablebox"><table class="net-table"><thead><tr><th>#</th><th>相对时间</th><th>方法</th><th>URL</th><th>状态</th><th>标记</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
      : '<div class="detail">未捕获到请求</div>') +
    '</details></section>'
}

export {
  ARROW,
  buildRequestSequence,
  violationMarksOf,
  entryMarked,
  netChainSummary,
  renderNetworkSectionHtml,
}
