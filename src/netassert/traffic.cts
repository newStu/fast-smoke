/**
 * 网络断言板块 · 流量捕获落盘与契约断言判定（接口契约断言方案 P1 + V3 R2/R4 合并线）。
 * - 纯函数：敏感头打码 / 体大小标记 / apiAssert 逐条评估（含 mismatch 规范化）；
 * - 薄 I/O：traffic/run-<n>/<seq>-meta.json + <seq>-req.body / <seq>-res.body（不截断；失败/中止照常写 meta）。
 * 断言用打码前的内存真实值；meta / 报告只落打码后的头。
 */

import fs from 'node:fs'
import path from 'node:path'
import C from '../constants.cjs'
import { redactUrl } from '../lib/network.cjs'
import { validateJsonExpected, matchHeaders, matchTextContains } from './assertJson.cjs'
import type { Mismatch, JsonMatchMode } from './assertJson.cjs'

export const SENSITIVE_HEADER_NAMES: readonly string[] = Object.freeze([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
])

export interface TrafficExchange {
  seq: number
  ts: number
  finishedAt: number | null
  url: string
  method: string
  resourceType: string
  frameUrl: string | null
  requestHeaders: Record<string, string>
  requestBodyText: string | null
  requestBodySize: number
  responseStatus: number | null
  responseHeaders: Record<string, string>
  responseBodyText: string | null
  responseBodySize: number
  responseBodyBinary?: boolean
  durationMs: number | null
  large: boolean
  huge: boolean
  captureErrors: string[]
  finished: boolean
  mockHit?: boolean
  mockPattern?: string | null
  trafficFile?: string | null
  requestBodyFile?: string | null
  responseBodyFile?: string | null
}

function headerValueString(value: unknown): string {
  return value == null ? '' : String(value)
}

/** 敏感头打码（大小写不敏感）：值替换为 `***`；其余原样。 */
function maskHeaders(headers: Record<string, unknown> | null | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!headers || typeof headers !== 'object') return out
  for (const key of Object.keys(headers)) {
    out[key] = SENSITIVE_HEADER_NAMES.includes(key.toLowerCase()) ? '***' : headerValueString(headers[key])
  }
  return out
}

/** 体大小标记：只标记不截断（large ≥1 MiB / huge ≥100 MiB）。 */
function bodySizeFlags(sizeBytes: number): { large: boolean; huge: boolean } {
  const size = Number.isFinite(sizeBytes) && sizeBytes > 0 ? sizeBytes : 0
  return { large: size >= C.LARGE_BODY_BYTES, huge: size >= C.HUGE_BODY_WARN_BYTES }
}

function isTextualContentType(contentType: string | null | undefined): boolean {
  const ct = String(contentType || '').toLowerCase()
  if (!ct) return true
  return ct.includes('json') || ct.startsWith('text/') || ct.includes('xml') || ct.includes('javascript') || ct.includes('x-www-form-urlencoded')
}

/** 流量目录名：`<flowOutDir>/traffic/run-<n>`（n 从 1 起，V3/契约方案）。 */
function trafficDirFor(flowOutDir: string, runIndex = 0): string {
  return path.join(flowOutDir, 'traffic', 'run-' + (runIndex + 1))
}

function trafficMetaFile(dir: string, seq: number): string {
  return path.join(dir, String(seq).padStart(3, '0') + '-meta.json')
}
function trafficReqBodyFile(dir: string, seq: number): string {
  return path.join(dir, String(seq).padStart(3, '0') + '-req.body')
}
function trafficResBodyFile(dir: string, seq: number): string {
  return path.join(dir, String(seq).padStart(3, '0') + '-res.body')
}

/** meta 形状（打码头；body 只记文件名/大小）。 */
function trafficMetaOf(exchange: TrafficExchange): any {
  return {
    seq: exchange.seq,
    ts: exchange.ts,
    finishedAt: exchange.finishedAt,
    url: redactUrl(exchange.url),
    method: exchange.method,
    resourceType: exchange.resourceType,
    frameUrl: exchange.frameUrl ? redactUrl(exchange.frameUrl) : null,
    requestHeaders: maskHeaders(exchange.requestHeaders),
    requestBodyFile: exchange.requestBodyFile || null,
    requestBodySize: exchange.requestBodySize,
    responseStatus: exchange.responseStatus,
    responseHeaders: maskHeaders(exchange.responseHeaders),
    responseBodyFile: exchange.responseBodyFile || null,
    responseBodySize: exchange.responseBodySize,
    durationMs: exchange.durationMs,
    large: exchange.large,
    huge: exchange.huge,
    captureErrors: exchange.captureErrors.slice(),
    ...(exchange.mockHit !== undefined ? { mockHit: exchange.mockHit } : {}),
    ...(exchange.mockPattern ? { mockPattern: exchange.mockPattern } : {}),
  }
}

/** 写一条流量：meta +（可选）原始体字节；写完即返回相对 traffic 目录的文件名。 */
function writeTrafficExchange(dir: string, exchange: TrafficExchange, reqBody?: Buffer | null, resBody?: Buffer | null): void {
  fs.mkdirSync(dir, { recursive: true })
  if (reqBody) {
    exchange.requestBodyFile = path.basename(trafficReqBodyFile(dir, exchange.seq))
    fs.writeFileSync(trafficReqBodyFile(dir, exchange.seq), reqBody)
  }
  if (resBody) {
    exchange.responseBodyFile = path.basename(trafficResBodyFile(dir, exchange.seq))
    fs.writeFileSync(trafficResBodyFile(dir, exchange.seq), resBody)
  }
  fs.writeFileSync(trafficMetaFile(dir, exchange.seq), JSON.stringify(trafficMetaOf(exchange), null, 2) + '\n', 'utf8')
}

function clearTrafficDir(dir: string): void {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_err) { /* ignore */ }
}

export interface ApiAssertSpec {
  urlPattern: string
  method?: string
  status?: number | null
  atLeast?: number
  mode?: JsonMatchMode
  responseJson?: unknown
  requestJson?: unknown
  responseContains?: string
  requestContains?: string
  headers?: Record<string, unknown>
  requestHeaders?: Record<string, unknown>
  query?: Record<string, string>
  timeout?: number
}

export interface ApiAssertFailure {
  entrySeq: number
  ts: number | null
  url: string
  method: string
  status: number | null
  mismatches: Mismatch[]
  totalMismatches: number
  captureError?: string
  trafficFile?: string | null
}

export interface ApiAssertEvaluation {
  ok: boolean
  matched: number
  passed: number
  latestFailure: ApiAssertFailure | null
  /** 每个候选条目的评估摘要（契约文档 / 诊断用） */
  candidates: Array<{ entrySeq: number; ok: boolean; mismatches: Mismatch[] }>
}

function urlMatches(pattern: string, url: string): boolean {
  const raw = String(pattern == null ? '' : pattern)
  if (raw.length > 2 && raw.startsWith('/')) {
    const last = raw.lastIndexOf('/')
    if (last > 0) {
      const flags = raw.slice(last + 1)
      if (/^[dgimsuvy]*$/.test(flags)) {
        try {
          const re = new RegExp(raw.slice(1, last), flags)
          re.lastIndex = 0
          return re.test(url)
        } catch (_err) { /* 无法编译按子串 */ }
      }
    }
  }
  return String(url).includes(raw)
}

/** URL query 参数子集断言（V4 F1）：期望的每个参数键值全等（字符串化），缺失或值不同都记 mismatch（side: request）。 */
function matchQueryParams(url: string, expected: Record<string, unknown>): Mismatch[] {
  const mismatches: Mismatch[] = []
  const raw = String(url || '')
  const qIdx = raw.indexOf('?')
  const params = new URLSearchParams(qIdx < 0 ? '' : raw.slice(qIdx + 1))
  for (const key of Object.keys(expected)) {
    const expectedValue = String(expected[key])
    const actual = params.get(key)
    if (actual === null) mismatches.push({ path: 'query.' + key, kind: 'value-mismatch', expected: expectedValue, actual: null })
    else if (actual !== expectedValue) mismatches.push({ path: 'query.' + key, kind: 'value-mismatch', expected: expectedValue, actual })
  }
  return mismatches
}

/** 评估单条候选流量对 apiAssert 全部断言条件的满足情况（返回 mismatch 列表，空 = 通过）。
 * 每个 mismatch 带 side 标注（headers / requestHeaders / request / response），契约文档按侧着色用。 */
function evaluateExchangeAgainstSpec(exchange: TrafficExchange, spec: ApiAssertSpec): { mismatches: Mismatch[]; captureError?: string } {
  const mismatches: Mismatch[] = []
  const push = (side: string, list: Mismatch[]): void => {
    for (const m of list) mismatches.push({ ...m, side } as Mismatch)
  }
  const mode: JsonMatchMode = spec.mode === 'exact' ? 'exact' : 'subset'
  const bodyError = exchange.captureErrors.length ? exchange.captureErrors.join('; ') : ''
  if (spec.headers !== undefined) {
    push('headers', matchHeaders(exchange.responseHeaders, spec.headers as Record<string, unknown>, 'headers'))
  }
  if (spec.requestHeaders !== undefined) {
    push('requestHeaders', matchHeaders(exchange.requestHeaders, spec.requestHeaders as Record<string, unknown>, 'requestHeaders'))
  }
  if (spec.query !== undefined) {
    push('request', matchQueryParams(exchange.url, spec.query as Record<string, unknown>))
  }
  if (spec.requestJson !== undefined) {
    if (exchange.requestBodyText == null) {
      push('request', [{ path: '$', kind: bodyError ? 'capture-unavailable' : 'not-json', expected: spec.requestJson, actual: bodyError || '请求体为空或未捕获' }])
    } else {
      let parsed: unknown
      let parseOk = true
      try { parsed = JSON.parse(exchange.requestBodyText) } catch (_err) { parseOk = false }
      if (!parseOk) push('request', [{ path: '$', kind: 'not-json', expected: spec.requestJson, actual: exchange.requestBodyText.slice(0, 200) }])
      else push('request', validateJsonExpected(parsed, spec.requestJson, mode).mismatches)
    }
  }
  if (spec.requestContains !== undefined) {
    if (exchange.requestBodyText == null) push('request', [{ path: '$', kind: bodyError ? 'capture-unavailable' : 'not-text', expected: spec.requestContains, actual: bodyError || '请求体为空或未捕获' }])
    else push('request', matchTextContains(exchange.requestBodyText, spec.requestContains, 'requestBody'))
  }
  if (spec.responseJson !== undefined) {
    if (exchange.responseBodyText == null) {
      const kind = exchange.responseBodyBinary ? 'binary' : (bodyError ? 'capture-unavailable' : 'not-json')
      push('response', [{ path: '$', kind, expected: spec.responseJson, actual: bodyError || '响应体为空或未捕获' }])
    } else {
      let parsed: unknown
      let parseOk = true
      try { parsed = JSON.parse(exchange.responseBodyText) } catch (_err) { parseOk = false }
      if (!parseOk) push('response', [{ path: '$', kind: 'not-json', expected: spec.responseJson, actual: exchange.responseBodyText.slice(0, 200) }])
      else push('response', validateJsonExpected(parsed, spec.responseJson, mode).mismatches)
    }
  }
  if (spec.responseContains !== undefined) {
    if (exchange.responseBodyText == null) {
      const kind = exchange.responseBodyBinary ? 'binary' : (bodyError ? 'capture-unavailable' : 'not-text')
      push('response', [{ path: '$', kind, expected: spec.responseContains, actual: bodyError || '响应体为空或未捕获' }])
    } else push('response', matchTextContains(exchange.responseBodyText, spec.responseContains, 'responseBody'))
  }
  return { mismatches, ...(bodyError && mismatches.some((m) => m.kind === 'capture-unavailable') ? { captureError: bodyError } : {}) }
}

/** 契约断言评估（纯函数）：候选 = 已完成且满足 urlPattern + method + status 的流量；全部条件通过才计数。 */
function evaluateApiAssert(exchanges: unknown, spec: ApiAssertSpec): ApiAssertEvaluation {
  const list = (Array.isArray(exchanges) ? exchanges : []) as TrafficExchange[]
  const method = spec.method ? String(spec.method).toUpperCase() : null
  const status = spec.status == null ? null : Number(spec.status)
  const atLeast = spec.atLeast === undefined || spec.atLeast === null ? 1 : Number(spec.atLeast)
  const candidates = list.filter((ex) => {
    if (!ex || ex.finished !== true) return false
    if (method && String(ex.method || 'GET').toUpperCase() !== method) return false
    if (status !== null && ex.responseStatus !== status) return false
    return urlMatches(spec.urlPattern, ex.url)
  })
  let passed = 0
  let latestFailure: ApiAssertFailure | null = null
  const summaries: ApiAssertEvaluation['candidates'] = []
  for (const ex of candidates) {
    const res = evaluateExchangeAgainstSpec(ex, spec)
    const ok = res.mismatches.length === 0
    if (ok) passed += 1
    summaries.push({ entrySeq: ex.seq, ok, mismatches: res.mismatches })
    if (!ok) {
      latestFailure = {
        entrySeq: ex.seq,
        ts: ex.ts,
        url: redactUrl(ex.url),
        method: String(ex.method || 'GET').toUpperCase(),
        status: ex.responseStatus,
        mismatches: res.mismatches.slice(0, C.API_MISMATCH_LIMIT),
        totalMismatches: res.mismatches.length,
        ...(res.captureError ? { captureError: res.captureError } : {}),
        ...(ex.trafficFile ? { trafficFile: ex.trafficFile } : {}),
      }
    }
  }
  return {
    ok: passed >= atLeast,
    matched: candidates.length,
    passed,
    latestFailure,
    candidates: summaries,
  }
}

export {
  maskHeaders,
  bodySizeFlags,
  isTextualContentType,
  trafficDirFor,
  trafficMetaFile,
  trafficReqBodyFile,
  trafficResBodyFile,
  trafficMetaOf,
  writeTrafficExchange,
  clearTrafficDir,
  urlMatches,
  evaluateExchangeAgainstSpec,
  evaluateApiAssert,
}
