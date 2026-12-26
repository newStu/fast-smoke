/**
 * 网络断言板块 · 报告纯函数（V3 R3/R13，独立板块不与其他场景类型混排）。
 * - buildRequestSequence：从执行器请求 / mock 清单 / 网络检查步骤组装报告 JSON 字段 requestSequence；
 * - annotateRequestSequence：重复请求 / 错误重试标注（同 method+url 前次非错误 → 重复；前次错误状态 → 重试）；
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
  /** 同 method+url 第几次出现（≥2 才带；重复与重试都有） */
  occurrence?: number
  /** 重复请求：前一条同 key 成功 / 未完成条目的 seq */
  duplicateOf?: number
  /** 重试请求：前一条同 key 失败条目的 seq */
  retryOf?: number
  /** 重试序号（1 起始） */
  retryAttempt?: number
  /** V4 F2：被 mock hold 挂起过（响应由 mockRelease 提供） */
  held?: boolean
  heldId?: string
  /** 挂起请求释放三态：true 已释放（finishedAt 补在释放后）/ false 收尾统一放行（未走 mockRelease） */
  released?: boolean
  releasedBy?: string
}

export interface RequestSequenceMock {
  urlPattern: string
  action?: string
  /** V4 F2：hold 规则的 id（mockRelease 按它释放） */
  id?: string
  /** V4 F1 匹配面：method / occurrence / headers·query 只记存在性（hasHeaders / hasQuery），值不进报告 */
  method?: string
  occurrence?: number
  hasHeaders?: boolean
  hasQuery?: boolean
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

/** 错误响应判定：网络失败（abort / 请求失败记 0）或 HTTP ≥ 400。 */
function isFailedStatus(status: unknown): boolean {
  return status === 0 || (typeof status === 'number' && status >= 400)
}

interface AnnotateState {
  seq: number
  status: unknown
  count: number
  retryCount: number
}

/**
 * 重复 / 重试标注（纯函数）：按原始（打码前）method + url 归组，按时间轴顺序逐条看前一条同 key 条目——
 * 前次失败（status 0 或 ≥400）→ 当前条标为重试（retryOf / retryAttempt）；否则 → 标为重复（duplicateOf / occurrence）。
 * 用原始 URL 做 key，避免 query 打码后不同参数的请求被误判重复。
 */
function annotateRequestSequence(entries: unknown): any[] {
  const list = (Array.isArray(entries) ? entries : []) as any[]
  const seen = new Map<string, AnnotateState>()
  return list.map((entry, i) => {
    const out = { ...(entry && typeof entry === 'object' ? entry : {}) }
    const seq = typeof out.seq === 'number' ? out.seq : i + 1
    const method = String(out.method || 'GET').toUpperCase()
    const key = method + ' ' + String(out.url == null ? '' : out.url)
    const prev = seen.get(key)
    if (!prev) {
      seen.set(key, { seq, status: out.status, count: 1, retryCount: 0 })
      return out
    }
    const occurrence = prev.count + 1
    if (isFailedStatus(prev.status)) {
      const retryAttempt = prev.retryCount + 1
      out.occurrence = occurrence
      out.retryOf = prev.seq
      out.retryAttempt = retryAttempt
      seen.set(key, { seq, status: out.status, count: occurrence, retryCount: retryAttempt })
    } else {
      out.occurrence = occurrence
      out.duplicateOf = prev.seq
      seen.set(key, { seq, status: out.status, count: occurrence, retryCount: prev.retryCount })
    }
    return out
  })
}

/** 由执行器原始请求条目 / mock 摘要 / 网络检查步骤组装 requestSequence（纯函数）。 */
function buildRequestSequence(input: { entries?: any[]; mocks?: any[]; checks?: any[]; environment?: any; limit?: number } = {}): RequestSequence {
  const rawEntries = Array.isArray(input.entries) ? input.entries : []
  const limit = typeof input.limit === 'number' && input.limit > 0 ? input.limit : C.REQUEST_SEQUENCE_LIMIT
  // 标注先在完整时间轴上算（跨 limit 的前序也参与），再截尾输出
  const annotated = annotateRequestSequence(rawEntries)
  const clipped = annotated.length > limit ? annotated.slice(annotated.length - limit) : annotated
  const offset = rawEntries.length - clipped.length
  const entries: RequestSequenceEntry[] = clipped.map((entry: any, i: number) => ({
    seq: typeof entry.seq === 'number' ? entry.seq : offset + i + 1,
    url: redactUrl(entry.url),
    method: String(entry.method || 'GET').toUpperCase(),
    status: entry.status == null ? null : entry.status,
    ts: typeof entry.ts === 'number' ? entry.ts : null,
    finishedAt: typeof entry.finishedAt === 'number' ? entry.finishedAt : null,
    ...(entry.mockHit ? { mockHit: true, mockPattern: entry.mockPattern || null } : {}),
    ...(typeof entry.occurrence === 'number' ? { occurrence: entry.occurrence } : {}),
    ...(typeof entry.duplicateOf === 'number' ? { duplicateOf: entry.duplicateOf } : {}),
    ...(typeof entry.retryOf === 'number' ? { retryOf: entry.retryOf } : {}),
    ...(typeof entry.retryAttempt === 'number' ? { retryAttempt: entry.retryAttempt } : {}),
    ...(entry.held ? { held: true, ...(entry.heldId !== undefined ? { heldId: String(entry.heldId) } : {}), released: entry.released === true, ...(entry.releasedBy !== undefined ? { releasedBy: String(entry.releasedBy) } : {}) } : {}),
  }))
  const mocks: RequestSequenceMock[] = (Array.isArray(input.mocks) ? input.mocks : []).map((m: any) => ({
    urlPattern: String(m.urlPattern || ''),
    ...(m.action ? { action: m.action } : {}),
    ...(m.id !== undefined ? { id: String(m.id) } : {}),
    ...(m.method !== undefined ? { method: m.method } : {}),
    ...(m.occurrence !== undefined ? { occurrence: m.occurrence } : {}),
    ...(m.hasHeaders ? { hasHeaders: true } : {}),
    ...(m.hasQuery ? { hasQuery: true } : {}),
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
  if (check.op === 'responseOrder') {
    const patterns = [expected.first && expected.first.urlPattern, expected.second && expected.second.urlPattern].filter(Boolean).map(String)
    const violations: any[] = Array.isArray(actual.violations) ? actual.violations : []
    if (violations.length) {
      for (const v of violations) {
        if (!v || typeof v !== 'object') continue
        marks.push({ label: 'responseOrder 违规：' + String(v.token || '') + '（' + patterns.join(' → ') + '）', urlPatterns: patterns })
      }
    } else if (patterns.length) {
      marks.push({ label: 'responseOrder 违规：' + patterns.join(' → '), urlPatterns: patterns })
    }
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

/** 场景行精简时序链：`GET /a 200 → GET /b 200`（最多 limit 条，超出加 `… +N`；重复 / 重试附标注）。 */
function netChainSummary(sequence: RequestSequence | null | undefined, limit = 5): string {
  if (!sequence || !Array.isArray(sequence.entries) || !sequence.entries.length) return ''
  const max = limit > 0 ? limit : 5
  const shown = sequence.entries.slice(0, max).map((entry) => {
    const status = entry.status == null ? '…' : String(entry.status)
    const mockFlag = entry.mockHit ? '（mock）' : ''
    const annFlag = typeof entry.retryAttempt === 'number'
      ? '（重试 第' + entry.retryAttempt + '次）'
      : typeof entry.duplicateOf === 'number' ? '（重复 第' + entry.occurrence + '次）' : ''
    return entry.method + ' ' + entry.url + ' ' + status + mockFlag + annFlag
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
  const duplicateCount = entries.filter((e) => typeof e.duplicateOf === 'number').length
  const retryCount = entries.filter((e) => typeof e.retryAttempt === 'number').length
  const summaryBits = [
    targetUrl ? '目标 URL：<span class="mono">' + escapeHtml(targetUrl) + '</span>' : '',
    envLabel ? '环境标签：<span class="mono">' + escapeHtml(envLabel) + '</span>' : '',
    stepFiles.length ? '步骤库：<span class="mono">' + escapeHtml(stepFiles.join('、')) + '</span>' : '',
    '请求总数：<span class="mono">' + escapeHtml(sequence.total) + '</span>',
    '重复请求：<span class="mono">' + escapeHtml(duplicateCount) + '</span>',
    '重试：<span class="mono">' + escapeHtml(retryCount) + '</span>',
    'mock 规则：<span class="mono">' + escapeHtml(mocks.length) + '</span>',
  ].filter(Boolean).join(' · ')

  const mockHtml = mocks.length
    ? '<div class="net-mocks"><table class="net-table"><thead><tr><th>mock 规则</th><th>动作</th><th>配置</th><th>命中</th></tr></thead><tbody>' +
      mocks.map((m: any) => {
        const cfg: string[] = []
        if (m.id !== undefined) cfg.push('id=' + m.id)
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
    if (c.op === 'responseOrder' && exp.first && exp.second) {
      const fmt = (a: any): string => String(a && a.urlPattern ? a.urlPattern : '?') + (a.occurrence ? '#o' + a.occurrence : '')
      const tokens = Array.isArray(exp.expect) && exp.expect.length ? exp.expect.map(String).join(' + ') : '全部令牌'
      return 'first ' + fmt(exp.first) + ARROW + 'second ' + fmt(exp.second) + '（' + tokens + '）'
    }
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
      const base = (exp.method ? String(exp.method) + ' ' : '') + String(exp.urlPattern) +
        (exp.status !== undefined && exp.status !== null ? ' · status ' + exp.status : '')
      const countBits: string[] = []
      if (exp.count !== undefined) countBits.push('count=' + exp.count)
      if (exp.atLeast !== undefined) countBits.push('atLeast=' + exp.atLeast)
      if (exp.atMost !== undefined) countBits.push('atMost=' + exp.atMost)
      if (exp.not === true) countBits.push('not=true')
      return base + (countBits.length ? ' · ' + countBits.join(' ') : '')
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
    const repeatKind = typeof entry.retryAttempt === 'number' ? 'retry' : typeof entry.duplicateOf === 'number' ? 'duplicate' : ''
    const repeatBadge = repeatKind === 'retry'
      ? ' <span class="badge warn" title="前次失败条目 #' + escapeHtml(entry.retryOf) + '">重试 第' + escapeHtml(entry.retryAttempt) + '次</span>'
      : repeatKind === 'duplicate'
        ? ' <span class="badge" title="前次同 URL 请求 #' + escapeHtml(entry.duplicateOf) + '">重复 第' + escapeHtml(entry.occurrence) + '次</span>'
        : ''
    // V4 F2：挂起请求徽章——已释放黄色（挂起 → mockRelease 补响应），收尾放行未释放红色
    const holdBadge = entry.held
      ? (entry.released
        ? ' <span class="badge warn" title="mock hold 挂起，由 mockRelease 释放">挂起→已释放' + (entry.heldId ? ' ' + escapeHtml(entry.heldId) : '') + '</span>'
        : ' <span class="badge bad" title="mock hold 挂起，flow 结束未走 mockRelease，收尾统一放行">未释放' + (entry.heldId ? ' ' + escapeHtml(entry.heldId) : '') + '</span>')
      : ''
    return '<tr' + cls + (repeatKind ? ' data-repeat="' + repeatKind + '"' : '') + '>' +
      '<td class="mono">' + escapeHtml(entry.seq) + '</td>' +
      '<td class="mono">' + escapeHtml(fmtRelative(entry.ts, baseTs)) + '</td>' +
      '<td class="mono">' + escapeHtml(entry.method) + '</td>' +
      '<td class="mono">' + escapeHtml(entry.url) + '</td>' +
      '<td class="mono">' + escapeHtml(fmtStatus(entry.status)) + '</td>' +
      '<td>' + (entry.mockHit ? '<span class="badge">mock</span>' : '') +
      repeatBadge +
      holdBadge +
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
  isFailedStatus,
  annotateRequestSequence,
  buildRequestSequence,
  violationMarksOf,
  entryMarked,
  netChainSummary,
  renderNetworkSectionHtml,
}
