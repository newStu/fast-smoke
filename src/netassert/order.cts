/**
 * 网络断言板块 · 纯函数判定层（V3 R2/R4，独立于定位 / 交互类 op）。
 * 语义口径（V3「设计口径」）：只断言「数据依赖序」，不断言时间轴——
 *   order 锚点：前者按响应完成时间 finishedAt，后者按请求发起时间 ts；链式 urls 展开逐对约束；
 *   多发 / 并行竞速 / 预取默认不失败（forbid 只拦明确禁止的）；strict 全序显式开关默认关。
 * 返回值统一 { ok, violations, ... }，reason 与诊断 shapes 由 executor / engine 包装成 SmokeError。
 */

import { compileUrlPattern, redactUrl } from '../lib/network.cjs'

export interface RequestEntry {
  url: string
  method?: string
  status?: number | null
  ts?: number | null
  finishedAt?: number | null
  finished?: boolean
  frameUrl?: string | null
  seq?: number
  mockHit?: boolean
  mockPattern?: string | null
  /** paramDep 经 trafficBySeq 回查体文本用（流量捕获层写入；order 函数本身不读） */
  trafficSeq?: number | null
}

export interface OrderSpec {
  urls: string[]
  strict?: boolean
  frameUrl?: string | null
}

export interface OrderViolation {
  kind: 'missing-url' | 'order-violated' | 'unfinished'
  before: string
  after: string
  detail: string
  beforeFinishedAt?: number | null
  afterTs?: number | null
  deltaMs?: number | null
}

export interface OrderResult {
  ok: boolean
  violations: OrderViolation[]
  pairs: Array<{ before: string; after: string; ok: boolean; deltaMs?: number | null }>
  actualSequence: string[]
}

function poolOf(entries: unknown, frameUrl?: string | null): RequestEntry[] {
  const list = (Array.isArray(entries) ? entries : []) as RequestEntry[]
  if (frameUrl === undefined || frameUrl === null) return list
  return list.filter((entry) => entry && entry.frameUrl === frameUrl)
}

function matcherOf(pattern: string): (url: unknown) => boolean {
  return compileUrlPattern(pattern)
}

/** 单条请求的可读摘要（method + 打码 URL + status）。 */
function describeEntry(entry: RequestEntry): string {
  const method = String(entry.method || 'GET').toUpperCase()
  const status = entry.status == null ? '…' : String(entry.status)
  return method + ' ' + redactUrl(entry.url) + ' ' + status
}

/** 观测序列摘要（报告 / 违规 actual 用）。 */
function describeSequence(entries: unknown, limit = 20): string[] {
  const list = (Array.isArray(entries) ? entries : []) as RequestEntry[]
  const tail = limit > 0 && list.length > limit ? list.slice(list.length - limit) : list
  return tail.map(describeEntry)
}

/** 依赖序判定（R2）：exists A 完成(finishedAt) → B 发起(ts >= finishedAt)；链式逐对。 */
function evaluateOrder(entries: unknown, spec: OrderSpec): OrderResult {
  const urls = Array.isArray(spec && spec.urls) ? spec.urls.filter((u) => typeof u === 'string' && u) : []
  const pool = poolOf(entries, spec && spec.frameUrl)
  const violations: OrderViolation[] = []
  const pairs: OrderResult['pairs'] = []
  const actualSequence = describeSequence(pool)
  if (urls.length < 2) {
    return { ok: true, violations: [], pairs: [], actualSequence }
  }
  if (spec.strict) {
    // 严格全序：匹配集合按 ts 排序后，标签（命中 url 的下标）必须非递减且所有 url 至少出现一次
    const tests = urls.map(matcherOf)
    const matched: Array<{ entry: RequestEntry; label: number; idx: number }> = []
    pool.forEach((entry, idx) => {
      for (let i = 0; i < tests.length; i += 1) {
        if (tests[i](entry.url)) { matched.push({ entry, label: i, idx }); break }
      }
    })
    matched.sort((a, b) => (Number(a.entry.ts) || 0) - (Number(b.entry.ts) || 0) || a.idx - b.idx)
    const seen = new Set<number>()
    for (let i = 0; i < matched.length; i += 1) {
      seen.add(matched[i].label)
      if (i > 0 && matched[i].label < matched[i - 1].label) {
        violations.push({
          kind: 'order-violated',
          before: urls[matched[i - 1].label],
          after: urls[matched[i].label],
          detail: 'strict 全序违规：' + urls[matched[i].label] + ' 的请求出现在 ' + urls[matched[i - 1].label] + ' 之后前' +
            '（实际 ' + describeEntry(matched[i - 1].entry) + ' → ' + describeEntry(matched[i].entry) + '）',
        })
      }
    }
    for (let i = 0; i < urls.length; i += 1) {
      if (!seen.has(i)) {
        violations.push({ kind: 'missing-url', before: urls[i], after: urls[Math.min(i + 1, urls.length - 1)], detail: 'strict 全序未出现请求: ' + urls[i] })
      }
    }
    return { ok: violations.length === 0, violations, pairs, actualSequence }
  }
  // 依赖序：逐对推进游标（上一环选中的请求条目即下一环的前置锚点）
  let cursorEntry: RequestEntry | null = null
  let cursorIndex = -1
  for (let p = 0; p < urls.length - 1; p += 1) {
    const beforeUrl = urls[p]
    const afterUrl = urls[p + 1]
    const beforeTest = matcherOf(beforeUrl)
    const afterTest = matcherOf(afterUrl)
    // 找锚点 A：首环取最早完成的 A；后续环复用上一环选中的 B（它必须已完成才能作为下一环锚点）
    let anchor: { entry: RequestEntry; index: number } | null = null
    if (p > 0 && cursorEntry) {
      const finished = cursorEntry.finished !== false && cursorEntry.finishedAt != null && Number.isFinite(Number(cursorEntry.finishedAt))
      if (finished) anchor = { entry: cursorEntry, index: cursorIndex }
    } else {
      for (let i = 0; i < pool.length; i += 1) {
        const entry = pool[i]
        if (!beforeTest(entry.url)) continue
        if (entry.finished === false || entry.finishedAt == null || !Number.isFinite(Number(entry.finishedAt))) continue
        anchor = { entry, index: i }
        break
      }
    }
    if (!anchor) {
      const anyBefore = p > 0 ? true : pool.some((entry) => beforeTest(entry.url))
      violations.push({
        kind: anyBefore ? 'unfinished' : 'missing-url',
        before: beforeUrl,
        after: afterUrl,
        detail: anyBefore
          ? 'order 违规：请求 ' + beforeUrl + ' 尚未收到响应完成（无 finishedAt），无法作为 ' + afterUrl + ' 的前置'
          : 'order 违规：未捕获到前置请求 ' + beforeUrl,
      })
      pairs.push({ before: beforeUrl, after: afterUrl, ok: false })
      break
    }
    const anchorEntry: RequestEntry = anchor.entry
    const anchorIndex: number = anchor.index
    const anchorFinishedAt = Number(anchorEntry.finishedAt)
    // 找 B：在 A 之后下标、且 ts >= A.finishedAt 的请求
    let afterEntry: RequestEntry | null = null
    let afterIndex: number = -1
    for (let i: number = anchorIndex + 1; i < pool.length; i += 1) {
      const entry = pool[i]
      if (!afterTest(entry.url)) continue
      const ts = Number(entry.ts)
      if (Number.isFinite(ts) && ts >= anchorFinishedAt) { afterEntry = entry; afterIndex = i; break }
    }
    if (!afterEntry) {
      // 区分：B 根本没出现 vs B 在 A 完成前就发了（含竞速时 B 先于 A 出现）
      let earliestAfter: RequestEntry | null = null
      for (let k: number = anchorIndex + 1; k < pool.length; k += 1) {
        if (afterTest(pool[k].url)) { earliestAfter = pool[k]; break }
      }
      if (!earliestAfter) {
        // 反向：B 在 A 之前就发起（ts < A.finishedAt）
        for (let k = 0; k < anchorIndex; k += 1) {
          const entry = pool[k]
          if (!afterTest(entry.url)) continue
          const ts = Number(entry.ts)
          if (Number.isFinite(ts) && ts < anchorFinishedAt) { earliestAfter = entry; break }
        }
      }
      const delta = earliestAfter && Number.isFinite(Number(earliestAfter.ts)) ? Number(earliestAfter.ts) - anchorFinishedAt : null
      violations.push({
        kind: 'order-violated',
        before: beforeUrl,
        after: afterUrl,
        detail: earliestAfter
          ? 'order 违规：' + afterUrl + ' 在 ' + beforeUrl + ' 响应完成前 ' + Math.abs(delta || 0) + 'ms 发起（前置未落定）'
          : 'order 违规：' + beforeUrl + ' 响应完成后未捕获到后续请求 ' + afterUrl,
        beforeFinishedAt: anchorFinishedAt,
        afterTs: earliestAfter ? Number(earliestAfter.ts) : null,
        deltaMs: delta,
      })
      pairs.push({ before: beforeUrl, after: afterUrl, ok: false, deltaMs: delta })
      break
    }
    pairs.push({ before: beforeUrl, after: afterUrl, ok: true, deltaMs: Number(afterEntry.ts) - anchorFinishedAt })
    cursorEntry = afterEntry
    cursorIndex = afterIndex
  }
  return { ok: violations.length === 0, violations, pairs, actualSequence }
}

export interface ForbidSpec {
  urlPattern: string
  method?: string
  frameUrl?: string | null
}

export interface ForbidResult {
  ok: boolean
  matched: RequestEntry[]
  matchedSummaries: string[]
  actualSequence: string[]
}

/** 禁止请求（R2）：pattern 命中任意一条即失败（含未完成 / 失败状态）。 */
function evaluateForbid(entries: unknown, spec: ForbidSpec): ForbidResult {
  const pool = poolOf(entries, spec && spec.frameUrl)
  const test = matcherOf(spec.urlPattern)
  const method = spec.method ? String(spec.method).toUpperCase() : null
  const matched = pool.filter((entry) => {
    if (!entry) return false
    if (method && String(entry.method || 'GET').toUpperCase() !== method) return false
    return test(entry.url)
  })
  return {
    ok: matched.length === 0,
    matched,
    matchedSummaries: matched.map(describeEntry),
    actualSequence: describeSequence(pool),
  }
}

export interface CountSpec {
  urlPattern: string
  method?: string
  status?: number | null
  frameUrl?: string | null
  count?: number
  atLeast?: number
  atMost?: number
  not?: boolean
}

export interface CountResult {
  status: 'pass' | 'fail' | 'pending'
  matched: number
  /** pending 时是否已确定永远不可能满足（count 超了）无意义；fail 时 reason */
  reason?: 'request-missing' | 'request-count-mismatch' | 'request-forbidden'
  detail?: string
}

/**
 * 请求次数判定（R4）：count 恰好 N / atLeast ≥N / atMost ≤N（隐含 ≥1，除非 not）/ not 命中数为 0。
 * 返回 tri-state 供 request op 轮询：
 *   use status 过滤时只算 status 匹配的（含 null in-flight 不算命中）。
 */
function evaluateRequestCount(entries: unknown, spec: CountSpec): CountResult {
  const pool = poolOf(entries, spec && spec.frameUrl)
  const test = matcherOf(spec.urlPattern)
  const method = spec.method ? String(spec.method).toUpperCase() : null
  const status = spec.status == null ? null : Number(spec.status)
  let matched = 0
  for (const entry of pool) {
    if (!entry) continue
    if (method && String(entry.method || 'GET').toUpperCase() !== method) continue
    if (status !== null && entry.status !== status) continue
    if (!test(entry.url)) continue
    matched += 1
  }
  if (spec.not) {
    if (matched > 0) {
      return { status: 'fail', matched, reason: 'request-forbidden', detail: 'request 禁止请求出现: ' + spec.urlPattern + ' 命中 ' + matched + ' 条' }
    }
    return { status: 'pass', matched }
  }
  if (spec.count !== undefined && spec.count !== null) {
    if (matched > spec.count) {
      return { status: 'fail', matched, reason: 'request-count-mismatch', detail: 'request 次数不符: ' + spec.urlPattern + ' 期望恰好 ' + spec.count + ' 条，已命中 ' + matched + ' 条' }
    }
    if (matched >= spec.count) return { status: 'pass', matched }
    return { status: 'pending', matched }
  }
  const atLeast = spec.atLeast === undefined || spec.atLeast === null ? (spec.atMost !== undefined && spec.atMost !== null ? 1 : 1) : spec.atLeast
  if (spec.atMost !== undefined && spec.atMost !== null && matched > spec.atMost) {
    return { status: 'fail', matched, reason: 'request-count-mismatch', detail: 'request 次数超上限: ' + spec.urlPattern + ' 期望至多 ' + spec.atMost + ' 条，已命中 ' + matched + ' 条' }
  }
  if (matched >= atLeast) return { status: 'pass', matched }
  return { status: 'pending', matched }
}

export interface ParamDepResult {
  ok: boolean
  expected?: unknown
  actual?: unknown
  reason?: 'param-dep-mismatch'
  detail?: string
  fromSeq?: number
  requestSeq?: number
}

/** 点路径取值：`items[0].id` / `a.b[1].c` / 纯 `id`；不存在返回 { found:false }。 */
function extractPath(root: unknown, pathExpr: string): { found: boolean; value?: unknown } {
  const expr = String(pathExpr == null ? '' : pathExpr).trim()
  if (!expr) return { found: false }
  const tokens: Array<string | number> = []
  const re = /\[(\d+)\]|([^.[\]]+)/g
  let match: RegExpExecArray | null
  while ((match = re.exec(expr)) !== null) {
    if (match[1] !== undefined) tokens.push(Number(match[1]))
    else if (match[2] !== undefined && match[2] !== '') tokens.push(match[2])
  }
  let current: any = root
  for (const token of tokens) {
    if (current === null || current === undefined) return { found: false }
    if (typeof token === 'number') {
      if (!Array.isArray(current) || token >= current.length) return { found: false }
      current = current[token]
    } else {
      if (typeof current !== 'object' || Array.isArray(current)) return { found: false }
      if (!Object.prototype.hasOwnProperty.call(current, token)) return { found: false }
      current = current[token]
    }
  }
  return { found: true, value: current }
}

export type InSelector =
  | { kind: 'query'; name: string }
  | { kind: 'body-path'; path: string }
  | { kind: 'body' }
  | { kind: 'invalid'; error: string }

/** 解析 paramDep.in：`query.<名>` / `body.<路径>` / `body`。 */
function parseInSelector(raw: unknown): InSelector {
  const text = String(raw == null ? '' : raw).trim()
  if (text === 'body') return { kind: 'body' }
  if (text.startsWith('query.')) {
    const name = text.slice('query.'.length)
    if (!name) return { kind: 'invalid', error: 'in 的 query.<参数名> 缺少参数名' }
    return { kind: 'query', name }
  }
  if (text.startsWith('body.')) {
    const path = text.slice('body.'.length)
    if (!path) return { kind: 'invalid', error: 'in 的 body.<路径> 缺少路径' }
    return { kind: 'body-path', path }
  }
  return { kind: 'invalid', error: 'in 只支持 query.<名> / body.<路径> / body' }
}

/** 从目标请求中按 in 选择器取值（query / body）；取不到返回 { found:false }。 */
function readSelectorFromRequest(url: string, requestBodyText: string | null | undefined, selector: InSelector): { found: boolean; value?: unknown } {
  if (selector.kind === 'query') {
    try {
      const parsed = new URL(url, 'http://placeholder.local')
      if (!parsed.searchParams.has(selector.name)) return { found: false }
      return { found: true, value: parsed.searchParams.get(selector.name) }
    } catch (_err) {
      return { found: false }
    }
  }
  const body = requestBodyText == null ? '' : String(requestBodyText)
  if (selector.kind === 'body') {
    return { found: body.length > 0, value: body }
  }
  if (selector.kind === 'body-path') {
    try {
      const json = JSON.parse(body)
      return extractPath(json, selector.path)
    } catch (_err) {
      return { found: false }
    }
  }
  return { found: false }
}

export interface ParamDepSpec {
  request: string
  from: string
  field: string
  in: string
  frameUrl?: string | null
}

export interface ParamDepExchangeLookup {
  /** 取某请求条目的响应体文本（由调用方从流量捕获层提供；未捕获返回 null）。 */
  responseBodyText: (entry: RequestEntry) => string | null
  /** 取某请求条目的请求体文本。 */
  requestBodyText: (entry: RequestEntry) => string | null
}

function valuesEqual(expected: unknown, actual: unknown): boolean {
  if (expected === actual) return true
  if (expected === null || actual === null || expected === undefined || actual === undefined) return false
  if (typeof expected === 'object' || typeof actual === 'object') {
    try { return JSON.stringify(expected) === JSON.stringify(actual) } catch (_err) { return false }
  }
  return String(expected) === String(actual)
}

/**
 * 参数依赖校验（R2 进阶）：B 的请求携带 A 响应字段值——数据依赖的直接证据。
 * 取数来源与 apiCapture 同源（A 的响应体须已被流量捕获层捕获：隐式规则来自 paramDep.from）。
 */
function evaluateParamDep(entries: unknown, spec: ParamDepSpec, lookup: ParamDepExchangeLookup): ParamDepResult {
  const pool = poolOf(entries, spec && spec.frameUrl)
  const selector = parseInSelector(spec.in)
  if (selector.kind === 'invalid') {
    return { ok: false, reason: 'param-dep-mismatch', actual: { error: selector.error }, detail: 'paramDep 配置错误: ' + selector.error }
  }
  const fromTest = matcherOf(spec.from)
  const requestTest = matcherOf(spec.request)
  const fromEntries = pool.filter((entry) => fromTest(entry.url))
  if (!fromEntries.length) {
    return { ok: false, reason: 'param-dep-mismatch', actual: { requestsTail: describeSequence(pool) }, detail: 'paramDep 失败：未捕获到来源请求 ' + spec.from }
  }
  // 从最近完成且有捕获响应体的来源条目取字段
  let source: RequestEntry | null = null
  let expected: unknown
  let sourceMissingReason = ''
  for (let i = fromEntries.length - 1; i >= 0; i -= 1) {
    const entry = fromEntries[i]
    const bodyText = lookup.responseBodyText(entry)
    if (bodyText == null) { sourceMissingReason = '来源响应体未捕获'; continue }
    let json: unknown
    try { json = JSON.parse(bodyText) } catch (_err) { sourceMissingReason = '来源响应体不是合法 JSON'; continue }
    const extracted = extractPath(json, spec.field)
    if (!extracted.found) { sourceMissingReason = '来源响应 JSON 中找不到字段 ' + spec.field; continue }
    source = entry
    expected = extracted.value
    break
  }
  if (!source) {
    return {
      ok: false,
      reason: 'param-dep-mismatch',
      actual: { from: spec.from, field: spec.field, requestsTail: describeSequence(pool) },
      detail: 'paramDep 失败：' + (sourceMissingReason || '来源响应体未捕获'),
    }
  }
  const requestEntries = pool.filter((entry) => requestTest(entry.url))
  if (!requestEntries.length) {
    return {
      ok: false,
      reason: 'param-dep-mismatch',
      expected,
      actual: { requestsTail: describeSequence(pool) },
      detail: 'paramDep 失败：未捕获到目标请求 ' + spec.request,
      fromSeq: source.seq,
    }
  }
  // 优先看来源完成之后发起的目标请求；没有则看全部
  const sourceFinishedAt = source.finishedAt == null ? null : Number(source.finishedAt)
  const afterSource = sourceFinishedAt === null
    ? []
    : requestEntries.filter((entry) => Number.isFinite(Number(entry.ts)) && Number(entry.ts) >= sourceFinishedAt)
  const candidates = afterSource.length ? afterSource : requestEntries
  let lastActual: unknown
  let anyFound = false
  for (const entry of candidates) {
    const bodyText = lookup.requestBodyText(entry)
    const actual = readSelectorFromRequest(entry.url, bodyText, selector)
    if (!actual.found) continue
    anyFound = true
    lastActual = actual.value
    // query 参数值天然是字符串（list 返回 number id 7 → detail?id=7 是 '7'），按字符串比较；
    // body.<path> 保持严格深比较；body 原文做子串包含。
    const match = selector.kind === 'body'
      ? String(actual.value).includes(String(expected))
      : selector.kind === 'query'
        ? String(actual.value) === String(expected)
        : valuesEqual(expected, actual.value)
    if (match) {
      return { ok: true, expected, actual: actual.value, fromSeq: source.seq, requestSeq: entry.seq }
    }
  }
  return {
    ok: false,
    reason: 'param-dep-mismatch',
    expected,
    actual: {
      value: anyFound ? lastActual : null,
      in: spec.in,
      ...(anyFound ? {} : { missing: true }),
      fromSeq: source.seq,
      requestsTail: describeSequence(pool),
    },
    detail: 'paramDep 失败：' + spec.request + ' 的 ' + spec.in + ' ' +
      (anyFound ? '实际 ' + JSON.stringify(lastActual) + '，期望 ' + JSON.stringify(expected) : '未取到（缺失）') +
      '（来源 ' + spec.from + ' 的 ' + spec.field + '）',
    fromSeq: source.seq,
  }
}

export {
  describeEntry,
  describeSequence,
  evaluateOrder,
  evaluateForbid,
  evaluateRequestCount,
  evaluateParamDep,
  extractPath,
  parseInSelector,
  readSelectorFromRequest,
  valuesEqual,
}
