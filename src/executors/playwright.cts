/**
 * 执行内核实现 #1：Playwright（playwright-core，钉精确版本）。2026-12-21 BC8 迁 TS（行为零变化）。
 * 职责边界：
 * - 注册 text= / text*= 的自定义选择器引擎（selectors.register）：匹配纯函数来自 lib/textSelector.cjs，
 *   只在页面里做「收集候选 → 纯函数选最小可见元素」，不绕过 Playwright 的 strict / auto-wait / actionability。
 * - 把每个 op 映射成 locator / page API，抛 SmokeError（错误分类经 errors.classifyPlaywrightError）。
 * - 挂网络捕获（request/response/requestfailed）与 console error / pageerror 监听；
 *   上报的 URL 一律经 lib/network.redactUrl 打码 query 值。
 * - 诊断探查 diagnostics()：URL / readyState / 请求尾部 / in-flight / 可见元素摘要 / frames[]（V3 R12）。
 * - frame 作用域（V3 R1）：定位类 op / evaluate / request / screenshot 支持可选 frame
 *   （`main` / frame name / frame URL 匹配 / iframe 元素选择器；匹配纯函数在 lib/frames.cjs）；
 *   不写 frame 走主 frame，行为与旧版完全一致。
 * 浏览器 / Electron 进程的启动归适配器（defineAdapter.launch），这里只接收已连的 page。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, _electron, selectors } from 'playwright-core'
import { SmokeError, classifyPlaywrightError } from '../errors.cjs'
import { normalizeText, matchesText, pickMinimalMatches } from '../lib/textSelector.cjs'
import { parseTargetSelector, TEXT_ENGINE, TEXT_CONTAINS_ENGINE } from '../lib/targetSelector.cjs'
import { buildEvaluateExpression } from '../lib/vars.cjs'
import { redactUrl, redactText, summarizeNetwork, countMatchedRequests, recentRequests, parseUrlPattern, compileUrlPattern } from '../lib/network.cjs'
import { matchFrameDescriptor, describeFrameList, filterRequestsByFrameUrl } from '../lib/frames.cjs'
import { resolveGotoUrl } from '../lib/navigation.cjs'
import { describeValue } from '../report.cjs'
import C from '../constants.cjs'
// 网络断言板块（V3 R2/R3/R4/R13 + 接口契约断言线）：独立模块，不混入定位 / 交互数据面
import { planMockResponse, describeMockRule } from '../netassert/mockPlan.cjs'
import { headersSubsetMatch, querySubsetMatch } from '../lib/network.cjs'
import { evaluateOrder, evaluateForbid, evaluateRequestCount, evaluateParamDep, describeSequence } from '../netassert/order.cjs'
import { evaluateResponseOrder } from '../netassert/responseOrder.cjs'
import { evaluateApiAssert, maskHeaders, bodySizeFlags, isTextualContentType, trafficDirFor, writeTrafficExchange, urlMatches } from '../netassert/traffic.cjs'
import { flowUsesTrafficCapture, collectImplicitCaptureRules } from '../netassert/flowScan.cjs'
// 页面加载性能板块（perf 方案 F1/F2 + V2 F-A/F-B）：init 注入源 / 页面内采集 / budget 判定 /
// 节流仿真规格化，纯函数在 perf/metrics.cjs
import { perfSpecOf, throttleSpecOf, buildPerfInitScript, collectPerfInPage, collectInteractionRawInPage, interactionMetricsOf, budgetViolationsOf } from '../perf/metrics.cjs'

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 节流仿真（V2 F-A）：CDP Network.emulateNetworkConditions + Emulation.setCPUThrottlingRate，
 * 首个 goto 前调用一次生效、跨导航持续（CDP 会话跟随 page）。作用于真实网络层——mock 的
 * route.fulfill 不经网络不受影响（弱网 + mock 可组合）。仅 Chromium 线可用（本执行器两条线都是）。
 */
async function applyThrottleConditions(page: any, spec: any): Promise<void> {
  const session = await page.context().newCDPSession(page)
  await session.send('Network.emulateNetworkConditions', {
    offline: spec.offline === true,
    latency: spec.offline === true ? 0 : Math.max(0, spec.latency || 0),
    downloadThroughput: spec.offline === true ? -1 : (typeof spec.download === 'number' ? spec.download : -1),
    uploadThroughput: spec.offline === true ? -1 : (typeof spec.upload === 'number' ? spec.upload : -1),
  })
  if (typeof spec.cpu === 'number' && spec.cpu > 1) {
    await session.send('Emulation.setCPUThrottlingRate', { rate: spec.cpu })
  }
}

/** 截图前稳定化上限：等字体 / 有限动画过渡结束（超出不再等）；无限动画忽略。 */
const SCREENSHOT_SETTLE_TIMEOUT_MS = 1500

/**
 * 截图前把页面状态归一化，避免截到「没准备好 / 被意外滚动」的画面：
 * - 等字体 ready、有限时长的 CSS 动画 / 过渡跑完（无限动画如 spinner 忽略）；
 * - 等两帧渲染；
 * - 复位 overflow:hidden/clip 容器上被程序性滚动带偏的 scrollLeft/scrollTop
 *   （Playwright click 的 scrollIntoViewIfNeeded 会把 overflow:hidden 但 scrollWidth 超宽的容器也滚走，
 *   之后截图/终态图就左侧被裁、右侧露底，真机已踩到）。
 */
async function settleForScreenshot(page: any): Promise<void> {
  try {
    await page.evaluate(async (timeoutMs: number) => {
      try {
        const fonts = (document as any).fonts
        if (fonts && fonts.ready) await Promise.race([fonts.ready, new Promise((r) => setTimeout(r, 500))])
      } catch (_e) { /* 字体等待失败不拦截图 */ }
      const deadline = performance.now() + timeoutMs
      const isInfinite = (animation: any): boolean => {
        try {
          const timing = animation.effect && animation.effect.getTiming ? animation.effect.getTiming() : null
          return !!(timing && (timing.iterations === Infinity || timing.duration === Infinity))
        } catch (_e) { return false }
      }
      while (performance.now() < deadline) {
        const running = typeof (document as any).getAnimations === 'function'
          ? (document as any).getAnimations().filter((animation: any) => animation && animation.playState === 'running' && !isInfinite(animation))
          : []
        if (!running.length) break
        await new Promise((r) => setTimeout(r, 30))
      }
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      const resetScroll = (el: any): void => {
        if (!el || (!el.scrollLeft && !el.scrollTop)) return
        let cs: any
        try { cs = getComputedStyle(el) } catch (_e) { return }
        if ((cs.overflowX === 'hidden' || cs.overflowX === 'clip') && el.scrollLeft) el.scrollLeft = 0
        if ((cs.overflowY === 'hidden' || cs.overflowY === 'clip') && el.scrollTop) el.scrollTop = 0
      }
      resetScroll(document.documentElement)
      resetScroll(document.body)
      for (const el of Array.from(document.querySelectorAll('*'))) resetScroll(el)
    }, SCREENSHOT_SETTLE_TIMEOUT_MS)
  } catch (_err) { /* 稳定化失败不拦截图 */ }
}

/**
 * 诊断包的可见元素摘要采集（page / frame evaluate 直传；主 frame 与子 frame 共用同一份语义）。
 * 必须是可序列化的普通函数，不引用模块作用域。
 */
function collectDomSummary(limit: number): any {
  const isVisible = (el: any) => {
    const rect = el.getBoundingClientRect()
    if (!(rect.width > 0 && rect.height > 0)) return false
    const style = getComputedStyle(el)
    return !!style && style.visibility !== 'hidden' && style.visibility !== 'collapse'
  }
  const norm = (v: any) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim()
  const root = document.body || document.documentElement
  const elements = root ? Array.from(root.querySelectorAll('*')) : []
  let visibleCount = 0
  const summary: string[] = []
  for (const el of elements) {
    if (!isVisible(el)) continue
    visibleCount += 1
    if (summary.length >= limit) continue
    const tag = el.tagName ? el.tagName.toLowerCase() : 'node'
    const interactive = ['button', 'a', 'input', 'select', 'textarea', 'label', 'summary'].includes(tag)
      || !!el.getAttribute('role') || el.hasAttribute('data-testid')
    const hasDirectText = Array.from(el.childNodes).some((node: any) => node.nodeType === 3 && String(node.nodeValue || '').trim())
    if (!interactive && !hasDirectText) continue
    let desc = tag
    if (el.id) desc += '#' + el.id
    const cls = typeof el.className === 'string' ? el.className.trim() : ''
    if (cls) desc += '.' + cls.split(/\s+/).slice(0, 2).join('.')
    let text = norm((el as any).innerText || '')
    if (!text && tag === 'input') text = norm(el.getAttribute('placeholder') || (el as any).value || '')
    if (text) desc += ' "' + text.slice(0, 40) + '"'
    summary.push(desc)
  }
  return { readyState: document.readyState, visibleSummary: summary, visibleCount }
}

/**
 * 生成注入页面的自定义选择器引擎脚本。
 * 纯函数用 toString() 内联，保证「匹配语义单源」在 Node 测试与页面执行是同一段代码。
 */
function buildTextSelectorEngineSource(contains: boolean): string {
  return [
    '(() => {',
    '  const normalizeText = ' + normalizeText.toString(),
    '  const matchesText = ' + matchesText.toString(),
    '  const pickMinimalMatches = ' + pickMinimalMatches.toString(),
    '  const contains = ' + (contains ? 'true' : 'false'),
    '  const isVisible = function (el) {',
    '    const rect = el.getBoundingClientRect()',
    '    if (!(rect.width > 0 && rect.height > 0)) return false',
    '    const style = getComputedStyle(el)',
    '    if (!style) return true',
    '    return style.visibility !== "hidden" && style.visibility !== "collapse"',
    '  }',
    '  const collect = function (root, selector) {',
    '    let query = ""',
    '    try { query = decodeURIComponent(String(selector == null ? "" : selector)) } catch (_err) { query = String(selector == null ? "" : selector) }',
    '    const all = root && root.querySelectorAll ? Array.from(root.querySelectorAll("*")) : []',
    '    const candidates = []',
    '    for (const el of all) {',
    '      if (!isVisible(el)) continue',
    '      const raw = el.innerText',
    '      if (!raw || !raw.trim()) continue',
    '      candidates.push({ el: el, text: raw, visible: true, descendantCount: el.querySelectorAll("*").length })',
    '    }',
    '    return pickMinimalMatches(candidates, query, contains).map((c) => c.el)',
    '  }',
    '  return {',
    '    query(root, selector) { return collect(root, selector)[0] || null },',
    '    queryAll(root, selector) { return collect(root, selector) },',
    '  }',
    '})()',
  ].join('\n')
}

let registrationPromise: Promise<void> | null = null

/** 注册自定义引擎（必须在页面创建前完成；runFlow 在 adapter.launch 前 await 它）。 */
function ensureSelectorEngines(): Promise<void> {
  if (!registrationPromise) {
    registrationPromise = (async () => {
      await selectors.register(TEXT_ENGINE, { content: buildTextSelectorEngineSource(false) })
      await selectors.register(TEXT_CONTAINS_ENGINE, { content: buildTextSelectorEngineSource(true) })
    })().catch((err: any) => {
      registrationPromise = null
      throw err
    })
  }
  return registrationPromise
}

function buildKeyCombo(key: string, modifiers?: string[]): string {
  const mods = (modifiers || []).map((modifier: string) => (modifier === 'Ctrl' ? 'Control' : modifier))
  return mods.concat([key]).join('+')
}

function timeoutOf(value: unknown, ctx: any, fallback: number = C.DEFAULT_WAIT_TIMEOUT_MS): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  if (ctx && typeof ctx.waitTimeout === 'number' && Number.isFinite(ctx.waitTimeout) && ctx.waitTimeout > 0) return ctx.waitTimeout
  return fallback
}

function describeTarget(target: unknown, index: unknown): string {
  return index === undefined ? String(target) : String(target) + ' (index ' + index + ')'
}

interface PlaywrightExecutorArgs {
  page?: any
  baseUrl?: string
  onEvent?: (payload: any) => void
  flow?: any
  flowOutDir?: string
  runIndex?: number
}

function errorMessage(err: any): string {
  return err && err.message ? err.message : String(err)
}

function headerOf(headers: Record<string, unknown>, name: string): string {
  const wanted = name.toLowerCase()
  for (const key of Object.keys(headers || {})) {
    if (key.toLowerCase() === wanted) return String(headers[key])
  }
  return ''
}

/** mock / mockRelease 共用的 bodyFile 读取：路径相对 base（cwd），按扩展名定 content-type。 */
function readBodyFile(file: string, base: string, label = 'mock'): { body: any; contentType: string } {
  const abs = path.isAbsolute(file) ? file : path.resolve(base, file)
  let body: any
  try {
    body = fs.readFileSync(abs)
  } catch (err: any) {
    throw new SmokeError('page-error', label + ' bodyFile 读取失败: ' + file + ' (' + (err && err.message ? err.message : err) + ')')
  }
  const ext = path.extname(abs).toLowerCase()
  let contentType = 'application/octet-stream'
  if (ext === '.json') contentType = 'application/json; charset=utf-8'
  else if (ext === '.html' || ext === '.htm') contentType = 'text/html; charset=utf-8'
  else if (ext === '.txt' || ext === '.md') contentType = 'text/plain; charset=utf-8'
  return { body, contentType }
}

/**
 * 创建 Playwright 执行器。
 */
function createPlaywrightExecutor({ page: initialPage, baseUrl, onEvent, flow, flowOutDir, runIndex = 0 }: PlaywrightExecutorArgs = {}): any {
  if (!initialPage || typeof initialPage.locator !== 'function') throw new Error('createPlaywrightExecutor: 缺少 Playwright page')
  const mainPage = initialPage
  let page = initialPage
  /** 多页签表（P0-2）：索引 0 恒为主页签；expectPopup 追加，closePage 移除，dispose 统一清理。 */
  const managedPages: Array<{ page: any; name: string | null }> = [{ page: mainPage, name: 'main' }]
  /** 流式捕获表（P0-6）：SSE / WebSocket 连接与帧记录。 */
  const streamEntries: Array<{ kind: 'sse' | 'ws'; url: string; openedAt: number; closedAt: number | null; closed: boolean; events: string[] }> = []
  const streamCaptureRules: Array<{ urlPattern?: string; kind: 'sse' | 'ws' | 'all' }> = []
  let clipboardPermGranted = false
  const emit = (payload: any): void => {
    if (typeof onEvent === 'function') onEvent(payload)
  }

  /** 捕获的请求条目：{ seq, url, method, status, ts, finishedAt, finished, frameUrl, mockHit, mockPattern, trafficSeq }；status null = 尚无响应。 */
  const requests: any[] = []
  const requestMap = new WeakMap<object, any>()
  const consoleErrors: any[] = []
  /** mock 路由表：urlPattern 原串 → [{ matcher, handler, action }]（可叠加、可按 pattern 清除）。 */
  const mockRoutes = new Map<string, any[]>()
  /** mock 规则摘要历史（报告 R13：规则清单 + 命中次数；clear 后仍保留命中统计）。 */
  const mockHistory: any[] = []
  /** mock hold 挂起队列（V4 F2）：规则 id → [{ route, entry }]；mockRelease 取队首，收尾统一放行。 */
  const heldByRule = new Map<string, Array<{ route: any; entry: any }>>()

  // ── 页面加载性能（perf 方案 F1）──────────────────────────────────────────
  // flow 带 perf 才启用（不带零开销：不注入 initScript、不采集）；首个导航前 addInitScript
  // 注册 buffered PerformanceObserver——本适配器接到的 page 可能已有 launch 期导航，init 脚本
  // 只对其后的导航生效，正好覆盖 executor 里的每次 goto。
  const perfSpec = perfSpecOf(flow)
  const perfNavigations: any[] = []
  let perfClockDistorted = false
  // 工厂保持同步（runFlow 的 executorFactory 不 await），注入 promise 记下、首个 goto 前等它落定
  const perfInitReady: Promise<void> | null = perfSpec
    ? Promise.resolve(page.addInitScript(buildPerfInitScript())).catch(() => { /* 注入失败按无 perf 数据处理 */ })
    : null

  // ── 节流仿真（perf V2 方案 F-A）──────────────────────────────────────────
  // flow 带 throttle 才启用；首个 goto 前应用（与 perf init 注入同款「工厂同步 + goto 前等落定」），
  // 应用失败记下、在首个 goto 步报错（弱网声明跑成无节流会出假结论，不能静默吞掉）
  const throttleSpec = throttleSpecOf(flow)
  let throttleError: any = null
  const throttleReady: Promise<void> | null = throttleSpec
    ? applyThrottleConditions(page, throttleSpec).catch((err) => { throttleError = err })
    : null

  // ── SPA 软导航度量（SPA软导航度量方案 F2）──────────────────────────────────
  // transition op 显式圈定一次软导航 / 交互过渡：页面内 performance.now() 打点（Q3 拍板口径），
  // 每次 transition 记一条 { stepIndex, trigger, settle, settleMs, budget?, violation? }。
  const transitionEntries: any[] = []
  let transitionClockDistorted = false

  // ── 网络断言板块 · 流量捕获（V3 R2/R4 + 接口契约断言线）────────────────────
  const captureRules: Array<{ urlPattern?: string; method?: string; all?: boolean; source: string }> = Array.isArray(flow) ? [] : collectImplicitCaptureRules(flow)
  const trafficExchanges: any[] = []
  const trafficBySeq = new Map<number, any>()
  const pendingCaptures = new Set<Promise<void>>()
  const trafficDir: string | null = flowOutDir ? trafficDirFor(flowOutDir, runIndex) : null

  function requestResourceType(request: any): string {
    try { return typeof request?.resourceType === 'function' ? String(request.resourceType()) : '' } catch (_err) { return '' }
  }

  function matchesCaptureRule(request: any, url: string, method: string): boolean {
    const rt = requestResourceType(request)
    if (rt !== 'xhr' && rt !== 'fetch') return false
    for (const rule of captureRules) {
      if (rule.method && String(method || 'GET').toUpperCase() !== String(rule.method).toUpperCase()) continue
      if (!rule.all) {
        try { if (!urlMatches(rule.urlPattern as string, url)) continue } catch (_err) { continue }
      }
      return true
    }
    return false
  }

  function ensureCaptureRule(rule: { urlPattern?: string; method?: string; all?: boolean; source: string }): void {
    const dup = captureRules.some((r) => r.source === rule.source && r.urlPattern === rule.urlPattern && r.method === rule.method && !!r.all === !!rule.all)
    if (!dup) captureRules.push(rule)
  }

  function pendingCaptureTasks(): Promise<void> {
    return Promise.allSettled(Array.from(pendingCaptures)).then(() => undefined)
  }

  /** 异步读体 + 落盘（meta 同步登记 seq 保证顺序；exchange.finished 在体读完 / 失败后置 true）。 */
  function captureTraffic(entry: any, response: any, request: any, failureText?: string): Promise<void> {
    const seq = trafficExchanges.length + 1
    let requestHeaders: Record<string, string> = {}
    let responseHeaders: Record<string, string> = {}
    try { requestHeaders = typeof request?.headers === 'function' ? (request.headers() || {}) : {} } catch (_err) { /* ignore */ }
    try { responseHeaders = response && typeof response.headers === 'function' ? (response.headers() || {}) : {} } catch (_err) { /* ignore */ }
    const exchange: any = {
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
    pendingCaptures.add(task)
    task.finally(() => { pendingCaptures.delete(task) })
    return task
  }

  const onRequest = (request: any): void => {
    // 记录请求所属 frame URL（V3 R1）：request op 的 frame 过滤按精确匹配该 URL
    let frameUrl: string | null = null
    try {
      const frame = typeof request.frame === 'function' ? request.frame() : null
      frameUrl = frame && typeof frame.url === 'function' ? frame.url() : null
    } catch (_err) { /* detach 中的 frame 取不到按 null */ }
    const entry = {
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
  const onResponse = (response: any): void => {
    const request = response.request()
    const entry = requestMap.get(request)
    if (!entry) return
    entry.status = response.status()
    entry.finished = true
    entry.finishedAt = Date.now()
    if (entry.status >= 500) {
      emit({ type: 'request', url: redactUrl(entry.url), method: entry.method, status: entry.status })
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
  const onRequestFailed = (request: any): void => {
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
  const onConsole = (message: any): void => {
    if (message.type() !== 'error') return
    const item = { type: 'console', text: redactText(message.text()), ts: Date.now() }
    consoleErrors.push(item)
    emit({ type: 'console-error', channel: 'console', text: item.text })
  }
  const onPageError = (error: any): void => {
    const item = { type: 'pageerror', text: redactText(error && error.message ? error.message : String(error)), ts: Date.now() }
    consoleErrors.push(item)
    emit({ type: 'console-error', channel: 'pageerror', text: item.text })
  }
  const onWebSocket = (ws: any): void => {
    const wsEntry = {
      kind: 'ws' as const,
      url: typeof ws.url === 'function' ? String(ws.url()) : '',
      openedAt: Date.now(),
      closedAt: null as number | null,
      closed: false,
      events: [] as string[],
    }
    streamEntries.push(wsEntry)
    if (typeof ws.on === 'function') {
      ws.on('framereceived', (frame: any) => {
        const payload = frame && frame.payload !== undefined ? frame.payload : ''
        wsEntry.events.push(typeof payload === 'string' ? payload : Buffer.from(payload).toString('utf8'))
      })
      ws.on('close', () => {
        wsEntry.closed = true
        wsEntry.closedAt = Date.now()
      })
    }
  }
  const attachPageListeners = (targetPage: any): void => {
    if (!targetPage || typeof targetPage.on !== 'function') return
    targetPage.on('request', onRequest)
    targetPage.on('response', onResponse)
    targetPage.on('requestfailed', onRequestFailed)
    targetPage.on('console', onConsole)
    targetPage.on('pageerror', onPageError)
    targetPage.on('websocket', onWebSocket)
  }
  const detachPageListeners = (targetPage: any): void => {
    if (!targetPage) return
    const detach = (event: string, handler: any): void => {
      try {
        if (typeof targetPage.off === 'function') targetPage.off(event, handler)
        else if (typeof targetPage.removeListener === 'function') targetPage.removeListener(event, handler)
      } catch (_err) { /* 页面已关闭时忽略 */ }
    }
    detach('request', onRequest)
    detach('response', onResponse)
    detach('requestfailed', onRequestFailed)
    detach('console', onConsole)
    detach('pageerror', onPageError)
    detach('websocket', onWebSocket)
  }
  attachPageListeners(mainPage)

  const wrap = (err: any, info?: any): any => classifyPlaywrightError(err, info || {})

  /** frame 作用域值：op 级 frame 优先，其次 flow 级默认（ctx.frameDefault）；'main' / 缺省 = 主 frame。 */
  const frameSpecOf = (op: any, ctx: any): unknown => {
    if (op && op.frame !== undefined) return op.frame
    return ctx && ctx.frameDefault !== undefined ? ctx.frameDefault : undefined
  }

  /** frame 解析超时：与该 op 的等待超时同档（waitTimeout / timeout / 默认档）。 */
  const frameTimeoutOf = (op: any, ctx: any): number => {
    const raw = op && op.waitTimeout !== undefined ? op.waitTimeout : (op && op.timeout)
    return timeoutOf(raw, ctx)
  }

  /** 当前 frames 的描述符列表（匹配与错误消息共用）。 */
  const frameDescriptors = (): any[] => page.frames().map((frame: any) => {
    let url = ''
    let name = ''
    try { url = frame.url() } catch (_err) { /* ignore */ }
    try { name = typeof frame.name === 'function' ? frame.name() : '' } catch (_err) { /* ignore */ }
    return { frame, name, url }
  })

  /**
   * 解析 frame 作用域（V3 R1）为 Playwright Frame 对象：
   * 'main' / 缺省 → null（主 frame，走 page API，行为与旧版一致）；
   * 其余按 lib/frames.matchFrameDescriptor（name 精确 → URL 子串/正则）轮询匹配，
   * 未命中再按 iframe 元素选择器兜底（主 frame 里 $$ 找 <iframe>/<frame> → contentFrame）。
   * 全部未命中超时抛 target-not-found（消息附当前 frame 列表）。
   */
  const resolveFrameHandle = async (spec: unknown, timeoutMs: number): Promise<any> => {
    if (spec === undefined || spec === null || spec === 'main') return null
    const wanted = String(spec)
    const deadline = Date.now() + (timeoutMs > 0 ? timeoutMs : C.DEFAULT_WAIT_TIMEOUT_MS)
    for (;;) {
      const descriptors = frameDescriptors()
      const matched = matchFrameDescriptor(wanted, descriptors)
      if (matched) return matched.frame
      let selector: string | null = null
      try { selector = parseTargetSelector(wanted).selector } catch (_err) { selector = null }
      if (selector) {
        let handles: any[] = []
        try { handles = await page.$$(selector) } catch (_err) { handles = [] }
        for (const handle of handles) {
          try {
            const frame = typeof handle.contentFrame === 'function' ? await handle.contentFrame() : null
            if (frame) return frame
          } catch (_err) { /* iframe 未挂载完，下一轮重试 */ }
        }
      }
      if (Date.now() >= deadline) {
        throw new SmokeError(
          'target-not-found',
          'frame 作用域解析失败（timeout=' + timeoutMs + 'ms）: ' + wanted + '；当前 frames: ' + describeFrameList(descriptors.map((d: any) => ({ name: d.name, url: d.url ? redactUrl(d.url) : '' }))),
          { target: wanted },
        )
      }
      await delay(100)
    }
  }

  /** 定位器：有 frame 作用域时在该 Frame 内定位（text= 自定义引擎对 frame 内定位同样生效）。 */
  const locatorOf = async (target: unknown, index: unknown, frame: any): Promise<any> => {
    const parsed = parseTargetSelector(target)
    const base = frame ? frame.locator(parsed.selector) : page.locator(parsed.selector)
    return index === undefined ? base : base.nth(index)
  }

  /**
   * settle.quietMs 静默检测（方案 F2，Q2 拍板口径）：网络（无 in-flight / 无新活动）+
   * DOM（progressProbe 的 mutation 计数不变）双静默持续满 quietMs 窗口即落定；轮询间隔
   * TRANSITION_QUIET_POLL_MS。mock fulfill 响应计入网络活动（沿用 stalled 检测同款口径）。
   * quiet 窗口本身计入 settleMs（落定 = 安静满 quietMs 的那一刻，契约注记）。
   */
  const waitForQuiet = async (quietMs: number, deadlineMs: number): Promise<void> => {
    let lastChangeAt = Date.now()
    let lastMutations: number | null = null
    let lastNetActivity: number | null = null
    for (;;) {
      let probe: any = null
      let net: any = null
      try { probe = await executor.progressProbe() } catch (_err) { probe = null }
      try { net = await executor.getNetworkState() } catch (_err) { net = null }
      const now = Date.now()
      if (probe) {
        if (lastMutations !== null && probe.mutations !== lastMutations) lastChangeAt = now
        lastMutations = probe.mutations
      }
      if (net) {
        if (net.inFlight > 0) lastChangeAt = now
        if (net.lastActivityAt != null && (lastNetActivity === null || net.lastActivityAt > lastNetActivity)) {
          lastChangeAt = now
          lastNetActivity = net.lastActivityAt
        }
      }
      if (now - lastChangeAt >= quietMs) return
      if (Date.now() >= deadlineMs) {
        throw new SmokeError('transition-settle-timeout', 'transition settle.quietMs 等待超时：网络 / DOM 双静默持续 ' + quietMs + 'ms 未满足（waitTimeout 到期）')
      }
      await delay(C.TRANSITION_QUIET_POLL_MS)
    }
  }

  /** input / type 共用实现：mode='fill' 整段 fill；mode='type' 逐字 pressSequentially（每字触发 keydown/input）。 */
  const doInputOp = async (op: any, ctx: any, mode: 'fill' | 'type', perCharDelay: number): Promise<void> => {
    const timeout = timeoutOf(op.waitTimeout, ctx)
    const frame = await resolveFrameHandle(frameSpecOf(op, ctx), frameTimeoutOf(op, ctx))
    try {
      const locator = await locatorOf(op.target, op.index, frame)
      // contenteditable 富文本没有 .value，locator.inputValue 直接报「Node is not an <input>」（富文本逐字输入修复单，
      // 2026-12-26）：两条辅助路径都以 inputValue 作快路径，元素无 .value 时退化键盘操作；input/textarea 仍走
      // 原路径，行为零变化。键盘手法已真机验证（msedge headless）：全选+Backspace 清空、全选+ArrowRight 折叠
      // 选区到末尾不改内容——contenteditable focus() 后光标落在开头（Chromium 实测），不能只靠 focus 置尾。
      const inputValueOrNone = async (): Promise<string | null> => {
        try {
          return await locator.inputValue({ timeout })
        } catch (_err) {
          return null // 无 .value 的元素（contenteditable 等）
        }
      }
      if (mode === 'type') {
        if (op.clear === false) {
          await locator.focus({ timeout })
          // 光标置末尾：input/textarea 用 setSelectionRange（与旧版一致，零额外按键）；contenteditable
          // 没有 setSelectionRange，退化键盘全选 + ArrowRight（折叠到末尾，不改内容）
          let ranged = false
          try {
            ranged = await locator.evaluate((el: any) => {
              try {
                if (el && typeof el.setSelectionRange === 'function' && typeof el.value === 'string') {
                  el.setSelectionRange(el.value.length, el.value.length)
                  return true
                }
              } catch (_err) { /* 非文本输入控件忽略 */ }
              return false
            })
          } catch (_err) { /* evaluate 失败按下面键盘兜底 */ }
          if (!ranged) {
            await page.keyboard.press('ControlOrMeta+a')
            await page.keyboard.press('ArrowRight')
          }
        } else {
          // 默认清空：input/textarea 走读现值 + fill('') 快路径；无 .value 时键盘全选 + 删除
          const current = await inputValueOrNone()
          if (current === null) {
            await locator.focus({ timeout })
            await page.keyboard.press('ControlOrMeta+a')
            await page.keyboard.press('Backspace')
          } else if (current) {
            await locator.fill('', { timeout })
          }
        }
        const text = String(op.value)
        if (text.length > 0) await locator.pressSequentially(text, { delay: perCharDelay })
      } else {
        let value = typeof op.value === 'string' ? op.value : String(op.value)
        if (op.clear === false) {
          // 追加：input/textarea 保持读现值拼接 + fill（行为零变化）；contenteditable 无 .value，
          // 改 focus 后键盘置尾逐字敲——追加语义靠键盘而非拼接，不读现值
          const current = await inputValueOrNone()
          if (current !== null) {
            value = current + value
            await locator.fill(value, { timeout })
          } else {
            await locator.focus({ timeout })
            await page.keyboard.press('ControlOrMeta+a')
            await page.keyboard.press('ArrowRight')
            await locator.pressSequentially(value, { delay: 0 })
          }
        } else {
          await locator.fill(value, { timeout })
        }
      }
      if (op.pressEnter) await locator.press('Enter', { timeout })
    } catch (err) {
      throw wrap(err, { target: op.target })
    }
  }

  const executor: any = {
    async goto(op: any, ctx: any): Promise<string> {
      const url = resolveGotoUrl(op, {
        flowBaseUrl: ctx && ctx.flowBaseUrl,
        launchBaseUrl: baseUrl,
        adapterBaseUrl: ctx && ctx.adapterBaseUrl,
      })
      if (!url) {
        throw new SmokeError('invalid-url', 'goto 无法解析 URL：' + (op.url !== undefined ? op.url : op.path) + '（缺少 baseUrl？）')
      }
      try {
        if (throttleReady) {
          await throttleReady
          if (throttleError) {
            throw new SmokeError('throttle-failed', '节流仿真应用失败：' + errorMessage(throttleError), { target: url })
          }
        }
        if (perfInitReady) await perfInitReady
        await page.goto(url, { waitUntil: 'load', timeout: timeoutOf(op.waitTimeout, ctx) })
      } catch (err) {
        throw wrap(err, { target: url, timeoutKind: 'page-error' })
      }
      // perf 采集（perf 方案 F1/F2）：goto（load）完成后 page.evaluate 采一次；超预算按功能失败
      // 判到本 goto 步（reason 'perf-budget' + violations 明细，exit 1 不新增退出码）。采集失败不拦导航。
      if (perfSpec) {
        const stepIndex = ctx && typeof ctx.stepIndex === 'number' ? ctx.stepIndex : null
        let metrics: any = null
        try { metrics = await page.evaluate(collectPerfInPage, perfSpec.slowestTopN) } catch (_err) { /* 采集失败不拦导航 */ }
        if (metrics) {
          // paint 补采（perf 方案 F1 勘误，2026-12-25 真机抓出）：脚本渲染的 SPA 首屏常在 load
          // 之后才绘制（Electron 内嵌 SPA 真机实测 FCP=load+512ms），load 返回即刻采集 fcp/lcp 为 null。
          // nav timing 取自 navigation entry 不受等待影响；补采取最新一份（资源汇总略更完整）。
          const paintDeadline = Date.now() + C.PERF_PAINT_WAIT_MS
          while ((metrics.fcpMs === null || metrics.lcpMs === null) && Date.now() < paintDeadline) {
            await delay(100)
            try {
              const latest = await page.evaluate(collectPerfInPage, perfSpec.slowestTopN)
              if (latest) metrics = latest
            } catch (_err) { break }
          }
          if (metrics.clockDistorted === true) perfClockDistorted = true
          const violations = budgetViolationsOf(metrics, perfSpec.budget)
          const nav: any = {
            stepIndex,
            url: redactUrl(url),
            ttfbMs: metrics.ttfbMs,
            fcpMs: metrics.fcpMs,
            dclMs: metrics.dclMs,
            loadMs: metrics.loadMs,
            lcpMs: metrics.lcpMs,
            resourceCount: metrics.resourceCount,
            transferKB: metrics.transferKB,
          }
          if (metrics.transferKBApprox) nav.transferKBApprox = true
          if (Array.isArray(metrics.slowest)) nav.slowest = metrics.slowest
          if (violations.length) nav.violations = violations
          perfNavigations.push(nav)
          if (violations.length) {
            throw new SmokeError(
              'perf-budget',
              '加载性能超预算 @ ' + redactUrl(url) + ': ' + violations.map((v) => v.metric + '=' + v.actual + ' > budget ' + v.budget).join('、'),
              { target: url, expected: { ...perfSpec.budget }, actual: { violations } },
            )
          }
        }
      }
      return 'goto ' + redactUrl(url)
    },

    async click(op: any, ctx: any): Promise<string> {
      const frame = await resolveFrameHandle(frameSpecOf(op, ctx), frameTimeoutOf(op, ctx))
      const options: any = { timeout: timeoutOf(op.waitTimeout, ctx) }
      if (op.button) options.button = op.button
      if (op.double) options.clickCount = 2
      if (op.offset) options.position = { x: op.offset.x, y: op.offset.y }
      try {
        await (await locatorOf(op.target, op.index, frame)).click(options)
      } catch (err) {
        throw wrap(err, { target: op.target })
      }
      return 'click ' + describeTarget(op.target, op.index)
    },

    /**
     * transition（SPA软导航度量方案 F2）：显式圈定一次软导航 / 交互过渡——
     * t0（点击派发前页面内打点）→ click target → settle 条件满足 → t1 止表，settleMs = t1 - t0。
     * settle.selector 走 locator.waitFor(visible)；settle.quietMs 走 waitForQuiet 轮询；都写 = 都满足。
     * settle 永不满足 → transition-settle-timeout；budget 超标该步 fail（reason 'transition-budget'，exit 1）；
     * page.clock 假时钟接管 performance.now → settleMs 失真，budget 跳过 + clockDistorted 标注（沿 perf 口径）。
     */
    async transition(op: any, ctx: any): Promise<string> {
      const timeout = timeoutOf(op.waitTimeout, ctx)
      const settle = op.settle && typeof op.settle === 'object' ? op.settle : {}
      const stepIndex = ctx && typeof ctx.stepIndex === 'number' ? ctx.stepIndex : null
      const frame = await resolveFrameHandle(frameSpecOf(op, ctx), frameTimeoutOf(op, ctx))
      let t0: number
      try {
        t0 = await page.evaluate(() => performance.now())
      } catch (err) {
        throw wrap(err, { target: op.target })
      }
      try {
        await (await locatorOf(op.target, op.index, frame)).click({ timeout })
      } catch (err) {
        throw wrap(err, { target: op.target })
      }
      const deadline = Date.now() + timeout
      try {
        if (settle.selector !== undefined) {
          const remaining = Math.max(1, deadline - Date.now())
          try {
            await (frame ? frame.locator(settle.selector) : page.locator(settle.selector)).waitFor({ state: 'visible', timeout: remaining })
          } catch (err: any) {
            throw new SmokeError(
              'transition-settle-timeout',
              'transition settle.selector 等待超时（' + remaining + 'ms）: ' + settle.selector + ' 未出现；' + (err && err.message ? err.message : err),
              { target: op.target },
            )
          }
        }
        if (settle.quietMs !== undefined) await waitForQuiet(settle.quietMs, deadline)
      } catch (err) {
        if (err instanceof SmokeError) throw err
        throw wrap(err, { target: op.target })
      }
      // t1 止表 + 假时钟探测（clockDistorted 沿 perf 口径）；t1 采不到按 null（budget 不判，耗时展示 —）
      let settleMs: number | null = null
      let clockDistorted = false
      try {
        clockDistorted = await page.evaluate(() => String(window.performance.now).indexOf('[native code]') < 0)
        const t1 = await page.evaluate(() => performance.now())
        settleMs = Math.round(t1 - t0)
      } catch (_err) { /* 页面已关等极端场景按未测得处理 */ }
      const entry: any = {
        stepIndex,
        trigger: describeTarget(op.target, op.index),
        settle: {
          ...(settle.quietMs !== undefined ? { quietMs: settle.quietMs } : {}),
          ...(settle.selector !== undefined ? { selector: settle.selector } : {}),
        },
        settleMs,
      }
      const budget = op.budget && typeof op.budget.settleMs === 'number' && Number.isFinite(op.budget.settleMs) ? op.budget.settleMs : null
      if (budget !== null) entry.budget = budget
      if (clockDistorted) { entry.clockDistorted = true; transitionClockDistorted = true }
      const violated = budget !== null && settleMs !== null && !clockDistorted && settleMs > budget
      if (violated) entry.violation = { budget, actual: settleMs }
      transitionEntries.push(entry)
      if (violated) {
        throw new SmokeError(
          'transition-budget',
          '过渡耗时超预算: settleMs=' + settleMs + ' > budget ' + budget + '（trigger: ' + entry.trigger + '）',
          { target: op.target, expected: { settleMs: budget }, actual: { settleMs } },
        )
      }
      return 'transition ' + describeTarget(op.target, op.index) + ' → settle ' + (settleMs === null ? '(unmeasured)' : settleMs + 'ms')
    },

    async move(op: any, ctx: any): Promise<string> {
      if (op.target !== undefined) {
        const frame = await resolveFrameHandle(frameSpecOf(op, ctx), frameTimeoutOf(op, ctx))
        try {
          await (await locatorOf(op.target, op.index, frame)).hover({ timeout: timeoutOf(op.waitTimeout, ctx) })
        } catch (err) {
          throw wrap(err, { target: op.target })
        }
        return 'hover ' + describeTarget(op.target, op.index)
      }
      try {
        await page.mouse.move(op.x, op.y)
      } catch (err) {
        throw wrap(err)
      }
      return 'move ' + op.x + ',' + op.y
    },

    async input(op: any, ctx: any): Promise<string> {
      // typeDelay：设置后 input 走逐字输入；不写保持整段 fill（旧行为不变）
      const typeDelay = typeof op.typeDelay === 'number' && Number.isFinite(op.typeDelay) ? Math.max(0, op.typeDelay) : null
      if (typeDelay !== null) {
        await doInputOp(op, ctx, 'type', typeDelay)
        return 'input ' + describeTarget(op.target, op.index) + ' (typeDelay=' + typeDelay + ')'
      }
      await doInputOp(op, ctx, 'fill', 0)
      return 'input ' + describeTarget(op.target, op.index)
    },

    async type(op: any, ctx: any): Promise<string> {
      const delay = typeof op.delay === 'number' && Number.isFinite(op.delay) ? Math.max(0, op.delay) : 0
      await doInputOp(op, ctx, 'type', delay)
      return 'type ' + describeTarget(op.target, op.index) + ' (delay=' + delay + ')'
    },

    async key(op: any): Promise<string> {
      const combo = buildKeyCombo(op.key, op.modifiers)
      try {
        await page.keyboard.press(combo)
      } catch (err) {
        throw wrap(err)
      }
      return 'key ' + combo
    },

    async selectOption(op: any, ctx: any): Promise<string> {
      const timeout = timeoutOf(op.waitTimeout, ctx)
      const frame = await resolveFrameHandle(frameSpecOf(op, ctx), frameTimeoutOf(op, ctx))
      // 选项容器与触发元素同 frame：指定 frame 时选项也在该 Frame 内找（page.locator 换成 frame.locator）
      const optionScope: any = frame || page
      const optionSelector = op.optionTarget || '[role="option"]'
      const wanted = normalizeText(op.label)
      const deadline = Date.now() + timeout
      try {
        await (await locatorOf(op.target, op.index, frame)).click({ timeout })
        for (;;) {
          const visibleMatches: number[] = await optionScope.locator(optionSelector).evaluateAll((els: any[], label: string) => {
            const norm = (v: any) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim()
            const out: number[] = []
            for (let i = 0; i < els.length; i += 1) {
              const el = els[i]
              const rect = el.getBoundingClientRect()
              if (!(rect.width > 0 && rect.height > 0)) continue
              const style = getComputedStyle(el)
              if (style.visibility === 'hidden' || style.visibility === 'collapse') continue
              if (norm(el.innerText) === label) out.push(i)
            }
            return out
          }, wanted)
          if (visibleMatches.length > 1) {
            throw new SmokeError('target-ambiguous', 'selectOption "' + op.label + '" 匹配到 ' + visibleMatches.length + ' 个可见选项（' + optionSelector + '）', { target: op.target })
          }
          if (visibleMatches.length === 1) {
            const remaining = Math.max(1, deadline - Date.now())
            await optionScope.locator(optionSelector).nth(visibleMatches[0]).click({ timeout: remaining })
            break
          }
          if (Date.now() >= deadline) {
            throw new SmokeError('target-not-found', 'selectOption 等待选项 "' + op.label + '" 超时（' + timeout + 'ms）', { target: op.target })
          }
          await delay(50)
        }
      } catch (err) {
        throw wrap(err, { target: op.target })
      }
      return 'selectOption ' + describeTarget(op.target, op.index) + ' → ' + op.label
    },

    async upload(op: any, ctx: any): Promise<string> {
      const timeout = timeoutOf(op.waitTimeout, ctx)
      const frame = await resolveFrameHandle(frameSpecOf(op, ctx), frameTimeoutOf(op, ctx))
      const base = ctx && ctx.cwd ? ctx.cwd : process.cwd()
      const files: string[] = op.files.map((file: string) => (path.isAbsolute(file) ? file : path.resolve(base, file)))
      for (const file of files) {
        if (!fs.existsSync(file)) {
          throw new SmokeError('upload-file-missing', 'upload 文件不存在: ' + file + '（相对 cwd: ' + base + '）', { target: op.target })
        }
      }
      try {
        // Playwright 原生 filechooser：点 target 弹出文件选择器 → setFiles 灌入真实文件
        // （不走 DataTransfer 伪造；页面 change/files 处理与用户选文件一致；filechooser 是 page 级事件，iframe 内触发同样收到）。
        const [chooser]: any[] = await Promise.all([
          page.waitForEvent('filechooser', { timeout }),
          (await locatorOf(op.target, op.index, frame)).click({ timeout }),
        ])
        await chooser.setFiles(files)
      } catch (err) {
        throw wrap(err, { target: op.target })
      }
      return 'upload ' + files.length + ' file(s) → ' + describeTarget(op.target, op.index)
    },

    async scroll(op: any, ctx: any): Promise<string> {
      const frame = await resolveFrameHandle(frameSpecOf(op, ctx), frameTimeoutOf(op, ctx))
      try {
        const locator = await locatorOf(op.target, op.index, frame)
        if (op.to) {
          await locator.evaluate((el: any, to: string) => {
            el.scrollTop = to === 'top' ? 0 : el.scrollHeight
          }, op.to)
          return 'scroll ' + describeTarget(op.target, op.index) + ' to ' + op.to
        }
        await locator.hover({ timeout: timeoutOf(undefined, ctx) })
        await page.mouse.wheel(op.x || 0, op.y || 0)
        return 'scroll ' + describeTarget(op.target, op.index) + ' by ' + (op.x || 0) + ',' + (op.y || 0)
      } catch (err) {
        throw wrap(err, { target: op.target })
      }
    },

    async wait(op: any, ctx: any): Promise<string> {
      const timeout = timeoutOf(op.timeout, ctx)
      const state = op.state || 'visible'
      const frame = await resolveFrameHandle(frameSpecOf(op, ctx), timeout)
      try {
        await (await locatorOf(op.target, op.index, frame)).waitFor({
          state: state === 'existent' ? 'attached' : 'visible',
          timeout,
        })
      } catch (err) {
        const wrapped: any = wrap(err, { target: op.target })
        if (wrapped.kind === 'target-not-found') {
          wrapped.message = 'wait 等待超时（state=' + state + ', timeout=' + timeout + 'ms）: ' + wrapped.message
        }
        throw wrapped
      }
      return 'wait ' + state + ' ' + describeTarget(op.target, op.index)
    },

    async waitGone(op: any, ctx: any): Promise<string> {
      const timeout = timeoutOf(op.timeout, ctx)
      const frame = await resolveFrameHandle(frameSpecOf(op, ctx), timeout)
      const deadline = Date.now() + timeout
      try {
        const locator = await locatorOf(op.target, op.index, frame)
        for (;;) {
          const visible: number = await locator.evaluateAll((els: any[]) => {
            let count = 0
            for (const el of els) {
              const rect = el.getBoundingClientRect()
              if (!(rect.width > 0 && rect.height > 0)) continue
              const style = getComputedStyle(el)
              if (style.visibility === 'hidden' || style.visibility === 'collapse') continue
              count += 1
            }
            return count
          })
          if (visible === 0) return 'waitGone ' + describeTarget(op.target, op.index)
          if (Date.now() >= deadline) {
            throw new SmokeError('target-not-found', 'waitGone 等待超时（timeout=' + timeout + 'ms），仍有 ' + visible + ' 个可见匹配: ' + op.target, { target: op.target })
          }
          await delay(50)
        }
      } catch (err) {
        throw wrap(err, { target: op.target })
      }
    },

    async assert(op: any, ctx: any): Promise<string> {
      const frame = await resolveFrameHandle(frameSpecOf(op, ctx), frameTimeoutOf(op, ctx))
      let info: any
      try {
        info = await (await locatorOf(op.target, op.index, frame)).evaluateAll((els: any[]) => {
          const visibleTexts: string[] = []
          for (const el of els) {
            const rect = el.getBoundingClientRect()
            if (!(rect.width > 0 && rect.height > 0)) continue
            const style = getComputedStyle(el)
            if (style.visibility === 'hidden' || style.visibility === 'collapse') continue
            visibleTexts.push(el.innerText || '')
          }
          return { count: els.length, visibleTexts }
        })
      } catch (err) {
        throw wrap(err, { target: op.target })
      }
      const visibleTexts: string[] = info.visibleTexts.map((text: string) => normalizeText(text))
      const mismatch = (label: string, expected: any, actual: any): SmokeError => new SmokeError(
        'assert-mismatch',
        'assert ' + label + ' 不符: expected ' + JSON.stringify(expected) + ', actual ' + JSON.stringify(actual) + ' (target: ' + op.target + ')',
        { expected, actual, target: op.target },
      )
      const actualText = visibleTexts.length === 0
        ? '(no visible match)'
        : (visibleTexts.length === 1 ? visibleTexts[0] : visibleTexts)

      if (op.exists !== undefined) {
        const actual = info.count > 0
        if (actual !== op.exists) throw mismatch('exists', op.exists, actual)
      }
      if (op.hidden !== undefined) {
        const actual = visibleTexts.length === 0
        if (actual !== op.hidden) throw mismatch('hidden', op.hidden, actual)
      }
      if (op.text !== undefined) {
        const expected = normalizeText(op.text)
        if (visibleTexts.length !== 1 || visibleTexts[0] !== expected) throw mismatch('text', expected, actualText)
      }
      if (op.contains !== undefined) {
        const expected = normalizeText(op.contains)
        if (visibleTexts.length !== 1 || !visibleTexts[0].includes(expected)) throw mismatch('contains', expected, actualText)
      }
      if (op.count !== undefined) {
        if (info.count !== op.count) throw mismatch('count', op.count, info.count)
      }
      return 'assert ok ' + describeTarget(op.target, op.index)
    },

    async evaluate(op: any, ctx: any): Promise<{ detail: string; value: any }> {
      let expression: string
      try {
        expression = buildEvaluateExpression(op.js)
      } catch (err: any) {
        throw new SmokeError('page-error', err && err.message ? err.message : String(err))
      }
      const frame = await resolveFrameHandle(frameSpecOf(op, ctx), frameTimeoutOf(op, ctx))
      try {
        // 指定 frame 时在子 Frame 的执行上下文里跑（document / window 都是该 frame 的）
        const value = await (frame ? frame.evaluate(expression) : page.evaluate(expression))
        return { detail: 'evaluate → ' + describeValue(value, C.EVALUATE_DETAIL_LIMIT), value }
      } catch (err) {
        throw wrap(err, { target: 'evaluate' })
      }
    },

    async request(op: any, ctx: any): Promise<string> {
      const timeout = timeoutOf(op.timeout, ctx)
      // frame 过滤（V3 R1）：指定 frame 时只统计该 Frame 内发出的请求（捕获时记录的 frameUrl 精确匹配）
      const frame = await resolveFrameHandle(frameSpecOf(op, ctx), frameTimeoutOf(op, ctx))
      const pool = frame ? filterRequestsByFrameUrl(requests, frame.url()) : requests
      const usesCount = op.count !== undefined || op.atMost !== undefined || op.not === true
      if (!usesCount) {
        const atLeast = op.atLeast === undefined ? 1 : op.atLeast
        const spec = { urlPattern: op.urlPattern, method: op.method, status: op.status }
        const deadline = Date.now() + timeout
        try {
          for (;;) {
            const matched = countMatchedRequests(pool, spec)
            if (matched >= atLeast) return 'request ' + op.urlPattern + ' matched ' + matched
            if (Date.now() >= deadline) {
              throw new SmokeError(
                'request-missing',
                'request 等待超时（timeout=' + timeout + 'ms）: pattern=' + op.urlPattern + ' 期望 ≥' + atLeast + ' 条命中，实际命中 ' + matched + ' 条',
                {
                  target: op.urlPattern,
                  expected: { urlPattern: op.urlPattern, method: op.method === undefined ? null : op.method, status: op.status === undefined ? null : op.status, atLeast },
                  actual: { matched, total: pool.length, requestsTail: recentRequests(pool, C.REQUEST_MISSING_TAIL_LIMIT) },
                },
              )
            }
            await delay(50)
          }
        } catch (err) {
          throw wrap(err)
        }
      }
      // 次数断言（V3 R4）：count 恰好 N / atMost 上限 / not 禁止请求（命中即失败）
      const countSpec = {
        urlPattern: op.urlPattern,
        method: op.method,
        status: op.status,
        ...(op.count !== undefined ? { count: op.count } : {}),
        ...(op.atLeast !== undefined ? { atLeast: op.atLeast } : {}),
        ...(op.atMost !== undefined ? { atMost: op.atMost } : {}),
        ...(op.not === true ? { not: true } : {}),
      }
      const expectedCount = {
        urlPattern: op.urlPattern,
        method: op.method === undefined ? null : op.method,
        status: op.status === undefined ? null : op.status,
        ...(op.count !== undefined ? { count: op.count } : {}),
        ...(op.atLeast !== undefined ? { atLeast: op.atLeast } : {}),
        ...(op.atMost !== undefined ? { atMost: op.atMost } : {}),
        ...(op.not === true ? { not: true } : {}),
      }
      const deadline = Date.now() + timeout
      try {
        for (;;) {
          const result = evaluateRequestCount(pool, countSpec)
          if (result.status === 'pass') return 'request ' + op.urlPattern + ' matched ' + result.matched + (op.not === true ? ' (not)' : '')
          if (result.status === 'fail') {
            throw new SmokeError(result.reason || 'request-count-mismatch', result.detail || ('request 次数断言失败: ' + op.urlPattern), {
              target: op.urlPattern,
              expected: expectedCount,
              actual: { matched: result.matched, total: pool.length, requestsTail: recentRequests(pool, C.REQUEST_MISSING_TAIL_LIMIT) },
            })
          }
          if (Date.now() >= deadline) {
            if (result.matched === 0) {
              throw new SmokeError('request-missing', 'request 等待超时（timeout=' + timeout + 'ms）: pattern=' + op.urlPattern + ' 期望 ' + JSON.stringify(expectedCount) + '，实际命中 0 条', {
                target: op.urlPattern,
                expected: expectedCount,
                actual: { matched: 0, total: pool.length, requestsTail: recentRequests(pool, C.REQUEST_MISSING_TAIL_LIMIT) },
              })
            }
            throw new SmokeError('request-count-mismatch', 'request 次数断言超时（timeout=' + timeout + 'ms）: pattern=' + op.urlPattern + ' 实际命中 ' + result.matched + ' 条，期望 ' + JSON.stringify(expectedCount), {
              target: op.urlPattern,
              expected: expectedCount,
              actual: { matched: result.matched, total: pool.length, requestsTail: recentRequests(pool, C.REQUEST_MISSING_TAIL_LIMIT) },
            })
          }
          await delay(50)
        }
      } catch (err) {
        throw wrap(err)
      }
    },

    async mock(op: any, ctx: any): Promise<string> {
      const pattern = String(op.urlPattern)
      if (op.clear) {
        const list = mockRoutes.get(pattern) || []
        for (const item of list) {
          try { await page.unroute(item.matcher, item.handler) } catch (_err) { /* 路由已卸载 */ }
        }
        mockRoutes.delete(pattern)
        for (const record of mockHistory) {
          if (record.urlPattern === pattern && !record.cleared) record.cleared = true
        }
        return 'mock clear ' + pattern
      }
      // 响应体来源：bodyFile 注册期预读（缺失即报 page-error，与旧版一致）；json 直接序列化。
      const bodyCache = new Map<string, { body: any; contentType: string }>()
      const loadBodyFile = (file: string): { body: any; contentType: string } => {
        const cached = bodyCache.get(file)
        if (cached) return cached
        const base = ctx && ctx.cwd ? ctx.cwd : process.cwd()
        const item = readBodyFile(file, base)
        bodyCache.set(file, item)
        return item
      }
      if (op.action === 'fulfill' && op.bodyFile !== undefined) loadBodyFile(op.bodyFile)
      if (Array.isArray(op.sequence)) {
        for (const entry of op.sequence) {
          if (entry && entry.action !== 'abort' && entry.bodyFile !== undefined) loadBodyFile(entry.bodyFile)
        }
      }
      // 自己的 urlPattern 语义（子串 / `/pattern/flags` 正则）转成 Playwright 接受的 RegExp。
      const parsed = parseUrlPattern(pattern)
      let matcher: RegExp
      if (parsed.type === 'regex') {
        matcher = new RegExp(parsed.source, parsed.flags.replace(/[gy]/g, ''))
      } else if (parsed.type === 'substring') {
        const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        matcher = new RegExp(escaped)
      } else {
        // invalid：原实现（.cjs）会把 pattern 当子串（parseUrlPattern 返回 invalid 时走 else 分支）；
        // 行为零变化起见用 any 透传，实际调用前 flowSchema 已 validateUrlPattern（死路径）
        const legacy = parsed as any
        const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        matcher = new RegExp(escaped)
        void legacy
      }
      const action = op.action || (Array.isArray(op.sequence) && op.sequence.length ? 'sequence' : 'fulfill')
      const status = op.status === undefined ? 200 : op.status
      // 命中计数 + 按命中次数分支（V3 R4：delayMs / sequence / failTimes，纯函数 planMockResponse）
      const record: any = { ...describeMockRule({ ...op, action }), hits: 0, cleared: false }
      mockHistory.push(record)
      let hitIndex = 0
      const handler = async (route: any): Promise<void> => {
        try {
          const req = typeof route.request === 'function' ? route.request() : null
          // 匹配面扩展（V4 F1）：method / headers / query 是命中的一部分，不匹配直接透传且不计数
          if (op.method !== undefined) {
            const requestMethod = req && typeof req.method === 'function' ? String(req.method() || 'GET').toUpperCase() : 'GET'
            if (requestMethod !== String(op.method).toUpperCase()) { await route.continue(); return }
          }
          if (op.headers !== undefined && Object.keys(op.headers).length > 0) {
            const requestHeaders = req && typeof req.headers === 'function' ? (req.headers() || {}) : {}
            if (!headersSubsetMatch(requestHeaders, op.headers)) { await route.continue(); return }
          }
          if (op.query !== undefined && Object.keys(op.query).length > 0) {
            const requestUrl = req && typeof req.url === 'function' ? req.url() : ''
            if (!querySubsetMatch(requestUrl, op.query)) { await route.continue(); return }
          }
          const plan = planMockResponse(op, hitIndex)
          hitIndex += 1
          record.hits = hitIndex
          const entry = req ? requestMap.get(req) : null
          // occurrence 未到的命中放行真实后端（passthrough）：不计入 mockHit 标注
          if (plan.action === 'passthrough') { await route.continue(); return }
          if (entry) { entry.mockHit = true; entry.mockPattern = pattern }
          // hold（V4 F2）：挂起请求不 fulfill 不 abort，flow 立即继续；由 mockRelease 按 id 释放队首
          if (plan.action === 'hold') {
            const id = String(op.id)
            if (entry) { entry.held = true; entry.heldId = id }
            if (!heldByRule.has(id)) heldByRule.set(id, [])
            heldByRule.get(id)!.push({ route, entry })
            return
          }
          if (plan.delayMs > 0) await delay(plan.delayMs)
          if (plan.action === 'abort') {
            await route.abort()
            return
          }
          if (plan.action === 'continue') {
            // 透传真实后端（V4 F1）：延迟可选，响应体不动
            await route.continue()
            return
          }
          let body: any = ''
          let contentType = 'text/plain; charset=utf-8'
          if (plan.json !== undefined) {
            body = JSON.stringify(plan.json)
            contentType = 'application/json; charset=utf-8'
          } else if (plan.bodyFile !== undefined) {
            const loaded = loadBodyFile(plan.bodyFile)
            body = loaded.body
            contentType = loaded.contentType
          }
          await route.fulfill({ status: plan.status, body, contentType })
        } catch (_err) {
          try { await route.abort() } catch (_err2) { /* ignore */ }
        }
      }
      try {
        await page.route(matcher, handler)
      } catch (err) {
        throw wrap(err)
      }
      if (!mockRoutes.has(pattern)) mockRoutes.set(pattern, [])
      mockRoutes.get(pattern)!.push({ matcher, handler, action })
      return 'mock ' + action + ' ' + pattern + (action === 'fulfill' ? ' ' + status : '')
    },

    /** mockRelease（V4 F2）：释放 mock hold 挂起队列的队首请求；带响应字段则伪造响应，否则透传真实后端。 */
    async mockRelease(op: any, ctx: any): Promise<string> {
      const id = String(op.id)
      const queue = heldByRule.get(id)
      if (!queue || queue.length === 0) {
        throw new SmokeError('no-held-request', 'mockRelease ' + id + ': 该规则当前没有挂起的请求（hold 命中后才可释放）')
      }
      const item = queue.shift()!
      if (queue.length === 0) heldByRule.delete(id)
      if (item.entry) { item.entry.released = true; item.entry.releasedBy = id }
      const hasResponse = op.status !== undefined || op.json !== undefined || op.bodyFile !== undefined
      try {
        if (typeof op.delayMs === 'number' && op.delayMs > 0) await delay(op.delayMs)
        if (hasResponse) {
          let body: any = ''
          let contentType = 'text/plain; charset=utf-8'
          if (op.json !== undefined) {
            body = JSON.stringify(op.json)
            contentType = 'application/json; charset=utf-8'
          } else if (op.bodyFile !== undefined) {
            const base = ctx && ctx.cwd ? ctx.cwd : process.cwd()
            const loaded = readBodyFile(String(op.bodyFile), base, 'mockRelease')
            body = loaded.body
            contentType = loaded.contentType
          }
          const fulfillOptions: any = { status: op.status === undefined ? 200 : op.status, body, contentType }
          if (op.headers !== undefined && Object.keys(op.headers).length > 0) fulfillOptions.headers = op.headers
          await item.route.fulfill(fulfillOptions)
        } else {
          // 无响应配置：透传真实后端（挂起只为了控序，响应体不动）
          await item.route.continue()
        }
      } catch (err) {
        throw wrap(err)
      }
      return 'mockRelease ' + id + (hasResponse ? ' status ' + (op.status === undefined ? 200 : op.status) : '（透传）')
    },

    /** 收尾放行（V4 F2）：flow 结束仍有未释放挂起时统一放行真实后端（防进程悬挂），条目标 released:false。 */
    async flushHeldRequests(): Promise<void> {
      for (const [id, queue] of heldByRule) {
        for (const item of queue) {
          if (item.entry) { item.entry.released = false; item.entry.releasedBy = id }
          try { await item.route.continue() } catch (_err) { /* 页面已关闭时忽略 */ }
        }
      }
      heldByRule.clear()
    },

    // ── 假时钟（V4 F3）：透出 Playwright page.clock ────────────────────────────
    // 被控对象：Date / Temporal.Now / setTimeout / setInterval / requestAnimationFrame / performance。
    // install 经 init-script 机制跨导航持续生效（实测）；sleep op 恒为真实时间（driver 侧等待）。

    clockApi(): any {
      const clock = (page as any).clock
      if (!clock || typeof clock.install !== 'function') {
        throw new SmokeError('page-error', '当前环境不支持 page.clock（需要 playwright-core ≥ 1.45 且页面为 Chromium）')
      }
      return clock
    },

    async clockInstall(op: any): Promise<string> {
      const options: any = {}
      if (op.time !== undefined) options.time = op.time
      await this.clockApi().install(options)
      return 'clockInstall' + (op.time !== undefined ? ' time=' + op.time : '')
    },

    async clockFastForward(op: any): Promise<string> {
      // fastForward 语义：跳时间窗、到期定时器最多触发一次（setInterval 一次调用只走一拍）
      await this.clockApi().fastForward(op.ms)
      return 'clockFastForward ' + op.ms + 'ms'
    },

    async clockRunFor(op: any): Promise<string> {
      // runFor 语义：按真实耗时推进、过程中回调照常触发（轮询一拍一拍断言用这个）
      await this.clockApi().runFor(op.ms)
      return 'clockRunFor ' + op.ms + 'ms'
    },

    async clockPauseAt(op: any): Promise<string> {
      await this.clockApi().pauseAt(op.time)
      return 'clockPauseAt ' + op.time
    },

    async clockResume(): Promise<string> {
      await this.clockApi().resume()
      return 'clockResume'
    },

    /** addInitScript（V4 F4）：导航前主世界注入（page.addInitScript），goto 刷新不丢；js 内联 / file 相对 cwd 二选一。 */
    async addInitScript(op: any, ctx: any): Promise<string> {
      let source: string
      if (op.js !== undefined) {
        source = String(op.js)
      } else {
        const base = ctx && ctx.cwd ? ctx.cwd : process.cwd()
        const abs = path.isAbsolute(String(op.file)) ? String(op.file) : path.resolve(base, String(op.file))
        try {
          source = fs.readFileSync(abs, 'utf8')
        } catch (err: any) {
          throw new SmokeError('page-error', 'addInitScript 脚本文件读取失败: ' + op.file + ' (' + (err && err.message ? err.message : err) + ')')
        }
      }
      await page.addInitScript(source)
      return 'addInitScript ' + (op.js !== undefined ? '(inline ' + source.length + ' chars)' : String(op.file))
    },

    // ── 网络断言板块（V3 R2/R4 + 接口契约断言线，独立 op 组）──────────────────

    /** apiCapture（契约方案）：在 op 执行位置注册捕获规则（作用于其后的响应）。 */
    async apiCapture(op: any): Promise<string> {
      ensureCaptureRule({
        ...(op.urlPattern !== undefined ? { urlPattern: String(op.urlPattern) } : { all: true }),
        ...(op.method !== undefined ? { method: String(op.method).toUpperCase() } : {}),
        source: 'apiCapture',
      })
      return 'apiCapture ' + (op.urlPattern !== undefined ? op.urlPattern : '*') + (op.method ? ' ' + String(op.method).toUpperCase() : '')
    },

    /** apiAssert（契约方案）：对已捕获的真实流量做契约断言（不主动发请求）。 */
    async apiAssert(op: any, ctx: any): Promise<string> {
      const timeout = timeoutOf(op.timeout, ctx)
      ensureCaptureRule({ urlPattern: String(op.urlPattern), source: 'apiAssert', ...(op.method !== undefined ? { method: String(op.method).toUpperCase() } : {}) })
      const atLeast = op.atLeast === undefined ? 1 : op.atLeast
      const mode = op.mode === 'exact' ? 'exact' : 'subset'
      const spec: any = {
        urlPattern: op.urlPattern,
        atLeast,
        mode,
        ...(op.method !== undefined ? { method: op.method } : {}),
        ...(op.status !== undefined ? { status: op.status } : {}),
        ...(op.responseJson !== undefined ? { responseJson: op.responseJson } : {}),
        ...(op.requestJson !== undefined ? { requestJson: op.requestJson } : {}),
        ...(op.responseContains !== undefined ? { responseContains: op.responseContains } : {}),
        ...(op.requestContains !== undefined ? { requestContains: op.requestContains } : {}),
        ...(op.headers !== undefined ? { headers: op.headers } : {}),
        ...(op.requestHeaders !== undefined ? { requestHeaders: op.requestHeaders } : {}),
      }
      const assertionCount = ['status', 'responseJson', 'requestJson', 'responseContains', 'requestContains', 'headers', 'requestHeaders']
        .filter((field) => op[field] !== undefined).length
      const expectedSpec: any = {
        urlPattern: op.urlPattern,
        atLeast,
        mode,
        ...(op.method !== undefined ? { method: op.method } : {}),
        ...(op.status !== undefined ? { status: op.status } : {}),
        ...(op.responseJson !== undefined ? { responseJson: op.responseJson } : {}),
        ...(op.requestJson !== undefined ? { requestJson: op.requestJson } : {}),
        ...(op.responseContains !== undefined ? { responseContains: op.responseContains } : {}),
        ...(op.requestContains !== undefined ? { requestContains: op.requestContains } : {}),
        ...(op.headers !== undefined ? { headers: op.headers } : {}),
        ...(op.requestHeaders !== undefined ? { requestHeaders: op.requestHeaders } : {}),
      }
      const deadline = Date.now() + timeout
      try {
        for (;;) {
          await pendingCaptureTasks()
          const evaluation = evaluateApiAssert(trafficExchanges, spec)
          if (evaluation.ok) {
            return 'apiAssert ' + (op.method ? String(op.method).toUpperCase() + ' ' : '') + op.urlPattern +
              ' matched ' + evaluation.matched + ' passed ' + evaluation.passed + ' (' + mode + ', ' + assertionCount + ' assertions)'
          }
          if (Date.now() >= deadline) {
            const requestsTail = recentRequests(requests, C.REQUEST_MISSING_TAIL_LIMIT)
            if (evaluation.matched === 0) {
              throw new SmokeError('api-request-missing', 'apiAssert 等待超时（timeout=' + timeout + 'ms）: 未捕获到匹配请求 ' + op.urlPattern, {
                target: op.urlPattern,
                expected: expectedSpec,
                actual: { matched: 0, passed: 0, requestsTail },
              })
            }
            const latest: any = evaluation.latestFailure || {}
            throw new SmokeError('api-assert-mismatch', 'apiAssert 断言不符（timeout=' + timeout + 'ms）: ' + op.urlPattern +
              ' matched ' + evaluation.matched + ' passed ' + evaluation.passed + '；最近条目 #' + latest.entrySeq +
              ' mismatches=' + JSON.stringify((latest.mismatches || []).slice(0, 5)), {
              target: op.urlPattern,
              expected: expectedSpec,
              actual: { matched: evaluation.matched, passed: evaluation.passed, ...latest },
            })
          }
          await delay(C.API_ASSERT_POLL_MS)
        }
      } catch (err) {
        throw wrap(err)
      }
    },

    /** 网络断言检查 op（expectedChecks phase:'expected'）：order / forbid / paramDep。 */
    async netAssert(op: any, ctx: any): Promise<string> {
      const frame = await resolveFrameHandle(frameSpecOf(op, ctx), frameTimeoutOf(op, ctx))
      const frameUrl = frame ? frame.url() : null
      try {
        if (op.op === 'order') {
          const timeout = timeoutOf(op, ctx)
          const deadline = Date.now() + timeout
          let result = evaluateOrder(requests, { urls: op.urls, strict: op.strict === true, frameUrl })
          // V4 F2：前置锚点挂起中（in-flight 无 finishedAt）等释放完成再判，不把挂起当失败；超时按原语义失败
          while (!result.ok && result.violations.some((v: any) => v.kind === 'unfinished') && Date.now() < deadline) {
            await delay(C.API_ASSERT_POLL_MS)
            result = evaluateOrder(requests, { urls: op.urls, strict: op.strict === true, frameUrl })
          }
          if (!result.ok) {
            const first = result.violations[0]
            throw new SmokeError('request-order-violation', (first ? first.detail : 'order 违规') + '；实际请求序列: ' + (result.actualSequence.join(' → ') || '(无请求)'), {
              target: op.urls.join(' → '),
              expected: { urls: op.urls, strict: op.strict === true },
              actual: { urls: op.urls, violations: result.violations, actualSequence: result.actualSequence },
            })
          }
          return 'order ok ' + op.urls.join(' → ') + (op.strict === true ? ' (strict)' : '')
        }
        if (op.op === 'forbid') {
          const result = evaluateForbid(requests, { urlPattern: op.urlPattern, method: op.method, frameUrl })
          if (!result.ok) {
            throw new SmokeError('request-forbidden', '禁止请求出现: ' + op.urlPattern + ' 命中 ' + result.matched.length + ' 条；实际请求序列: ' + (result.actualSequence.join(' → ') || '(无请求)'), {
              target: op.urlPattern,
              expected: { urlPattern: op.urlPattern, ...(op.method !== undefined ? { method: op.method } : {}) },
              actual: {
                matchedCount: result.matched.length,
                matched: result.matched.map((entry: any) => ({ url: redactUrl(entry.url), method: entry.method, status: entry.status, ts: entry.ts })),
                actualSequence: result.actualSequence,
              },
            })
          }
          return 'forbid ok ' + op.urlPattern
        }
        if (op.op === 'paramDep') {
          ensureCaptureRule({ urlPattern: String(op.from), source: 'paramDep.from' })
          ensureCaptureRule({ urlPattern: String(op.request), source: 'paramDep.request' })
          await pendingCaptureTasks()
          const lookup = {
            responseBodyText: (entry: any): string | null => {
              const ex = entry.trafficSeq != null ? trafficBySeq.get(entry.trafficSeq) : null
              return ex ? ex.responseBodyText : null
            },
            requestBodyText: (entry: any): string | null => {
              const ex = entry.trafficSeq != null ? trafficBySeq.get(entry.trafficSeq) : null
              return ex ? ex.requestBodyText : null
            },
          }
          const result = evaluateParamDep(requests, { request: op.request, from: op.from, field: op.field, in: op.in, frameUrl }, lookup)
          if (!result.ok) {
            throw new SmokeError('param-dep-mismatch', result.detail || 'paramDep 失败', {
              target: op.request,
              expected: { request: op.request, from: op.from, field: op.field, in: op.in, value: result.expected },
              actual: result.actual,
            })
          }
          return 'paramDep ok ' + op.from + '.' + op.field + ' → ' + op.request + ' ' + op.in
        }
        if (op.op === 'responseOrder') {
          const timeout = timeoutOf(op, ctx)
          const deadline = Date.now() + timeout
          let result = evaluateResponseOrder(requests, { first: op.first, second: op.second, expect: op.expect })
          // V4 F2/F5：锚点挂起中（无 finishedAt / ts）等释放完成再判，不把 in-flight 当失败
          while (!result.ok && result.violations.some((v: any) => v.kind === 'unfinished') && Date.now() < deadline) {
            await delay(C.API_ASSERT_POLL_MS)
            result = evaluateResponseOrder(requests, { first: op.first, second: op.second, expect: op.expect })
          }
          if (!result.ok) {
            const first = result.violations[0]
            throw new SmokeError('response-order-violation', (first ? first.detail : 'responseOrder 违规') + '；实际请求序列: ' + (result.actualSequence.join(' → ') || '(无请求)'), {
              target: 'responseOrder ' + op.first.urlPattern + ' → ' + op.second.urlPattern,
              expected: { first: op.first, second: op.second, expect: op.expect },
              actual: { first: result.first, second: result.second, violations: result.violations, actualSequence: result.actualSequence },
            })
          }
          return 'responseOrder ok ' + op.first.urlPattern + ' → ' + op.second.urlPattern
        }
        throw new SmokeError('not-implemented', '未知网络断言检查 op: ' + op.op)
      } catch (err) {
        throw wrap(err)
      }
    },

    /** 报告 requestSequence 原始素材（requests + mock 历史；组装 / 打码在 netassert/reportSection.cts）。 */
    async getRequestSequence(): Promise<any> {
      await pendingCaptureTasks().catch(() => {})
      return {
        entries: requests.map((entry: any) => ({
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
        mocks: mockHistory.map((record: any) => ({ ...record })),
      }
    },

    /** 流量捕获素材（live / 诊断 / 后续契约文档用）。 */
    getTrafficExchanges(): any[] {
      return trafficExchanges.slice()
    },

    /**
     * 页面加载性能素材（perf 方案 F3 + V2 F-B；可选能力不在 EXECUTOR_METHODS 必需清单里，未启用返回 null）。
     * V2 起 flow 收尾时统一采一次交互指标（CLS / INP / longtask，evaluate 读 init 缓存），不做逐步归位。
     * 整个 run 没记录到任何 FCP 时 interaction 置 null——Electron 离屏窗口不产出渲染帧，
     * layout-shift / event timing 永远无样本（V1 paint 勘误同源），不能把「无渲染」当成「无抖动」报 0。
     */
    async getPerf(): Promise<any | null> {
      if (!perfSpec) return null
      let interaction: any = null
      try {
        interaction = interactionMetricsOf(await page.evaluate(collectInteractionRawInPage))
      } catch (_err) { /* 采集失败按未采到处理 */ }
      if (interaction && !perfNavigations.some((nav: any) => nav.fcpMs !== null)) interaction = null
      return {
        navigations: perfNavigations.slice(),
        clockDistorted: perfClockDistorted,
        ...(interaction !== null ? { interaction } : { interaction: null }),
      }
    },

    /** SPA 软导航素材（方案 F3；可选能力不在 EXECUTOR_METHODS 必需清单里，无 transition 返回 null）。 */
    getTransitions(): any | null {
      if (!transitionEntries.length) return null
      return { transitions: transitionEntries.slice(), clockDistorted: transitionClockDistorted }
    },

    async inspectTarget(op: any, ctx: any): Promise<{ total: number; matched: number; visible: number }> {
      // dry-run 用（dryRunDispatch）：frame 解析失败返回 0 matches，交给三分判据走 pending / suspect
      let frame: any
      try {
        frame = await resolveFrameHandle(frameSpecOf(op, ctx), frameTimeoutOf(op, ctx))
      } catch (_err) {
        return { total: 0, matched: 0, visible: 0 }
      }
      const parsed = parseTargetSelector(op.target)
      const base = frame ? frame.locator(parsed.selector) : page.locator(parsed.selector)
      let info: any
      try {
        info = await base.evaluateAll((els: any[]) => {
          const flags = els.map((el) => {
            const rect = el.getBoundingClientRect()
            if (!(rect.width > 0 && rect.height > 0)) return false
            const style = getComputedStyle(el)
            return !!style && style.visibility !== 'hidden' && style.visibility !== 'collapse'
          })
          return { total: els.length, flags }
        })
      } catch (err) {
        throw wrap(err, { target: op.target })
      }
      const total = info.total || 0
      const flags: boolean[] = info.flags || []
      if (op.index !== undefined) {
        const exists = op.index >= 0 && op.index < total
        const visible = exists && flags[op.index] ? 1 : 0
        return { total, matched: exists ? 1 : 0, visible }
      }
      const visibleCount = flags.filter(Boolean).length
      return { total, matched: total, visible: visibleCount }
    },

    async progressProbe(): Promise<{ url: string | null; mutations: number; readyState: string | null }> {
      try {
        return await page.evaluate(() => {
          if (!(window as any).__smokeDomMutationState) {
            const state = { count: 0 }
            try {
              const observer = new MutationObserver((list) => { state.count += list.length })
              // 只观察节点 / 文本级变化；不观察 attributes——Playwright 截图会临时改 INPUT 的 style，
              // 把自家诊断动作误判成页面进展会让 stalled 永不触发（实测）。
              observer.observe(document.documentElement || document, {
                subtree: true,
                childList: true,
                characterData: true,
              })
            } catch (_err) { /* 极端文档结构忽略 */ }
            ;(window as any).__smokeDomMutationState = state
          }
          return {
            url: location.href,
            mutations: (window as any).__smokeDomMutationState.count,
            readyState: document.readyState,
          }
        })
      } catch (_err) {
        return { url: null, mutations: 0, readyState: null }
      }
    },

    async getNetworkState(): Promise<{ inFlight: number; lastCompletedAt: number | null; lastActivityAt: number | null }> {
      let inFlight = pendingCaptures.size
      let lastCompletedAt: number | null = null
      let lastActivityAt: number | null = null
      for (const entry of requests) {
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

    async startTracing(): Promise<string> {
      const context = page.context ? page.context() : null
      if (!context || !context.tracing || typeof context.tracing.start !== 'function') {
        throw new Error('当前页面 context 不支持 Playwright tracing')
      }
      await context.tracing.start({ screenshots: true, snapshots: true, sources: false })
      return 'tracing started'
    },

    async stopTracing(absPath: string): Promise<boolean> {
      const context = page.context ? page.context() : null
      if (!context || !context.tracing || typeof context.tracing.stop !== 'function') return false
      fs.mkdirSync(path.dirname(absPath), { recursive: true })
      await context.tracing.stop({ path: absPath })
      return fs.existsSync(absPath)
    },

    async setViewport(op: any): Promise<string> {
      try {
        await page.setViewportSize({ width: op.width, height: op.height })
      } catch (err) {
        throw wrap(err)
      }
      return 'viewport ' + op.width + 'x' + op.height
    },

    // ── P0-1：文件下载校验（download）──────────────────────────────────────────
    async download(op: any, ctx: any): Promise<{ detail: string; filename: string; size: number }> {
      const timeout = timeoutOf(op.timeout, ctx)
      const frame = await resolveFrameHandle(frameSpecOf(op, ctx), timeout)
      let dl: any
      try {
        const [downloadEvent]: any[] = await Promise.all([
          page.waitForEvent('download', { timeout }),
          (await locatorOf(op.target, op.index, frame)).click({ timeout }),
        ])
        dl = downloadEvent
      } catch (err: any) {
        if (err instanceof SmokeError) throw err
        const msg = errorMessage(err)
        if (/Timeout|waiting for event "download"/i.test(msg)) {
          throw new SmokeError('download-timeout', '等待文件下载超时（' + timeout + 'ms）: ' + describeTarget(op.target, op.index), { target: op.target })
        }
        throw wrap(err, { target: op.target })
      }
      const suggested = typeof dl.suggestedFilename === 'function' ? String(dl.suggestedFilename()) : ''
      const tmpFile = path.join(os.tmpdir(), 'fast-smoke-dl-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.tmp')
      let size = 0
      let textContent: string | null = null
      try {
        await dl.saveAs(tmpFile)
        const stat = fs.statSync(tmpFile)
        size = stat.size
        if (op.containsText !== undefined) {
          textContent = fs.readFileSync(tmpFile, 'utf8')
        }
      } catch (err) {
        throw new SmokeError('download-mismatch', '下载文件落盘/读取失败: ' + errorMessage(err), { target: op.target })
      } finally {
        try { if (fs.existsSync(tmpFile)) fs.rmSync(tmpFile, { force: true }) } catch (_err) { /* ignore */ }
      }
      if (op.filename !== undefined) {
        const matcher = compileUrlPattern(op.filename)
        if (!matcher(suggested)) {
          throw new SmokeError('download-mismatch', '下载文件名不匹配: 期望 ' + op.filename + '，实际 ' + suggested, {
            target: op.target, expected: op.filename, actual: suggested,
          })
        }
      }
      if (op.minBytes !== undefined && size < op.minBytes) {
        throw new SmokeError('download-mismatch', '下载文件体积过小: 期望 ≥' + op.minBytes + ' bytes，实际 ' + size + ' bytes', {
          target: op.target, expected: op.minBytes, actual: size,
        })
      }
      if (op.containsText !== undefined && (textContent === null || !textContent.includes(op.containsText))) {
        throw new SmokeError('download-mismatch', '下载文件内容不包含期望文本: ' + op.containsText, {
          target: op.target, expected: op.containsText, actual: textContent ? textContent.slice(0, 200) : '',
        })
      }
      return { detail: 'download ' + suggested + ' (' + size + ' bytes)', filename: suggested, size }
    },

    // ── P0-2：新 Tab / 多页签切换（expectPopup / switchPage / closePage）────────
    async expectPopup(op: any, ctx: any): Promise<string> {
      const timeout = timeoutOf(op.timeout, ctx)
      const frame = await resolveFrameHandle(frameSpecOf(op, ctx), timeout)
      const context = typeof page.context === 'function' ? page.context() : null
      if (!context || typeof context.waitForEvent !== 'function') {
        throw new SmokeError('not-implemented', '当前页面 context 不支持 expectPopup 多页签捕获')
      }
      let popup: any
      try {
        const [newPage]: any[] = await Promise.all([
          context.waitForEvent('page', { timeout }),
          (await locatorOf(op.target, op.index, frame)).click({ timeout }),
        ])
        popup = newPage
      } catch (err: any) {
        if (err instanceof SmokeError) throw err
        const msg = errorMessage(err)
        if (/Timeout|waiting for event "page"/i.test(msg)) {
          throw new SmokeError('popup-timeout', '等待新页签打开超时（' + timeout + 'ms）: ' + describeTarget(op.target, op.index), { target: op.target })
        }
        throw wrap(err, { target: op.target })
      }
      try { await popup.waitForLoadState('domcontentloaded', { timeout }) } catch (_err) { /* 尽力等 load */ }
      attachPageListeners(popup)
      const popupUrl = typeof popup.url === 'function' ? String(popup.url()) : ''
      if (op.urlPattern !== undefined) {
        const matcher = compileUrlPattern(op.urlPattern)
        if (!matcher(popupUrl)) {
          managedPages.push({ page: popup, name: op.name || null })
          throw new SmokeError('page-not-found', '新页签 URL 不匹配: 期望 ' + op.urlPattern + '，实际 ' + redactUrl(popupUrl), {
            target: op.target, expected: op.urlPattern, actual: redactUrl(popupUrl),
          })
        }
      }
      managedPages.push({ page: popup, name: op.name || null })
      if (op.switch !== false) {
        page = popup
        try { await page.bringToFront() } catch (_err) { /* ignore */ }
      }
      return 'expectPopup ' + redactUrl(popupUrl) + (op.name ? ' [' + op.name + ']' : '') + (op.switch !== false ? ' (switched)' : '')
    },

    async switchPage(op: any): Promise<string> {
      // 清理已关闭页签（保留索引 0 主页面）
      for (let i = managedPages.length - 1; i >= 1; i -= 1) {
        try { if (typeof managedPages[i].page.isClosed === 'function' && managedPages[i].page.isClosed()) managedPages.splice(i, 1) } catch (_err) { /* ignore */ }
      }
      let found: { page: any; name: string | null } | undefined
      if (op.name !== undefined) {
        found = managedPages.find((item) => item.name === op.name)
      } else if (op.index !== undefined) {
        found = managedPages[op.index]
      } else if (op.urlPattern !== undefined) {
        const matcher = compileUrlPattern(op.urlPattern)
        found = managedPages.find((item) => {
          try { return matcher(String(item.page.url())) } catch (_err) { return false }
        })
      }
      if (!found) {
        throw new SmokeError('page-not-found', 'switchPage 未找到目标页签（当前共 ' + managedPages.length + ' 个页签）', {
          expected: { index: op.index, name: op.name, urlPattern: op.urlPattern },
          actual: managedPages.map((p, idx) => ({ index: idx, name: p.name, url: redactUrl(p.page.url()) })),
        })
      }
      page = found.page
      try { await page.bringToFront() } catch (_err) { /* ignore */ }
      return 'switchPage → ' + redactUrl(page.url()) + (found.name ? ' [' + found.name + ']' : '')
    },

    async closePage(op: any): Promise<string> {
      let idx = -1
      if (op.name !== undefined) idx = managedPages.findIndex((item) => item.name === op.name)
      else if (op.index !== undefined) idx = op.index
      else idx = managedPages.findIndex((item) => item.page === page)
      if (idx < 0 || idx >= managedPages.length) {
        throw new SmokeError('page-not-found', 'closePage 未找到目标页签')
      }
      const target = managedPages[idx]
      if (target.page === mainPage) {
        throw new SmokeError('page-error', 'closePage 不允许关闭主页面（index 0）')
      }
      const closedUrl = redactUrl(target.page.url())
      detachPageListeners(target.page)
      try { await target.page.close() } catch (_err) { /* ignore */ }
      managedPages.splice(idx, 1)
      if (page === target.page) {
        page = mainPage
        try { await page.bringToFront() } catch (_err) { /* ignore */ }
      }
      return 'closePage ' + closedUrl + ' → back to main'
    },

    // ── P0-3：拖拽交互（drag）──────────────────────────────────────────────────
    async drag(op: any, ctx: any): Promise<string> {
      const timeout = timeoutOf(op.waitTimeout, ctx)
      const frame = await resolveFrameHandle(frameSpecOf(op, ctx), timeout)
      const srcLoc = await locatorOf(op.source, op.sourceIndex, frame)
      const dstLoc = await locatorOf(op.target, op.targetIndex, frame)
      try {
        if (op.steps !== undefined) {
          // Pointer/平滑拖拽路径：取两端 boundingBox，mouse.down → 分步 move → mouse.up
          await srcLoc.waitFor({ state: 'visible', timeout })
          await dstLoc.waitFor({ state: 'visible', timeout })
          const srcBox = await srcLoc.boundingBox()
          const dstBox = await dstLoc.boundingBox()
          if (!srcBox || !dstBox) {
            throw new SmokeError('drag-failed', 'drag 无法获取源或目标元素包围盒', { target: op.source + ' → ' + op.target })
          }
          const sx = srcBox.x + (op.sourceOffset ? op.sourceOffset.x : srcBox.width / 2)
          const sy = srcBox.y + (op.sourceOffset ? op.sourceOffset.y : srcBox.height / 2)
          const tx = dstBox.x + (op.targetOffset ? op.targetOffset.x : dstBox.width / 2)
          const ty = dstBox.y + (op.targetOffset ? op.targetOffset.y : dstBox.height / 2)
          await page.mouse.move(sx, sy)
          await page.mouse.down()
          await page.mouse.move(tx, ty, { steps: op.steps })
          await page.mouse.up()
        } else {
          const dragOpts: any = { timeout }
          if (op.sourceOffset) dragOpts.sourcePosition = { x: op.sourceOffset.x, y: op.sourceOffset.y }
          if (op.targetOffset) dragOpts.targetPosition = { x: op.targetOffset.x, y: op.targetOffset.y }
          await srcLoc.dragTo(dstLoc, dragOpts)
        }
      } catch (err) {
        if (err instanceof SmokeError) throw err
        throw wrap(err, { target: op.source + ' → ' + op.target })
      }
      return 'drag ' + describeTarget(op.source, op.sourceIndex) + ' → ' + describeTarget(op.target, op.targetIndex)
    },

    // ── P0-4：系统剪贴板读写（clipboardWrite / clipboardAssert）─────────────────
    async clipboardWrite(op: any): Promise<string> {
      try {
        if (!clipboardPermGranted) {
          const context = typeof page.context === 'function' ? page.context() : null
          if (context && typeof context.grantPermissions === 'function') {
            try { await context.grantPermissions(['clipboard-read', 'clipboard-write']) } catch (_err) { /* Electron/部分环境不支持 grantPermissions，继续尝试 */ }
          }
          clipboardPermGranted = true
        }
        await page.evaluate(async (text: string) => {
          await navigator.clipboard.writeText(text)
        }, op.text)
      } catch (err) {
        throw new SmokeError('clipboard-denied', 'clipboardWrite 写入剪贴板失败: ' + errorMessage(err))
      }
      return 'clipboardWrite (' + op.text.length + ' chars)'
    },

    async clipboardAssert(op: any): Promise<string> {
      let actual: string
      try {
        if (!clipboardPermGranted) {
          const context = typeof page.context === 'function' ? page.context() : null
          if (context && typeof context.grantPermissions === 'function') {
            try { await context.grantPermissions(['clipboard-read', 'clipboard-write']) } catch (_err) { /* ignore */ }
          }
          clipboardPermGranted = true
        }
        actual = await page.evaluate(async () => String(await navigator.clipboard.readText()))
      } catch (err) {
        throw new SmokeError('clipboard-denied', 'clipboardAssert 读取剪贴板失败: ' + errorMessage(err))
      }
      if (op.equals !== undefined && actual !== op.equals) {
        throw new SmokeError('clipboard-mismatch', '剪贴板内容不等于期望值', { expected: op.equals, actual })
      }
      if (op.contains !== undefined && !actual.includes(op.contains)) {
        throw new SmokeError('clipboard-mismatch', '剪贴板内容不包含期望子串: ' + op.contains, { expected: op.contains, actual })
      }
      if (op.regex !== undefined) {
        const matcher = compileUrlPattern(op.regex)
        if (!matcher(actual)) {
          throw new SmokeError('clipboard-mismatch', '剪贴板内容不匹配正则: ' + op.regex, { expected: op.regex, actual })
        }
      }
      return 'clipboardAssert ok (' + actual.length + ' chars)'
    },

    // ── P0-5：浏览器原生弹窗接管（expectDialog）─────────────────────────────────
    async expectDialog(op: any, ctx: any): Promise<string> {
      const timeout = timeoutOf(op.timeout, ctx)
      const action = op.action || 'accept'
      let dialog: any
      let clickPromise: Promise<any> | null = null
      try {
        if (op.target !== undefined) {
          const frame = await resolveFrameHandle(frameSpecOf(op, ctx), timeout)
          const loc = await locatorOf(op.target, op.index, frame)
          // 不能用 Promise.all 等 click：alert/confirm/prompt 阻塞页面事件循环，
          // click 在 dialog.accept/dismiss 之前不会 resolve；先等 dialog 到达并处理，再收口 click。
          const dialogPromise = page.waitForEvent('dialog', { timeout })
          clickPromise = loc.click({ timeout }).catch((err: any) => ({ __clickErr: err }))
          dialog = await dialogPromise
        } else {
          dialog = await page.waitForEvent('dialog', { timeout })
        }
      } catch (err: any) {
        if (err instanceof SmokeError) throw err
        const msg = errorMessage(err)
        if (/Timeout|waiting for event "dialog"/i.test(msg)) {
          throw new SmokeError('dialog-missing', '等待原生弹窗超时（' + timeout + 'ms）', { target: op.target })
        }
        throw wrap(err, { target: op.target })
      }
      const actualType = typeof dialog.type === 'function' ? String(dialog.type()) : ''
      const actualMsg = typeof dialog.message === 'function' ? String(dialog.message()) : ''
      // 无论断言是否通过，先处理弹窗防止页面永久阻塞
      try {
        if (action === 'dismiss') await dialog.dismiss()
        else await dialog.accept(op.promptText !== undefined ? op.promptText : undefined)
      } catch (_err) { /* ignore */ }
      if (clickPromise) {
        const clickRes = await clickPromise
        if (clickRes && clickRes.__clickErr) throw wrap(clickRes.__clickErr, { target: op.target })
      }
      if (op.type !== undefined && actualType !== op.type) {
        throw new SmokeError('dialog-mismatch', '原生弹窗类型不匹配: 期望 ' + op.type + '，实际 ' + actualType, {
          target: op.target, expected: op.type, actual: actualType,
        })
      }
      if (op.contains !== undefined && !actualMsg.includes(op.contains)) {
        throw new SmokeError('dialog-mismatch', '原生弹窗文案不包含期望文本: ' + op.contains + '（实际: ' + actualMsg + '）', {
          target: op.target, expected: op.contains, actual: actualMsg,
        })
      }
      return 'expectDialog [' + actualType + '] ' + action + ' "' + actualMsg.slice(0, 40) + '"'
    },

    // ── P0-6：SSE / WebSocket 流式捕获与断言（streamCapture / streamAssert）──────
    async streamCapture(op: any): Promise<string> {
      const kind: 'sse' | 'ws' | 'all' = op.kind || 'all'
      streamCaptureRules.push({ urlPattern: op.urlPattern, kind })
      return 'streamCapture ' + kind + (op.urlPattern ? ' ' + op.urlPattern : ' *')
    },

    async streamAssert(op: any, ctx: any): Promise<string> {
      const timeout = timeoutOf(op.timeout, ctx)
      const kind: 'sse' | 'ws' | 'all' = op.kind || 'all'
      const matcher = compileUrlPattern(op.urlPattern)
      const deadline = Date.now() + timeout

      const subsetMatch = (expected: any, actual: any): boolean => {
        if (expected === actual) return true
        if (!expected || typeof expected !== 'object' || !actual || typeof actual !== 'object') return false
        for (const k of Object.keys(expected)) {
          if (!Object.prototype.hasOwnProperty.call(actual, k)) return false
          if (!subsetMatch(expected[k], actual[k])) return false
        }
        return true
      }

      const checkStream = (entry: any): { ok: boolean; reason?: string; detail?: string } => {
        if (op.done === true && !entry.closed) {
          return { ok: false, reason: 'stream-timeout', detail: '流尚未结束（done: true 未满足）' }
        }
        if (op.minEvents !== undefined && entry.events.length < op.minEvents) {
          return { ok: false, reason: entry.closed ? 'stream-mismatch' : 'stream-timeout', detail: '事件数不足: 期望 ≥' + op.minEvents + '，实际 ' + entry.events.length }
        }
        if (op.contains !== undefined) {
          const joined = entry.events.join('\n')
          if (!joined.includes(op.contains)) {
            return { ok: false, reason: entry.closed ? 'stream-mismatch' : 'stream-timeout', detail: '流内容不包含期望文本: ' + op.contains }
          }
        }
        if (op.json !== undefined) {
          const matchedJson = entry.events.some((raw: string) => {
            try { return subsetMatch(op.json, JSON.parse(raw)) } catch (_err) { return false }
          })
          if (!matchedJson) {
            return { ok: false, reason: entry.closed ? 'stream-mismatch' : 'stream-timeout', detail: '流事件中未找到匹配 JSON 子集的帧' }
          }
        }
        return { ok: true }
      }

      let lastFail: { reason: string; detail: string; matched?: any } | null = null
      for (;;) {
        const matched = streamEntries.filter((e) => (kind === 'all' || e.kind === kind) && matcher(e.url))
        if (matched.length > 0) {
          for (const entry of matched) {
            const res = checkStream(entry)
            if (res.ok) {
              return 'streamAssert ok [' + entry.kind + '] ' + redactUrl(entry.url) + ' (' + entry.events.length + ' events' + (entry.closed ? ', closed' : '') + ')'
            }
            lastFail = { reason: res.reason || 'stream-mismatch', detail: res.detail || '流断言未通过', matched: entry }
          }
        }
        if (Date.now() >= deadline) {
          if (!matched.length) {
            throw new SmokeError('stream-missing', '未捕获到匹配的 ' + kind + ' 流: ' + op.urlPattern, {
              target: op.urlPattern,
              expected: { urlPattern: op.urlPattern, kind },
              actual: streamEntries.map((e) => ({ kind: e.kind, url: redactUrl(e.url), events: e.events.length, closed: e.closed })),
            })
          }
          const fail = lastFail || { reason: 'stream-timeout', detail: '流断言超时' }
          throw new SmokeError(fail.reason, fail.detail + ' (' + op.urlPattern + ')', {
            target: op.urlPattern,
            expected: { contains: op.contains, json: op.json, done: op.done, minEvents: op.minEvents },
            actual: fail.matched ? { kind: fail.matched.kind, url: redactUrl(fail.matched.url), eventsCount: fail.matched.events.length, closed: fail.matched.closed, sample: fail.matched.events.slice(-5) } : null,
          })
        }
        await delay(50)
      }
    },

    async screenshotTo(absPath: string, options: any = {}): Promise<string> {
      const injectScrollbars = options && options.showScrollbars === true
      try {
        fs.mkdirSync(path.dirname(absPath), { recursive: true })
        // 截图前稳定化：等字体 / 有限动画过渡结束、复位 overflow:hidden 容器被程序性滚走的位移；
        // 再以 animations:'disabled'（有限动画快进到终态）+ caret:'hide' 截，避免半透明 / 错位画面。
        await settleForScreenshot(page)
        if (injectScrollbars) {
          try {
            await page.evaluate(() => {
              if (!document.getElementById('__fast_smoke_scrollbar_style__')) {
                const s = document.createElement('style')
                s.id = '__fast_smoke_scrollbar_style__'
                s.textContent = '::-webkit-scrollbar{width:12px;height:12px}::-webkit-scrollbar-thumb{background:#8a8f98;border-radius:6px}::-webkit-scrollbar-track{background:transparent}'
                ;(document.head || document.documentElement).appendChild(s)
              }
            })
          } catch (_err) { /* 注入失败不拦截图 */ }
        }
        const shotOptions: any = { path: absPath, animations: 'disabled', caret: 'hide' }
        // frame 作用域（V3 R1，screenshot op 专用路径）：截 iframe 元素本身（ElementHandle.screenshot）
        if (options.frame !== undefined && options.frame !== 'main') {
          const frame = await resolveFrameHandle(options.frame, C.DEFAULT_WAIT_TIMEOUT_MS)
          const element = await frame.frameElement()
          await element.screenshot(shotOptions)
          return absPath
        }
        await page.screenshot({ ...shotOptions, fullPage: !!options.fullPage })
      } catch (err) {
        throw wrap(err)
      } finally {
        if (injectScrollbars) {
          try {
            await page.evaluate(() => {
              const el = document.getElementById('__fast_smoke_scrollbar_style__')
              if (el && el.parentNode) el.parentNode.removeChild(el)
            })
          } catch (_err) { /* ignore */ }
        }
      }
      return absPath
    },

    async diagnostics(opts: any = {}): Promise<any> {
      let url: string | null = null
      try {
        url = redactUrl(page.url())
      } catch (_err) {
        url = null
      }
      let dom: any = { readyState: null, visibleSummary: [], visibleCount: 0 }
      try {
        dom = await page.evaluate(collectDomSummary, C.VISIBLE_SUMMARY_LIMIT)
      } catch (_err) {
        dom = { readyState: null, visibleSummary: [], visibleCount: 0 }
      }
      // frames[]（V3 R12）：每个 frame 的 URL / 可见性 / 可见元素摘要 / 目标命中情况。
      // 跑在失败 / stalled 诊断路径上：单 frame 采集失败不掩盖主错误，兜底超时防 detach frame 拖死诊断。
      const targetSelector: string | null = opts && typeof opts.target === 'string'
        ? (() => {
            try { return parseTargetSelector(opts.target).selector } catch (_err) { return null }
          })()
        : null
      const withTimeout = (promise: Promise<any>, fallback: any): Promise<any> => {
        return Promise.race([
          promise,
          new Promise((resolve) => setTimeout(() => resolve(fallback), C.DIAGNOSTICS_FRAME_TIMEOUT_MS)),
        ]).catch(() => fallback)
      }
      const frames: any[] = []
      const mainFrame = typeof page.mainFrame === 'function' ? page.mainFrame() : null
      for (const descriptor of frameDescriptors()) {
        const frame = descriptor.frame
        const emptyDom = { visibleCount: 0, visibleSummary: [] }
        const frameDom = await withTimeout(frame.evaluate(collectDomSummary, C.FRAME_SUMMARY_LIMIT), emptyDom)
        const isMain = mainFrame ? frame === mainFrame : false
        // 主 frame 就是页面本身（没有宿主 iframe 元素），可见性恒真；子 frame 取宿主元素包围盒
        let visible = isMain
        if (!isMain) {
          try {
            const element = await withTimeout(Promise.resolve(frame.frameElement()), null)
            const box = element ? await element.boundingBox() : null
            visible = !!(box && box.width > 0 && box.height > 0)
          } catch (_err) { /* detach / 无宿主元素按不可见 */ }
        }
        let targetMatched: boolean | null = null
        if (targetSelector) {
          try {
            const count = await withTimeout(Promise.resolve(frame.locator(targetSelector).count()), 0)
            targetMatched = count > 0
          } catch (_err) { targetMatched = null }
        }
        frames.push({
          url: descriptor.url ? redactUrl(descriptor.url) : '',
          name: descriptor.name || '',
          main: isMain,
          visible,
          visibleCount: frameDom.visibleCount || 0,
          visibleSummary: frameDom.visibleSummary || [],
          ...(targetMatched !== null ? { targetMatched } : {}),
        })
      }
      return {
        url,
        readyState: dom.readyState,
        requestsTail: recentRequests(requests, C.REQUEST_TAIL_LIMIT),
        inFlight: requests.some((entry) => !entry.finished),
        visibleCount: dom.visibleCount || 0,
        visibleSummary: dom.visibleSummary || [],
        consoleErrors: consoleErrors.slice(),
        frames,
      }
    },

    getNetworkSummary(): any {
      return summarizeNetwork(requests)
    },

    getConsoleErrors(): any[] {
      return consoleErrors.slice()
    },

    /** 当前页面 URL（步骤库自动变量 ${pageUrl} 取值用；可选能力，不在 EXECUTOR_METHODS 必需清单里）。 */
    async currentUrl(): Promise<string | null> {
      try { return page.url() } catch (_err) { return null }
    },

    dispose(): void {
      for (const item of managedPages) {
        detachPageListeners(item.page)
        if (item.page !== mainPage) {
          try { Promise.resolve(item.page.close()).catch(() => {}) } catch (_err) { /* ignore */ }
        }
      }
      managedPages.length = 1
      page = mainPage
    },
  }

  return executor
}

export {
  chromium,
  _electron,
  ensureSelectorEngines,
  buildTextSelectorEngineSource,
  buildKeyCombo,
  createPlaywrightExecutor,
}
export type { PlaywrightExecutorArgs }
