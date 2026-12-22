/**
 * 网络断言板块 · 接口契约文档（接口契约断言方案 P2）。
 * - buildApiContractDoc：把第一遍流量 exchanges + apiAssert 断言汇总成机器可读契约模型
 *   （前端发了什么 / 后端返回什么 / 每个字段 已断言-未断言-不符 着色标注 / 大 body 链接与标记）；
 * - renderApiDocHtml：自包含彩色 HTML（图例 🟢 已断言 / 🟠 未断言 / 🔴 不符 / ⚪ 非 JSON·二进制，
 *   颜色 + 文字双编码；小 body 内嵌、大 body 只给大小 / 类型 / traffic 链接）；
 * - writeApiContractFiles：落 `<base>.api.json` + `<base>.api.html`（smoke-out 根，报告服务静态可读）。
 * 着色口径按拍板：图例叫「已断言 / 未断言 / 不符」，不冒充「前端用到 / 未用到」。
 * 纯函数 + 薄 I/O，node --test 直测；URL 一律打码（redactUrl）、头一律打码（maskHeaders）；
 * mismatch 按 side（request / response / headers / requestHeaders，traffic.cts 标注）分侧着色。
 */

import fs from 'node:fs'
import path from 'node:path'
import C from '../constants.cjs'
import { redactUrl } from '../lib/network.cjs'
import { maskHeaders, urlMatches, evaluateExchangeAgainstSpec } from './traffic.cjs'
import type { TrafficExchange, ApiAssertSpec } from './traffic.cjs'
import type { Mismatch } from './assertJson.cjs'

/** 与 traffic.cts 的 TrafficExchange 对齐的宽松形状（engine 侧经执行器取回，字段可能缺省）。 */
type ExchangeLike = Partial<TrafficExchange> & Record<string, any>

const INLINE_BODY_BYTES = C.LARGE_BODY_BYTES
const MISMATCH_CAP = C.API_MISMATCH_LIMIT
const LEAF_PATH_CAP = 1000
/** 单个字符串值在 HTML 里的展示上限（展示截断；traffic 原始文件永远完整） */
const VALUE_PREVIEW_LIMIT = 1000

export interface ApiAssertDocEntry {
  index: number
  urlPattern: string
  method?: string
  status?: number
  mode: string
  atLeast: number
  conditions: string[]
  ok: boolean | null
  matched?: number
  passed?: number
  reason?: string
  mismatchCount?: number
}

export interface ApiBodyModel {
  kind: 'json' | 'text' | 'binary' | 'empty' | 'unavailable'
  value?: unknown
  text?: string
  sizeBytes: number
  contentType: string
  file?: string
  errors?: string[]
}

export interface ApiExchangeDoc {
  seq: number
  ts: number | null
  url: string
  method: string
  resourceType: string
  status: number | null
  durationMs: number | null
  mockHit?: boolean
  mockPattern?: string | null
  large: boolean
  huge: boolean
  requestHeaders: Record<string, string>
  responseHeaders: Record<string, string>
  request: ApiBodyModel
  response: ApiBodyModel
  assertRefs: number[]
  responseAssertedPaths: string[]
  requestAssertedPaths: string[]
  responseMissingExpected: string[]
  requestMissingExpected: string[]
  assertedResponseHeaders: string[]
  assertedRequestHeaders: string[]
  mismatches: Mismatch[]
  unassertedFields: number
  trafficFiles: { meta?: string; reqBody?: string; resBody?: string }
}

export interface ApiContractDoc {
  kind: 'api-contract'
  version: 1
  flow: string
  generatedAt: number
  run: { index: number; total: number }
  summary: {
    exchanges: number
    assertedExchanges: number
    mismatchExchanges: number
    asserts: { total: number; passed: number }
    large: number
    huge: number
    unassertedFields: number
  }
  asserts: ApiAssertDocEntry[]
  exchanges: ApiExchangeDoc[]
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function pathJoinKey(prefix: string, key: string): string {
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)) return prefix === '$' ? '$.' + key : prefix + '.' + key
  return prefix + '[' + JSON.stringify(key) + ']'
}

function pathJoinIndex(prefix: string, index: number): string {
  return prefix + '[' + index + ']'
}

/** 期望 JSON 树里被断言引用的全部节点路径（除根 $；对象逐键、数组按下标、叶子含自身）。 */
function collectAssertedPaths(expected: unknown, prefix = '$', out: string[] = []): string[] {
  if (Array.isArray(expected)) {
    for (let i = 0; i < expected.length; i += 1) {
      const p = pathJoinIndex(prefix, i)
      out.push(p)
      collectAssertedPaths(expected[i], p, out)
    }
    return out
  }
  if (isPlainObject(expected)) {
    for (const key of Object.keys(expected)) {
      const p = pathJoinKey(prefix, key)
      out.push(p)
      collectAssertedPaths(expected[key], p, out)
    }
    return out
  }
  return out
}

/** 实际 JSON 的叶子路径集合（叶子 = 原始值 / 空对象 / 空数组；封顶防爆炸）。 */
function collectLeafPaths(value: unknown, prefix = '$', out: string[] = []): string[] {
  if (out.length >= LEAF_PATH_CAP) return out
  if (Array.isArray(value)) {
    if (value.length === 0) { out.push(prefix); return out }
    for (let i = 0; i < value.length; i += 1) collectLeafPaths(value[i], pathJoinIndex(prefix, i), out)
    return out
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value)
    if (keys.length === 0) { out.push(prefix); return out }
    for (const key of keys) collectLeafPaths(value[key], pathJoinKey(prefix, key), out)
    return out
  }
  out.push(prefix)
  return out
}

/**
 * 期望树里「实际值缺失」的路径（缺键 / 数组短于期望前缀）。
 * 只记最上层缺失节点（子树随父缺失，不逐层刷屏）。
 */
function collectMissingExpectedPaths(actual: unknown, expected: unknown, prefix = '$', out: string[] = []): string[] {
  if (Array.isArray(expected)) {
    const actualList = Array.isArray(actual) ? actual : []
    for (let i = 0; i < expected.length; i += 1) {
      const p = pathJoinIndex(prefix, i)
      if (i >= actualList.length) { out.push(p); continue }
      collectMissingExpectedPaths(actualList[i], expected[i], p, out)
    }
    return out
  }
  if (isPlainObject(expected)) {
    const actualObj = isPlainObject(actual) ? actual : {}
    for (const key of Object.keys(expected)) {
      const p = pathJoinKey(prefix, key)
      if (!Object.prototype.hasOwnProperty.call(actualObj, key)) { out.push(p); continue }
      collectMissingExpectedPaths(actualObj[key], expected[key], p, out)
    }
    return out
  }
  return out
}

function contentTypeOf(exchange: ExchangeLike, side: 'request' | 'response'): string {
  const headers = side === 'request' ? exchange.requestHeaders : exchange.responseHeaders
  if (isPlainObject(headers)) {
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === 'content-type') return String(headers[key])
    }
  }
  return ''
}

/** 体模型：json（可内嵌解析值）/ text / binary / empty / unavailable；大 body 不内嵌内容只留链接。 */
function bodyModelOf(exchange: ExchangeLike, side: 'request' | 'response', flowDirName: string): ApiBodyModel {
  const text = side === 'request' ? exchange.requestBodyText : exchange.responseBodyText
  const size = side === 'request' ? exchange.requestBodySize : exchange.responseBodySize
  const fileBase = side === 'request' ? exchange.requestBodyFile : exchange.responseBodyFile
  const errors: string[] = Array.isArray(exchange.captureErrors) ? exchange.captureErrors.slice() : []
  const binary = side === 'response' ? exchange.responseBodyBinary === true : false
  const contentType = contentTypeOf(exchange, side)
  const file = typeof fileBase === 'string' && fileBase ? flowDirName + '/traffic/run-1/' + fileBase : undefined
  const sizeBytes = typeof size === 'number' && size > 0 ? size : 0
  const model: ApiBodyModel = { kind: 'empty', sizeBytes, contentType }
  if (errors.length) { model.kind = 'unavailable'; model.errors = errors }
  else if (binary) model.kind = 'binary'
  else if (typeof text === 'string' && text.length > 0) {
    if (sizeBytes <= INLINE_BODY_BYTES) {
      let parsed: unknown
      let ok = true
      try { parsed = JSON.parse(text) } catch (_err) { ok = false }
      if (ok) { model.kind = 'json'; model.value = parsed } else { model.kind = 'text'; model.text = text }
    } else {
      // 大 body：内容不进文档（HTML / JSON 都不内嵌），给大小与 traffic 链接
      model.kind = 'text'
    }
  }
  if (file) model.file = file
  return model
}

function specMatchesExchange(spec: ApiAssertSpec, exchange: ExchangeLike): boolean {
  if (exchange.finished !== true) return false
  if (spec.method && String(exchange.method || 'GET').toUpperCase() !== String(spec.method).toUpperCase()) return false
  if (spec.status != null && exchange.responseStatus !== spec.status) return false
  return urlMatches(spec.urlPattern, String(exchange.url || ''))
}

function conditionFieldsOf(op: Record<string, any>): string[] {
  const fields = ['status', 'responseJson', 'requestJson', 'responseContains', 'requestContains', 'headers', 'requestHeaders']
  return fields.filter((f) => op[f] !== undefined)
}

function headerNamesOf(op: Record<string, any>, field: 'headers' | 'requestHeaders'): string[] {
  const value = op[field]
  if (!isPlainObject(value)) return []
  return Object.keys(value).map((k) => k.toLowerCase())
}

function parseBodyJson(exchange: ExchangeLike, side: 'request' | 'response'): { value: unknown; ok: boolean } {
  const text = side === 'request' ? exchange.requestBodyText : exchange.responseBodyText
  if (typeof text !== 'string' || !text.length) return { value: null, ok: false }
  try { return { value: JSON.parse(text), ok: true } } catch (_err) { return { value: null, ok: false } }
}

/**
 * 组装契约文档模型（纯函数）。
 * @param input.flow flow 对象（取 name / apiAssert op 清单）
 * @param input.exchanges 第一遍流量 exchanges（执行器内存原值，头在这里统一打码）
 * @param input.steps 报告 steps（apiAssert 的执行结论 ok / matched / passed / reason）
 * @param input.meta { runIndex, runTotal }
 */
function buildApiContractDoc(input: { flow: any; exchanges: ExchangeLike[]; steps?: any[]; meta?: { runIndex?: number; runTotal?: number } }): ApiContractDoc {
  const flow = input.flow && typeof input.flow === 'object' ? input.flow : {}
  const exchanges = Array.isArray(input.exchanges) ? input.exchanges : []
  const steps = Array.isArray(input.steps) ? input.steps : []
  const flowDirName = String(flow.name || 'flow')

  // apiAssert op 按出现顺序（setup / steps / expectedChecks）；结论按同名 op 的 steps 记录顺序对齐
  const assertOps: Record<string, any>[] = []
  for (const listKey of ['setup', 'steps', 'expectedChecks']) {
    const list = Array.isArray((flow as any)[listKey]) ? (flow as any)[listKey] : []
    for (const op of list) {
      if (op && op.op === 'apiAssert') assertOps.push(op)
    }
  }
  const assertSteps = steps.filter((s: any) => s && s.op === 'apiAssert')

  const asserts: ApiAssertDocEntry[] = assertOps.map((op, index) => {
    const record: any = assertSteps[index] || {}
    const mismatches: Mismatch[] = Array.isArray(record.actual && record.actual.mismatches) ? record.actual.mismatches : []
    return {
      index,
      urlPattern: String(op.urlPattern || ''),
      ...(op.method !== undefined ? { method: String(op.method) } : {}),
      ...(op.status !== undefined ? { status: op.status } : {}),
      mode: op.mode === 'exact' ? 'exact' : 'subset',
      atLeast: op.atLeast === undefined ? 1 : op.atLeast,
      conditions: conditionFieldsOf(op),
      ok: typeof record.ok === 'boolean' ? record.ok : null,
      ...(record.actual && typeof record.actual.matched === 'number' ? { matched: record.actual.matched } : {}),
      ...(record.actual && typeof record.actual.passed === 'number' ? { passed: record.actual.passed } : {}),
      ...(record.reason ? { reason: String(record.reason) } : {}),
      ...(mismatches.length ? { mismatchCount: mismatches.length } : {}),
    }
  })

  const exchangeDocs: ApiExchangeDoc[] = exchanges.map((exchange) => {
    const matchedAsserts = assertOps
      .map((op, index) => ({ op, index }))
      .filter(({ op }) => specMatchesExchange(op as ApiAssertSpec, exchange))

    // 全部命中断言的 mismatch 合并（带 assertIndex 与 side；按路径去重）
    const seen = new Set<string>()
    const mismatches: Mismatch[] = []
    for (const { op, index } of matchedAsserts) {
      const res = evaluateExchangeAgainstSpec(exchange as TrafficExchange, op as ApiAssertSpec)
      for (const m of res.mismatches) {
        const key = m.path + '|' + m.kind + '|' + String((m as any).side || '')
        if (seen.has(key)) continue
        seen.add(key)
        mismatches.push({ ...m, assertIndex: index } as Mismatch)
      }
    }
    mismatches.sort((a, b) => String(a.path).localeCompare(String(b.path)))

    const responseParsed = parseBodyJson(exchange, 'response')
    const requestParsed = parseBodyJson(exchange, 'request')
    const responseAssertedPaths: string[] = []
    const requestAssertedPaths: string[] = []
    const responseMissing = new Set<string>()
    const requestMissing = new Set<string>()
    const assertedResponseHeaders = new Set<string>()
    const assertedRequestHeaders = new Set<string>()
    for (const { op } of matchedAsserts) {
      if (op.responseJson !== undefined) {
        responseAssertedPaths.push(...collectAssertedPaths(op.responseJson))
        for (const p of collectMissingExpectedPaths(responseParsed.value, op.responseJson)) responseMissing.add(p)
      }
      if (op.requestJson !== undefined) {
        requestAssertedPaths.push(...collectAssertedPaths(op.requestJson))
        for (const p of collectMissingExpectedPaths(requestParsed.value, op.requestJson)) requestMissing.add(p)
      }
      for (const name of headerNamesOf(op, 'headers')) assertedResponseHeaders.add(name)
      for (const name of headerNamesOf(op, 'requestHeaders')) assertedRequestHeaders.add(name)
    }

    const responseModel = bodyModelOf(exchange, 'response', flowDirName)
    const requestModel = bodyModelOf(exchange, 'request', flowDirName)
    // 未断言叶子数：只对可内嵌的 JSON 响应体统计（大 body / 二进制 / 非 JSON 不数）
    let unasserted = 0
    if (responseModel.kind === 'json') {
      const asserted = new Set(responseAssertedPaths)
      const mismatchPaths = new Set(
        mismatches.filter((m) => (m as any).side === 'response' && String(m.path).startsWith('$')).map((m) => String(m.path)),
      )
      for (const leaf of collectLeafPaths(responseModel.value)) {
        if (!asserted.has(leaf) && !mismatchPaths.has(leaf)) unasserted += 1
      }
    }

    const metaFile = typeof exchange.trafficFile === 'string' && exchange.trafficFile ? exchange.trafficFile : undefined
    const doc: ApiExchangeDoc = {
      seq: typeof exchange.seq === 'number' ? exchange.seq : 0,
      ts: exchange.ts == null ? null : exchange.ts,
      url: redactUrl(String(exchange.url || '')),
      method: String(exchange.method || 'GET').toUpperCase(),
      resourceType: String(exchange.resourceType || ''),
      status: exchange.responseStatus == null ? null : exchange.responseStatus,
      durationMs: exchange.durationMs == null ? null : exchange.durationMs,
      large: exchange.large === true,
      huge: exchange.huge === true,
      requestHeaders: maskHeaders(exchange.requestHeaders as any),
      responseHeaders: maskHeaders(exchange.responseHeaders as any),
      request: requestModel,
      response: responseModel,
      assertRefs: matchedAsserts.map(({ index }) => index),
      responseAssertedPaths,
      requestAssertedPaths,
      responseMissingExpected: Array.from(responseMissing).sort(),
      requestMissingExpected: Array.from(requestMissing).sort(),
      assertedResponseHeaders: Array.from(assertedResponseHeaders),
      assertedRequestHeaders: Array.from(assertedRequestHeaders),
      mismatches: mismatches.slice(0, MISMATCH_CAP),
      unassertedFields: unasserted,
      trafficFiles: {},
    }
    if (exchange.mockHit) { doc.mockHit = true; doc.mockPattern = exchange.mockPattern || null }
    if (metaFile) doc.trafficFiles.meta = flowDirName + '/' + metaFile
    if (requestModel.file) doc.trafficFiles.reqBody = requestModel.file
    if (responseModel.file) doc.trafficFiles.resBody = responseModel.file
    return doc
  })

  const assertsPassed = asserts.filter((a) => a.ok === true).length
  const summary = {
    exchanges: exchangeDocs.length,
    assertedExchanges: exchangeDocs.filter((e) => e.assertRefs.length > 0).length,
    mismatchExchanges: exchangeDocs.filter((e) => e.mismatches.length > 0).length,
    asserts: { total: asserts.length, passed: assertsPassed },
    large: exchangeDocs.filter((e) => e.large).length,
    huge: exchangeDocs.filter((e) => e.huge).length,
    unassertedFields: exchangeDocs.reduce((sum, e) => sum + e.unassertedFields, 0),
  }

  return {
    kind: 'api-contract',
    version: 1,
    flow: flowDirName,
    generatedAt: Date.now(),
    run: { index: input.meta && input.meta.runIndex ? input.meta.runIndex : 1, total: input.meta && input.meta.runTotal ? input.meta.runTotal : 1 },
    summary,
    asserts,
    exchanges: exchangeDocs,
  }
}

// ── HTML 渲染 ───────────────────────────────────────────────────────────────

function escapeHtml(value: unknown): string {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KiB'
  if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MiB'
  return (bytes / 1024 / 1024 / 1024).toFixed(2) + ' GiB'
}

interface TreeCtx {
  asserted: Set<string>
  mismatchByPath: Map<string, Mismatch[]>
  missing: Set<string>
}

function shortJson(value: unknown): string {
  let text: string
  try { text = JSON.stringify(value) } catch (_err) { text = String(value) }
  if (text === undefined) text = String(value)
  return text.length > 200 ? text.slice(0, 200) + '…' : text
}

/** 单个叶子值 HTML（红 > 绿 > 橙 着色；长字符串展示截断，完整看 traffic）。 */
function renderLeafValue(value: unknown, path: string, ctx: TreeCtx): string {
  const shown = JSON.stringify(value)
  let display = shown == null ? 'undefined' : shown
  if (display.length > VALUE_PREVIEW_LIMIT) {
    display = display.slice(0, VALUE_PREVIEW_LIMIT) + '…（展示截断，完整值见 traffic 文件）'
  }
  const mismatches = ctx.mismatchByPath.get(path)
  if (mismatches && mismatches.length) {
    const detail = mismatches.map((m) => {
      const expected = escapeHtml(shortJson(m.expected))
      const actual = escapeHtml(shortJson(m.actual))
      return '<div class="jmm-line">期望 ' + expected + ' / 实际 ' + actual + '（' + escapeHtml(m.kind) + '）</div>'
    }).join('')
    return '<span class="jv mm">🔴 ' + escapeHtml(display) + '</span>' + detail
  }
  if (ctx.asserted.has(path)) return '<span class="jv a">🟢 ' + escapeHtml(display) + '</span>'
  return '<span class="jv u">🟠 ' + escapeHtml(display) + '</span>'
}

/** 该对象节点下「期望存在但实际缺失」的直接子键（identifier 或带引号键）。 */
function missingChildKeys(missing: Set<string>, path: string): string[] {
  const keys: string[] = []
  for (const p of missing) {
    let rest = ''
    if (p.startsWith(path + '.')) rest = p.slice(path.length + 1)
    else if (p.startsWith(path + '[')) {
      rest = p.slice(path.length)
      const m = rest.match(/^\["((?:[^"\\]|\\.)*)"\](?:\.|\[|$)/)
      if (m) { keys.push(JSON.parse('"' + m[1] + '"')); continue }
      continue
    } else continue
    if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(rest)) keys.push(rest)
  }
  return keys
}

/** 该数组节点下「期望存在但实际缺失」的下标。 */
function missingChildIndices(missing: Set<string>, path: string): number[] {
  const indices: number[] = []
  for (const p of missing) {
    if (!p.startsWith(path + '[')) continue
    const m = p.slice(path.length).match(/^\[(\d+)\](?:\.|\[|$)/)
    if (m) indices.push(Number(m[1]))
  }
  return indices
}

/** 对象 / 数组 / 叶子的递归着色渲染（缺失期望键补 🔴 占位）。 */
function renderJsonTree(value: unknown, path: string, ctx: TreeCtx, depth: number): string {
  const pad = 'padding-left:' + depth * 18 + 'px'
  if (Array.isArray(value)) {
    const missingIdx = missingChildIndices(ctx.missing, path).filter((i) => i >= value.length)
    if (!value.length && !missingIdx.length) {
      return '<div class="jline" style="' + pad + '">' + renderLeafValue(value, path, ctx) + '</div>'
    }
    const lines: string[] = []
    for (let i = 0; i < value.length; i += 1) {
      lines.push(renderJsonTree(value[i], pathJoinIndex(path, i), ctx, depth + 1))
    }
    for (const idx of missingIdx.sort((a, b) => a - b)) {
      lines.push('<div class="jline miss" style="padding-left:' + (depth + 1) * 18 + 'px">🔴 [' + idx + ']: ⟨缺失（数组短于期望）⟩</div>')
    }
    return '<div class="jline" style="' + pad + '">[ <span class="jnote">' + value.length + ' 项</span></div>' + lines.join('') +
      '<div class="jline" style="' + pad + '">]</div>'
  }
  if (isPlainObject(value)) {
    const missingKeys = missingChildKeys(ctx.missing, path)
    if (!Object.keys(value).length && !missingKeys.length) {
      return '<div class="jline" style="' + pad + '">' + renderLeafValue(value, path, ctx) + '</div>'
    }
    const lines: string[] = []
    for (const key of Object.keys(value)) {
      const childPath = pathJoinKey(path, key)
      lines.push('<div class="jline" style="padding-left:' + (depth + 1) * 18 + 'px"><span class="jk ' + nodeClassOf(childPath, ctx) + '">' + escapeHtml(JSON.stringify(key)) + '</span>: ' +
        renderJsonTree(value[key], childPath, ctx, 0) + '</div>')
    }
    for (const key of missingKeys.sort()) {
      const keyPath = pathJoinKey(path, key)
      lines.push('<div class="jline miss" style="padding-left:' + (depth + 1) * 18 + 'px"><span class="jk ' + nodeClassOf(keyPath, ctx) + '">' + escapeHtml(JSON.stringify(key)) + '</span>: <span class="jv mm">🔴 ⟨缺失⟩</span></div>')
    }
    return '<div class="jline" style="' + pad + '">{</div>' + lines.join('') +
      '<div class="jline" style="' + pad + '">}</div>'
  }
  return '<div class="jline" style="' + pad + '">' + renderLeafValue(value, path, ctx) + '</div>'
}

function nodeClassOf(path: string, ctx: TreeCtx): string {
  if (ctx.mismatchByPath.has(path)) return 'mm'
  if (ctx.asserted.has(path)) return 'a'
  return 'u'
}

/** 体段 HTML：JSON 树 / 原文 / 二进制 / 大 body 链接 / 读取失败原因。 */
function renderBodyHtml(model: ApiBodyModel, ctx: TreeCtx | null): string {
  const bits: string[] = []
  const sizeNote = '<div class="jnote">' + escapeHtml(formatBytes(model.sizeBytes)) + (model.contentType ? ' · ' + escapeHtml(model.contentType) : '') + '</div>'
  if (model.kind === 'json') {
    bits.push(sizeNote)
    if (ctx) bits.push(renderJsonTree(model.value, '$', ctx, 0))
    else bits.push('<pre class="jraw">' + escapeHtml(shortJson(model.value)) + '</pre>')
  } else if (model.kind === 'text') {
    bits.push(sizeNote)
    if (model.text !== undefined) {
      const preview = model.text.length > VALUE_PREVIEW_LIMIT ? model.text.slice(0, VALUE_PREVIEW_LIMIT) + '…（展示截断，完整值见 traffic 文件）' : model.text
      bits.push('<pre class="jraw">⚪ 非 JSON 原文\n' + escapeHtml(preview) + '</pre>')
    } else {
      bits.push('<div class="jv u">🟠 大 body（&gt; ' + formatBytes(INLINE_BODY_BYTES) + '）：内容不内嵌，完整原文见下方 traffic 文件</div>')
    }
  } else if (model.kind === 'binary') {
    bits.push('<div class="jv n">⚪ 二进制体，不做内容断言</div>' + sizeNote)
  } else if (model.kind === 'unavailable') {
    bits.push('<div class="jv mm">⚪ 体读取失败（无法验证，不算通过）: ' + escapeHtml((model.errors || []).join('; ')) + '</div>' + sizeNote)
  } else {
    bits.push('<div class="jv n">⚪ 空体</div>' + sizeNote)
  }
  if (model.file) bits.push('<div class="jfile">原始文件：<a href="' + escapeHtml(model.file) + '">' + escapeHtml(model.file) + '</a></div>')
  return bits.join('\n')
}

function groupByPath(mismatches: Mismatch[]): Map<string, Mismatch[]> {
  const map = new Map<string, Mismatch[]>()
  for (const m of mismatches) {
    if (!map.has(m.path)) map.set(m.path, [])
    map.get(m.path)!.push(m)
  }
  return map
}

function renderHeadersTable(headers: Record<string, string>, assertedNames: string[], mismatches: Mismatch[], label: string): string {
  const names = Object.keys(headers)
  if (!names.length) return '<div class="detail">无' + escapeHtml(label) + '</div>'
  const asserted = new Set(assertedNames)
  const mismatchByName = new Map<string, Mismatch[]>()
  for (const m of mismatches) {
    if (m.kind !== 'header-missing' && m.kind !== 'header-mismatch') continue
    const name = String(m.path).split('.').slice(1).join('.')
    if (!mismatchByName.has(name)) mismatchByName.set(name, [])
    mismatchByName.get(name)!.push(m)
  }
  const rows = names.map((name) => {
    const lower = name.toLowerCase()
    const mm = mismatchByName.get(lower)
    let badge = ''
    if (mm && mm.length) badge = '<span class="badge bad">🔴 不符</span>'
    else if (asserted.has(lower)) badge = '<span class="badge good">🟢 已断言</span>'
    const value = mm && mm.length && mm[0].kind === 'header-mismatch' && mm[0].actual != null ? String(mm[0].actual) : headers[name]
    const mmNote = mm && mm.length ? '<div class="jmm-line">期望 ' + escapeHtml(shortJson(mm[0].expected)) + '</div>' : ''
    return '<tr><td class="mono">' + escapeHtml(name) + '</td><td class="mono">' + escapeHtml(value) + '</td><td>' + badge + mmNote + '</td></tr>'
  }).join('')
  return '<table class="net-table"><thead><tr><th>头</th><th>值（敏感头打码）</th><th>断言</th></tr></thead><tbody>' + rows + '</tbody></table>'
}

/**
 * 契约文档 HTML（自包含，无外部依赖）。着色图例：🟢 已断言 / 🟠 未断言 / 🔴 不符 / ⚪ 非 JSON·二进制。
 * 小 body（≤1 MiB）内嵌 JSON 树；大 body 只给大小 / 类型 / traffic 链接。
 */
function renderApiDocHtml(doc: ApiContractDoc): string {
  const legend = '<div class="legend">' +
    '<span class="badge good">🟢 已断言</span> ' +
    '<span class="badge warn">🟠 未断言</span> ' +
    '<span class="badge bad">🔴 不符</span> ' +
    '<span class="badge">⚪ 非 JSON · 二进制 · 空体（不参与字段着色）</span>' +
    '<span class="note">着色口径是「断言是否覆盖」，不代表前端是否消费该字段</span></div>'

  const assertRows = doc.asserts.map((a) => {
    const okBadge = a.ok === true ? '<span class="badge good">✓ 通过</span>' : (a.ok === false ? '<span class="badge bad">✕ 未通过</span>' : '<span class="badge">—</span>')
    const target = (a.method ? a.method + ' ' : '') + a.urlPattern + (a.status !== undefined ? ' · status ' + a.status : '')
    const bits = [
      a.matched !== undefined || a.passed !== undefined ? 'matched ' + (a.matched === undefined ? '—' : a.matched) + ' / passed ' + (a.passed === undefined ? '—' : a.passed) : '',
      a.reason ? 'reason=' + a.reason : '',
      a.mismatchCount ? 'mismatches=' + a.mismatchCount : '',
    ].filter(Boolean).join(' · ')
    return '<tr class="' + (a.ok === false ? 'viol' : 'ok') + '"><td class="mono">#' + a.index + '</td><td class="mono">' + escapeHtml(target) + '</td>' +
      '<td class="mono">' + escapeHtml(a.mode) + (a.atLeast !== 1 ? ' · atLeast ' + a.atLeast : '') + '</td>' +
      '<td class="mono">' + escapeHtml(a.conditions.join(' / ')) + '</td><td>' + okBadge + '</td><td><div class="detail">' + escapeHtml(bits) + '</div></td></tr>'
  }).join('')
  const assertsHtml = doc.asserts.length
    ? '<h2>契约断言（apiAssert）</h2><div class="tablebox"><table class="net-table"><thead><tr><th>#</th><th>目标</th><th>档位</th><th>条件</th><th>结果</th><th>详情</th></tr></thead><tbody>' + assertRows + '</tbody></table></div>'
    : '<h2>契约断言（apiAssert）</h2><div class="detail">无（只有 apiCapture 纯记录，全部字段按「未断言」展示）</div>'

  const sections = doc.exchanges.map((ex) => {
    // 按 side 分流：请求体 / 响应体各自一棵树，互不串色；头断言只上头表
    const headerMismatches = ex.mismatches.filter((m) => m.kind === 'header-missing' || m.kind === 'header-mismatch')
    const bodyMismatches = ex.mismatches.filter((m) => m.kind !== 'header-missing' && m.kind !== 'header-mismatch')
    const reqMismatches = bodyMismatches.filter((m) => (m as any).side === 'request')
    const resMismatches = bodyMismatches.filter((m) => (m as any).side !== 'request')
    const reqCtx: TreeCtx = {
      asserted: new Set(ex.requestAssertedPaths),
      mismatchByPath: groupByPath(reqMismatches.filter((m) => String(m.path).startsWith('$'))),
      missing: new Set(ex.requestMissingExpected),
    }
    const resCtx: TreeCtx = {
      asserted: new Set(ex.responseAssertedPaths),
      mismatchByPath: groupByPath(resMismatches.filter((m) => String(m.path).startsWith('$'))),
      missing: new Set(ex.responseMissingExpected),
    }

    const statusCls = ex.status == null ? 'n' : (ex.status >= 200 && ex.status < 400 ? 'good' : 'bad')
    const flags: string[] = []
    if (ex.large) flags.push('large')
    if (ex.huge) flags.push('huge ⚠')
    const open = ex.mismatches.length ? ' open' : ''
    const trafficLinks = [
      ex.trafficFiles.meta ? '<a href="' + escapeHtml(ex.trafficFiles.meta) + '">meta</a>' : '',
      ex.trafficFiles.reqBody ? '<a href="' + escapeHtml(ex.trafficFiles.reqBody) + '">请求体</a>' : '',
      ex.trafficFiles.resBody ? '<a href="' + escapeHtml(ex.trafficFiles.resBody) + '">响应体</a>' : '',
    ].filter(Boolean).join(' · ')
    return '<details class="api-ex"' + open + '><summary>#' + ex.seq + ' <span class="mono">' + escapeHtml(ex.method) + ' ' + escapeHtml(ex.url) + '</span> ' +
      '<span class="badge ' + statusCls + '">' + escapeHtml(ex.status == null ? '…' : String(ex.status)) + '</span>' +
      (ex.mockHit ? ' <span class="badge">mock</span>' : '') +
      (flags.length ? ' <span class="badge warn">' + escapeHtml(flags.join(' / ')) + '</span>' : '') +
      (ex.assertRefs.length ? '' : ' <span class="badge warn">🟠 无断言覆盖</span>') +
      (ex.mismatches.length ? ' <span class="badge bad">🔴 ' + ex.mismatches.length + ' 不符</span>' : '') +
      '</summary>' +
      '<div class="api-ex-body">' +
      '<div class="detail">耗时 ' + escapeHtml(ex.durationMs == null ? '—' : ex.durationMs + 'ms') + ' · resourceType ' + escapeHtml(ex.resourceType || '—') +
      (trafficLinks ? ' · traffic：' + trafficLinks : '') + '</div>' +
      '<h3>前端发出（请求）</h3>' + renderHeadersTable(ex.requestHeaders, ex.assertedRequestHeaders, headerMismatches, '请求头') +
      '<div class="bodybox">' + renderBodyHtml(ex.request, reqCtx) + '</div>' +
      '<h3>后端返回（响应）</h3>' + renderHeadersTable(ex.responseHeaders, ex.assertedResponseHeaders, headerMismatches, '响应头') +
      '<div class="bodybox">' + renderBodyHtml(ex.response, resCtx) + '</div>' +
      '</div></details>'
  }).join('')

  const s = doc.summary
  const summaryHtml = '<div class="tablebox"><table class="net-table"><thead><tr><th>流量条数</th><th>有断言覆盖</th><th>有不符</th><th>断言通过 / 总数</th><th>large</th><th>huge</th><th>未断言字段数（响应 JSON 叶子）</th></tr></thead><tbody>' +
    '<tr><td class="mono">' + s.exchanges + '</td><td class="mono">' + s.assertedExchanges + '</td><td class="mono">' + s.mismatchExchanges + '</td>' +
    '<td class="mono">' + s.asserts.passed + ' / ' + s.asserts.total + '</td><td class="mono">' + s.large + '</td><td class="mono">' + s.huge + '</td><td class="mono">' + s.unassertedFields + '</td></tr></tbody></table></div>'

  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>' + escapeHtml(doc.flow) + ' · 接口契约文档</title><style>' + API_DOC_CSS + '</style></head><body>' +
    '<h1>接口契约文档 · ' + escapeHtml(doc.flow) + '</h1>' +
    '<p class="detail">生成于 ' + new Date(doc.generatedAt).toISOString() + ' · run ' + doc.run.index + '/' + doc.run.total +
    ' · 与 <span class="mono">' + escapeHtml(doc.flow) + '.report.html</span>（UI 冒烟报告）互补，只看真实请求 / 响应契约</p>' +
    legend + summaryHtml + assertsHtml +
    '<h2>流量明细（' + doc.exchanges.length + ' 条）</h2>' +
    (sections || '<div class="detail">本次没有捕获到流量</div>') +
    '</body></html>'
}

const API_DOC_CSS = [
  'body{font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;margin:16px auto;max-width:1200px;padding:0 16px;color:#1f2937;background:#f8fafc;font-size:14px;line-height:1.55}',
  'h1{font-size:20px;margin:8px 0}h2{font-size:16px;margin:20px 0 8px;border-bottom:1px solid #e5e7eb;padding-bottom:4px}h3{font-size:13px;margin:12px 0 6px;color:#475569}',
  '.detail{color:#64748b;font-size:12px}.mono{font-family:ui-monospace,Consolas,monospace;font-size:12px}.note{color:#94a3b8;font-size:12px;font-weight:normal}',
  '.legend{margin:10px 0}.badge{display:inline-block;border:1px solid #cbd5e1;border-radius:10px;padding:0 8px;font-size:12px;background:#fff;color:#475569}',
  '.badge.good{background:#dcfce7;border-color:#86efac;color:#166534}.badge.warn{background:#fef3c7;border-color:#fcd34d;color:#92400e}',
  '.badge.bad{background:#fee2e2;border-color:#fca5a5;color:#991b1b}.badge.n{background:#e2e8f0}',
  '.tablebox{overflow-x:auto;margin:8px 0}.net-table{border-collapse:collapse;width:100%;font-size:12px}',
  '.net-table th,.net-table td{border:1px solid #e2e8f0;padding:4px 8px;text-align:left;vertical-align:top}',
  '.net-table tr.viol{background:#fef2f2}.net-table tr.ok{background:transparent}',
  'details.api-ex{border:1px solid #e2e8f0;border-radius:8px;margin:8px 0;background:#fff}',
  'details.api-ex>summary{padding:8px 12px;cursor:pointer;font-size:13px}.api-ex-body{padding:0 12px 12px}',
  '.bodybox{border:1px solid #f1f5f9;border-radius:6px;background:#0f172a;color:#e2e8f0;padding:8px;overflow-x:auto}',
  '.jline{white-space:pre;font-family:ui-monospace,Consolas,monospace;font-size:12px}',
  '.jk{color:#94a3b8}.jk.a{color:#4ade80}.jk.u{color:#fbbf24}.jk.mm{color:#f87171}',
  '.jv.a{color:#4ade80}.jv.u{color:#fbbf24}.jv.mm{color:#f87171}.jv.n{color:#94a3b8}',
  '.jnote{color:#94a3b8;font-size:11px}.jmm-line{color:#f87171;font-size:11px;font-family:ui-monospace,Consolas,monospace;white-space:pre-wrap}',
  '.jline.miss{background:#450a0a;border-radius:3px}.jraw{white-space:pre-wrap;font-family:ui-monospace,Consolas,monospace;font-size:12px;color:#cbd5e1;margin:4px 0}',
  '.jfile{font-size:12px;margin-top:4px}.jfile a{color:#7dd3fc}a{color:#2563eb}',
].join('\n')

/** 落 `<base>.api.json` + `<base>.api.html`（薄 I/O；返回绝对路径）。 */
function writeApiContractFiles(doc: ApiContractDoc, out: { outDir: string; baseName: string }): { jsonPath: string; htmlPath: string } {
  fs.mkdirSync(out.outDir, { recursive: true })
  const jsonPath = path.join(out.outDir, out.baseName + '.api.json')
  const htmlPath = path.join(out.outDir, out.baseName + '.api.html')
  fs.writeFileSync(jsonPath, JSON.stringify(doc, null, 2) + '\n', 'utf8')
  fs.writeFileSync(htmlPath, renderApiDocHtml(doc), 'utf8')
  return { jsonPath, htmlPath }
}

export {
  collectAssertedPaths,
  collectLeafPaths,
  collectMissingExpectedPaths,
  buildApiContractDoc,
  renderApiDocHtml,
  API_DOC_CSS,
  writeApiContractFiles,
}
