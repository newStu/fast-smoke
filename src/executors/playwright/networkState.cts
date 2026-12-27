/**
 * playwright 执行器 · 网络状态与流量捕获（架构治理方案 F1，自 playwright.cts 拆出）。
 * 职责边界：
 * - 请求 / 响应 / 失败 / console / pageerror / websocket 监听（attach/detach 供多页签与 dispose 复用）；
 * - apiCapture 流量捕获落盘（V3 R2/R4 + 契约断言线）：匹配规则 → captureTraffic 异步读体写 exchange；
 * - SSE 响应流自动捕获（P0-6）写入 rt.streamEntries（断言面在 capabilities）；
 * - 素材访问器：getNetworkState / getNetworkSummary / getRequestSequence / getTrafficExchanges /
 *   getConsoleErrors（报告组装在 netassert/reportSection.cts）。
 * 断言判定本身（request / apiAssert / netAssert op）在 netAssert.cts；mock 在 mock.cts。
 */

import { redactUrl, redactText, summarizeNetwork } from '../../lib/network.cjs'
import { urlMatches } from '../../netassert/traffic.cjs'
import { writeTrafficExchange, bodySizeFlags, isTextualContentType, trafficDirFor } from '../../netassert/traffic.cjs'
import { collectImplicitCaptureRules } from '../../netassert/flowScan.cjs'
import C from '../../constants.cjs'
import type { Page, Request as PWRequest, Response as PWResponse, WebSocket as PWWebSocket, ConsoleMessage, Route } from 'playwright-core'
import type { RequestEntry, StreamEntry, MockRecord, CaptureRule, TrafficExchange, ConsoleErrorEntry, SmokeExecutor, RequestSummary } from '../../types/internal.cjs'
import type { ExecutorRuntime } from './shared.cjs'
import { errorMessage, headerOf } from './shared.cjs'

/**
 * 网络状态子系统的创建与监听挂接：创建即把监听函数挂到 rt 上（attachPageListeners 供
 * expectPopup / dispose 复用），并立刻挂到主页面——与拆分前同步时序一致（createPlaywrightExecutor
 * 返回前监听必须就位，任何事件都不会漏）。captureRules 初始化也从 flow 扫描在这里完成。
 */
export function setupNetworkState(rt: ExecutorRuntime): void {
  // ── 网络断言板块 · 流量捕获（V3 R2/R4 + 接口契约断言线）────────────────────
  rt.captureRules = Array.isArray(rt.flow) ? [] : collectImplicitCaptureRules(rt.flow)
  rt.trafficDir = rt.flowOutDir ? trafficDirFor(rt.flowOutDir, rt.runIndex) : null

  const requests = rt.requests
  const requestMap = rt.requestMap
  const consoleErrors = rt.consoleErrors
  const streamEntries = rt.streamEntries
  const emit = rt.emit

  function requestResourceType(request: PWRequest | null): string {
    try { return typeof request?.resourceType === 'function' ? String(request.resourceType()) : '' } catch (_err) { return '' }
  }

  function matchesCaptureRule(request: PWRequest, url: string, method: string): boolean {
    const captureRules = rt.captureRules
    const rtype = requestResourceType(request)
    if (rtype !== 'xhr' && rtype !== 'fetch') return false
    for (const rule of captureRules) {
      if (rule.method && String(method || 'GET').toUpperCase() !== String(rule.method).toUpperCase()) continue
      if (!rule.all) {
        try { if (!urlMatches(rule.urlPattern as string, url)) continue } catch (_err) { continue }
      }
      return true
    }
    return false
  }

  /** apiCapture / apiAssert / paramDep 注册捕获规则（导出给 netAssert 组使用）。 */
  function ensureCaptureRule(rule: CaptureRule): void {
    const captureRules = rt.captureRules
    const dup = captureRules.some((r) => r.source === rule.source && r.urlPattern === rule.urlPattern && r.method === rule.method && !!r.all === !!rule.all)
    if (!dup) captureRules.push(rule)
  }

  function pendingCaptureTasks(): Promise<void> {
    return Promise.allSettled(Array.from(rt.pendingCaptures)).then(() => undefined)
  }

  /** 异步读体 + 落盘（meta 同步登记 seq 保证顺序；exchange.finished 在体读完 / 失败后置 true）。 */
  function captureTraffic(entry: RequestEntry, response: PWResponse | null, request: PWRequest, failureText?: string): Promise<void> {
    const trafficExchanges = rt.trafficExchanges
    const trafficBySeq = rt.trafficBySeq
    const trafficDir = rt.trafficDir
    const runIndex = rt.runIndex
    const seq = trafficExchanges.length + 1
    let requestHeaders: Record<string, string> = {}
    let responseHeaders: Record<string, string> = {}
    try { requestHeaders = typeof request?.headers === 'function' ? (request.headers() || {}) : {} } catch (_err) { /* ignore */ }
    try { responseHeaders = response && typeof response.headers === 'function' ? (response.headers() || {}) : {} } catch (_err) { /* ignore */ }
    const exchange: TrafficExchange = {
      seq,
      ts: entry.ts,
      finishedAt: entry.finishedAt == null ? null : entry.finishedAt,
      url: entry.url,
      method: String(entry.method || 'GET').toUpperCase(),
      resourceType: requestResourceType(request),
      frameUrl: entry.frameUrl || null,
      requestHeaders,
      requestBodyText: null,
      requestBodySize: 0,
      responseStatus: response ? response.status() : 0,
      responseHeaders,
      responseBodyText: null,
      responseBodySize: 0,
      durationMs: entry.finishedAt == null ? null : entry.finishedAt - entry.ts,
      large: false,
      huge: false,
      captureErrors: failureText ? [failureText] : [],
      finished: false,
      mockHit: !!entry.mockHit,
      mockPattern: entry.mockPattern || null,
    }
    entry.trafficSeq = seq
    trafficExchanges.push(exchange)
    trafficBySeq.set(seq, exchange)
    const task = (async () => {
      let reqBuf: Buffer | null = null
      let resBuf: Buffer | null = null
      try {
        if (request && typeof request.postDataBuffer === 'function') reqBuf = request.postDataBuffer() || null
      } catch (err) { exchange.captureErrors.push('request-body: ' + errorMessage(err)) }
      if (reqBuf) {
        exchange.requestBodySize = reqBuf.length
        if (isTextualContentType(headerOf(requestHeaders, 'content-type'))) exchange.requestBodyText = reqBuf.toString('utf8')
      }
      if (response && !failureText) {
        try {
          resBuf = await response.body()
        } catch (err) { exchange.captureErrors.push('response-body: ' + errorMessage(err)) }
        if (resBuf) {
          exchange.responseBodySize = resBuf.length
          const ct = headerOf(responseHeaders, 'content-type')
          if (isTextualContentType(ct)) exchange.responseBodyText = resBuf.toString('utf8')
          else exchange.responseBodyBinary = true
        }
      }
      const flags = bodySizeFlags(Math.max(exchange.requestBodySize, exchange.responseBodySize))
      exchange.large = flags.large
      exchange.huge = flags.huge
      if (exchange.huge) {
        process.stderr.write('[smoke-run] 超大流量体（huge ≥ ' + Math.round(C.HUGE_BODY_WARN_BYTES / 1048576) + 'MiB，完整落盘不截断）: ' +
          redactUrl(exchange.url) + ' ' + (exchange.responseBodySize || exchange.requestBodySize) + ' bytes\n')
      }
      if (trafficDir) {
        try {
          writeTrafficExchange(trafficDir, exchange, reqBuf, resBuf)
          exchange.trafficFile = 'traffic/run-' + (runIndex + 1) + '/' + String(seq).padStart(3, '0') + '-meta.json'
        } catch (err) { exchange.captureErrors.push('traffic-write: ' + errorMessage(err)) }
      }
      exchange.finished = true
    })()
    rt.pendingCaptures.add(task)
    task.finally(() => { rt.pendingCaptures.delete(task) })
    return task
  }

  const onRequest = (request: PWRequest): void => {
    // 记录请求所属 frame URL（V3 R1）：request op 的 frame 过滤按精确匹配该 URL
    let frameUrl: string | null = null
    try {
      const frame = typeof request.frame === 'function' ? request.frame() : null
      frameUrl = frame && typeof frame.url === 'function' ? frame.url() : null
    } catch (_err) { /* detach 中的 frame 取不到按 null */ }
    const entry: RequestEntry = {
      seq: requests.length + 1,
      url: request.url(),
      method: request.method(),
      status: null,
      ts: Date.now(),
      finishedAt: null,
      finished: false,
      frameUrl,
      mockHit: false,
      mockPattern: null,
      trafficSeq: null,
    }
    requests.push(entry)
    requestMap.set(request, entry)
  }
  const onResponse = (response: PWResponse): void => {
    const request = response.request()
    const entry = requestMap.get(request)
    if (!entry) return
    const status = response.status()
    entry.status = status
    entry.finished = true
    entry.finishedAt = Date.now()
    if (status >= 500) {
      emit({ type: 'request', url: redactUrl(entry.url), method: entry.method, status })
    }
    // P0-6：自动捕获 text/event-stream（SSE）响应流
    try {
      const respHeaders = typeof response.headers === 'function' ? (response.headers() || {}) : {}
      const ct = headerOf(respHeaders, 'content-type').toLowerCase()
      if (ct.includes('text/event-stream')) {
        const sseEntry = {
          kind: 'sse' as const,
          url: entry.url,
          openedAt: entry.ts || Date.now(),
          closedAt: null as number | null,
          closed: false,
          events: [] as string[],
        }
        streamEntries.push(sseEntry)
        Promise.resolve(response.body()).then((buf: Buffer) => {
          const raw = buf ? buf.toString('utf8') : ''
          const chunks = raw.split(/\r?\n\r?\n/).map((s) => s.trim()).filter(Boolean)
          for (const chunk of chunks) {
            const dataLines = chunk.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim())
            sseEntry.events.push(dataLines.length ? dataLines.join('\n') : chunk)
          }
          sseEntry.closed = true
          sseEntry.closedAt = Date.now()
        }).catch(() => {
          sseEntry.closed = true
          sseEntry.closedAt = Date.now()
        })
      }
    } catch (_err) { /* ignore */ }
    if (matchesCaptureRule(request, entry.url, entry.method)) captureTraffic(entry, response, request)
  }
  const onRequestFailed = (request: PWRequest): void => {
    const entry = requestMap.get(request)
    if (!entry) return
    entry.status = 0
    entry.finished = true
    entry.finishedAt = Date.now()
    emit({ type: 'request', url: redactUrl(entry.url), method: entry.method, status: 0 })
    if (matchesCaptureRule(request, entry.url, entry.method)) {
      let failureText = 'requestfailed'
      try {
        const failure = typeof request.failure === 'function' ? request.failure() : null
        if (failure && failure.errorText) failureText += ': ' + failure.errorText
      } catch (_err) { /* ignore */ }
      captureTraffic(entry, null, request, failureText)
    }
  }
  const onConsole = (message: ConsoleMessage): void => {
    if (message.type() !== 'error') return
    const item: ConsoleErrorEntry = { type: 'console', text: redactText(message.text()), ts: Date.now() }
    consoleErrors.push(item)
    emit({ type: 'console-error', channel: 'console', text: item.text })
  }
  const onPageError = (error: Error): void => {
    const e = error as { message?: string }
    const item: ConsoleErrorEntry = { type: 'pageerror', text: redactText(e && e.message ? e.message : String(error)), ts: Date.now() }
    consoleErrors.push(item)
    emit({ type: 'console-error', channel: 'pageerror', text: item.text })
  }
  const onWebSocket = (ws: PWWebSocket): void => {
    const wsEntry: StreamEntry = {
      kind: 'ws',
      url: typeof ws.url === 'function' ? String(ws.url()) : '',
      openedAt: Date.now(),
      closedAt: null as number | null,
      closed: false,
      events: [] as string[],
    }
    streamEntries.push(wsEntry)
    if (typeof ws.on === 'function') {
      ws.on('framereceived', (frame: { payload: string | Buffer }) => {
        const payload = frame && frame.payload !== undefined ? frame.payload : ''
        wsEntry.events.push(typeof payload === 'string' ? payload : Buffer.from(payload).toString('utf8'))
      })
      ws.on('close', () => {
        wsEntry.closed = true
        wsEntry.closedAt = Date.now()
      })
    }
  }
  const attachPageListeners = (targetPage: Page): void => {
    if (!targetPage || typeof targetPage.on !== 'function') return
    targetPage.on('request', onRequest)
    targetPage.on('response', onResponse)
    targetPage.on('requestfailed', onRequestFailed)
    targetPage.on('console', onConsole)
    targetPage.on('pageerror', onPageError)
    targetPage.on('websocket', onWebSocket)
  }
  const detachPageListeners = (targetPage: Page): void => {
    if (!targetPage) return
    // off 的 event/listener 联合类型收不进一个签名——收口处做窄断言（handler 已是具体监听函数）
    const detach = (event: string, handler: (...args: never[]) => void): void => {
      try {
        const p = targetPage as unknown as { off?: (e: string, h: (...args: never[]) => void) => void; removeListener?: (e: string, h: (...args: never[]) => void) => void }
        if (typeof p.off === 'function') p.off(event, handler)
        else if (typeof p.removeListener === 'function') p.removeListener(event, handler)
      } catch (_err) { /* 页面已关闭时忽略 */ }
    }
    detach('request', onRequest)
    detach('response', onResponse)
    detach('requestfailed', onRequestFailed)
    detach('console', onConsole)
    detach('pageerror', onPageError)
    detach('websocket', onWebSocket)
  }

  // 协作面挂 rt：expectPopup（capabilities）与 dispose（主装配）复用同一组监听
  rt.attachPageListeners = attachPageListeners
  rt.detachPageListeners = detachPageListeners
  rt.pendingCaptureTasks = pendingCaptureTasks
  rt.ensureCaptureRule = ensureCaptureRule
}

/** 网络断言检查 / 素材访问器共用的收口：等全部在途流量体读盘完成（导出给 netAssert 组）。 */
export function pendingCaptureTasksOf(rt: ExecutorRuntime): Promise<void> {
  return rt.pendingCaptureTasks()
}

/** 网络断言 op 组共用的捕获规则注册（导出给 netAssert 组）。 */
export function ensureCaptureRuleOf(rt: ExecutorRuntime, rule: { urlPattern?: string; method?: string; all?: boolean; source: string }): void {
  rt.ensureCaptureRule(rule)
}

/** 执行器素材方法（挂在 executor 上）：网络状态快照 / 摘要 / 请求序列 / 流量交换 / console 错误。 */
export function networkStateMethods(rt: ExecutorRuntime): Pick<SmokeExecutor, 'getNetworkState' | 'getRequestSequence' | 'getTrafficExchanges' | 'getNetworkSummary' | 'getConsoleErrors'> {
  return {
    async getNetworkState(): Promise<{ inFlight: number; lastCompletedAt: number | null; lastActivityAt: number | null }> {
      let inFlight = rt.pendingCaptures.size
      let lastCompletedAt: number | null = null
      let lastActivityAt: number | null = null
      for (const entry of rt.requests) {
        if (!entry.finished) inFlight += 1
        if (typeof entry.ts === 'number' && (lastActivityAt === null || entry.ts > lastActivityAt)) lastActivityAt = entry.ts
        if (entry.finishedAt != null) {
          const at = entry.finishedAt
          if (lastCompletedAt === null || at > lastCompletedAt) lastCompletedAt = at
          if (lastActivityAt === null || at > lastActivityAt) lastActivityAt = at
        }
      }
      return { inFlight, lastCompletedAt, lastActivityAt }
    },

    /** 报告 requestSequence 原始素材（requests + mock 历史；组装 / 打码在 netassert/reportSection.cts）。 */
    async getRequestSequence(): Promise<{ entries: Array<Record<string, unknown>>; mocks: MockRecord[] }> {
      await rt.pendingCaptureTasks().catch(() => {})
      return {
        entries: rt.requests.map((entry: RequestEntry) => ({
          seq: entry.seq,
          url: entry.url,
          method: entry.method,
          status: entry.status,
          ts: entry.ts,
          finishedAt: entry.finishedAt,
          ...(entry.mockHit ? { mockHit: true, mockPattern: entry.mockPattern } : {}),
          // V4 F2：挂起请求（hold）带 held / heldId；released 三态——true 已释放 / false 收尾放行未释放
          ...(entry.held ? { held: true, heldId: entry.heldId, released: entry.released === true, ...(entry.released !== undefined ? { releasedBy: entry.releasedBy } : {}) } : {}),
        })),
        mocks: rt.mockHistory.map((record: MockRecord) => ({ ...record })),
      }
    },

    /** 流量捕获素材（live / 诊断 / 后续契约文档用）。 */
    getTrafficExchanges(): TrafficExchange[] {
      return rt.trafficExchanges.slice()
    },

    getNetworkSummary(): { total: number; requests: RequestSummary[] } {
      return summarizeNetwork(rt.requests)
    },

    getConsoleErrors(): ConsoleErrorEntry[] {
      return rt.consoleErrors.slice()
    },
  }
}
