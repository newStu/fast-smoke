/**
 * 网络断言板块 · responseOrder 纯函数判定层（V4 F5）：并发在途 / 乱序完成语义。
 * 与 order（V1 依赖序）并存：order 查「A 完成后 B 才发起」的数据依赖，responseOrder 查竞态——
 * 两请求同时在途、后发先回 / 先发后回覆盖状态。
 * expect 令牌白名单：first-starts-before-second（A.ts < B.ts）/ second-finishes-before-first（B.finishedAt < A.finishedAt）/
 * second-starts-before-first-finishes（重叠在途：B.ts < A.finishedAt）；缺省三条全查（完整「重叠且逆序完成」语义）。
 * 锚点挂起中（无 finishedAt）→ violations 记 unfinished，executor 轮询等释放再判。
 */

import { compileUrlPattern, redactUrl } from '../lib/network.cjs'

export interface ResponseOrderAnchorSpec {
  urlPattern: string
  method?: string
  occurrence?: number
}

export interface ResponseOrderEntry {
  url: string
  method?: string
  ts?: number | null
  finishedAt?: number | null
  finished?: boolean
  seq?: number
}

export type ResponseOrderToken = 'first-starts-before-second' | 'second-finishes-before-first' | 'second-starts-before-first-finishes'

export const RESPONSE_ORDER_TOKENS: readonly string[] = Object.freeze([
  'first-starts-before-second',
  'second-finishes-before-first',
  'second-starts-before-first-finishes',
])

export interface ResponseOrderAnchorSnapshot {
  seq: number | null
  ts: number | null
  finishedAt: number | null
  url: string
}

export interface ResponseOrderViolation {
  kind: 'missing-request' | 'unfinished' | 'response-order-violated'
  token: string
  detail: string
  first?: ResponseOrderAnchorSnapshot | null
  second?: ResponseOrderAnchorSnapshot | null
}

export interface ResponseOrderResult {
  ok: boolean
  violations: ResponseOrderViolation[]
  first: ResponseOrderAnchorSnapshot | null
  second: ResponseOrderAnchorSnapshot | null
  actualSequence: string[]
}

function snapshotOf(entry: ResponseOrderEntry): ResponseOrderAnchorSnapshot {
  return {
    seq: entry.seq == null ? null : entry.seq,
    ts: entry.ts == null ? null : Number(entry.ts),
    finishedAt: entry.finishedAt == null ? null : Number(entry.finishedAt),
    url: redactUrl(entry.url),
  }
}

function describeAnchorSnapshot(s: ResponseOrderAnchorSnapshot | null): string {
  if (!s) return '(未捕获)'
  return '#' + s.seq + ' ts=' + (s.ts == null ? '…' : s.ts) + ' finishedAt=' + (s.finishedAt == null ? '…' : s.finishedAt) + ' ' + s.url
}

/** 锚点解析：pattern + method 过滤后按 ts 排序取第 occurrence（1 起始，缺省 1）条。 */
export function resolveResponseOrderAnchor(pool: ResponseOrderEntry[], anchor: ResponseOrderAnchorSpec): { entry: ResponseOrderEntry; index: number } | null {
  const test = compileUrlPattern(anchor.urlPattern)
  const method = anchor.method ? String(anchor.method).toUpperCase() : null
  const matched: Array<{ entry: ResponseOrderEntry; index: number }> = []
  pool.forEach((entry, index) => {
    if (!entry) return
    if (method && String(entry.method || 'GET').toUpperCase() !== method) return
    if (!test(entry.url)) return
    matched.push({ entry, index })
  })
  matched.sort((a, b) => (Number(a.entry.ts) || 0) - (Number(b.entry.ts) || 0) || a.index - b.index)
  const occurrence = Number.isInteger(anchor.occurrence) && (anchor.occurrence as number) >= 1 ? (anchor.occurrence as number) : 1
  const picked = matched[occurrence - 1]
  return picked ? { entry: picked.entry, index: picked.index } : null
}

function isFinished(entry: ResponseOrderEntry): boolean {
  return entry.finished !== false && entry.finishedAt != null && Number.isFinite(Number(entry.finishedAt))
}

/** responseOrder 判定（纯函数，不改入参）：锚点缺失记 missing-request，挂起中记 unfinished，令牌不符记违规带两锚点对照。 */
export function evaluateResponseOrder(entries: unknown, spec: { first: ResponseOrderAnchorSpec; second: ResponseOrderAnchorSpec; expect?: string[] }): ResponseOrderResult {
  const pool = (Array.isArray(entries) ? entries : []) as ResponseOrderEntry[]
  const expect = Array.isArray(spec.expect) && spec.expect.length ? spec.expect : RESPONSE_ORDER_TOKENS.slice()
  const actualSequence = pool.slice(-20).map((e) => describeOrderEntry(e))
  const violations: ResponseOrderViolation[] = []

  const resolvedFirst = resolveResponseOrderAnchor(pool, spec.first)
  const resolvedSecond = resolveResponseOrderAnchor(pool, spec.second)
  const firstSnap = resolvedFirst ? snapshotOf(resolvedFirst.entry) : null
  const secondSnap = resolvedSecond ? snapshotOf(resolvedSecond.entry) : null

  if (!resolvedFirst) {
    violations.push({ kind: 'missing-request', token: '(anchor)', detail: 'responseOrder 违规：未捕获到 first 锚点请求 ' + spec.first.urlPattern + (spec.first.occurrence ? '（occurrence ' + spec.first.occurrence + '）' : ''), second: secondSnap })
  }
  if (!resolvedSecond) {
    violations.push({ kind: 'missing-request', token: '(anchor)', detail: 'responseOrder 违规：未捕获到 second 锚点请求 ' + spec.second.urlPattern + (spec.second.occurrence ? '（occurrence ' + spec.second.occurrence + '）' : ''), first: firstSnap })
  }
  if (!resolvedFirst || !resolvedSecond) {
    return { ok: false, violations, first: firstSnap, second: secondSnap, actualSequence }
  }

  const a = resolvedFirst.entry
  const b = resolvedSecond.entry
  const aTs = Number(a.ts)
  const bTs = Number(b.ts)

  for (const token of expect) {
    if (token === 'first-starts-before-second') {
      if (!Number.isFinite(aTs) || !Number.isFinite(bTs)) {
        violations.push({ kind: 'unfinished', token, detail: 'responseOrder 等待中：锚点尚未发起（无 ts）', first: firstSnap!, second: secondSnap! })
        continue
      }
      if (!(aTs < bTs)) {
        violations.push({
          kind: 'response-order-violated',
          token,
          detail: 'responseOrder 违规（' + token + '）：first 应先于 second 发起；实际 first ' + describeAnchorSnapshot(firstSnap) + '，second ' + describeAnchorSnapshot(secondSnap),
          first: firstSnap!,
          second: secondSnap!,
        })
      }
      continue
    }
    if (token === 'second-finishes-before-first') {
      if (!isFinished(a) || !isFinished(b)) {
        violations.push({ kind: 'unfinished', token, detail: 'responseOrder 等待中：锚点挂起未完成（无 finishedAt）', first: firstSnap!, second: secondSnap! })
        continue
      }
      const bFin = Number(b.finishedAt)
      const aFin = Number(a.finishedAt)
      if (!(bFin < aFin)) {
        violations.push({
          kind: 'response-order-violated',
          token,
          detail: 'responseOrder 违规（' + token + '）：second 应先于 first 完成；实际 first ' + describeAnchorSnapshot(firstSnap) + '，second ' + describeAnchorSnapshot(secondSnap),
          first: firstSnap!,
          second: secondSnap!,
        })
      }
      continue
    }
    if (token === 'second-starts-before-first-finishes') {
      if (!Number.isFinite(bTs) || !isFinished(a)) {
        violations.push({ kind: 'unfinished', token, detail: 'responseOrder 等待中：重叠在途判定需要 second 已发起且 first 已完成', first: firstSnap!, second: secondSnap! })
        continue
      }
      const aFin = Number(a.finishedAt)
      if (!(bTs < aFin)) {
        violations.push({
          kind: 'response-order-violated',
          token,
          detail: 'responseOrder 违规（' + token + '）：两请求应有重叠在途（second 发起早于 first 完成）；实际 first ' + describeAnchorSnapshot(firstSnap) + '，second ' + describeAnchorSnapshot(secondSnap),
          first: firstSnap!,
          second: secondSnap!,
        })
      }
      continue
    }
    violations.push({ kind: 'response-order-violated', token, detail: 'responseOrder 配置错误：未知 expect 令牌 ' + token })
  }

  return { ok: violations.length === 0, violations, first: firstSnap, second: secondSnap, actualSequence }
}

function describeOrderEntry(entry: ResponseOrderEntry): string {
  const method = String(entry.method || 'GET').toUpperCase()
  const status = (entry as any).status == null ? '…' : String((entry as any).status)
  return method + ' ' + redactUrl(entry.url) + ' ' + status
}

export { describeAnchorSnapshot }
