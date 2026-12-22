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
import { evaluateOrder, evaluateForbid, evaluateRequestCount, evaluateParamDep, describeSequence } from '../netassert/order.cjs'
import { evaluateApiAssert, maskHeaders, bodySizeFlags, isTextualContentType, trafficDirFor, writeTrafficExchange, urlMatches } from '../netassert/traffic.cjs'
import { flowUsesTrafficCapture, collectImplicitCaptureRules } from '../netassert/flowScan.cjs'

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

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

/**
 * 创建 Playwright 执行器。
 */
function createPlaywrightExecutor({ page, baseUrl, onEvent, flow, flowOutDir, runIndex = 0 }: PlaywrightExecutorArgs = {}): any {
  if (!page || typeof page.locator !== 'function') throw new Error('createPlaywrightExecutor: 缺少 Playwright page')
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
  page.on('request', onRequest)
  page.on('response', onResponse)
  page.on('requestfailed', onRequestFailed)
  page.on('console', onConsole)
  page.on('pageerror', onPageError)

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

  /** input / type 共用实现：mode='fill' 整段 fill；mode='type' 逐字 pressSequentially（每字触发 keydown/input）。 */
  const doInputOp = async (op: any, ctx: any, mode: 'fill' | 'type', perCharDelay: number): Promise<void> => {
    const timeout = timeoutOf(op.waitTimeout, ctx)
    const frame = await resolveFrameHandle(frameSpecOf(op, ctx), frameTimeoutOf(op, ctx))
    try {
      const locator = await locatorOf(op.target, op.index, frame)
      if (mode === 'type') {
        if (op.clear === false) {
          await locator.focus({ timeout })
          try {
            await locator.evaluate((el: any) => {
              try {
                if (el && typeof el.setSelectionRange === 'function' && typeof el.value === 'string') {
                  el.setSelectionRange(el.value.length, el.value.length)
                }
              } catch (_err) { /* 非文本输入控件忽略 */ }
            })
          } catch (_err) { /* focus/evaluate 失败按默认光标位置输入 */ }
        } else {
          const current = await locator.inputValue({ timeout })
          if (current) await locator.fill('', { timeout })
        }
        const text = String(op.value)
        if (text.length > 0) await locator.pressSequentially(text, { delay: perCharDelay })
      } else {
        let value = op.value
        if (op.clear === false) {
          const current = await locator.inputValue({ timeout })
          value = current + value
        }
        await locator.fill(value, { timeout })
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
        await page.goto(url, { waitUntil: 'load', timeout: timeoutOf(op.waitTimeout, ctx) })
      } catch (err) {
        throw wrap(err, { target: url, timeoutKind: 'page-error' })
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
        const abs = path.isAbsolute(file) ? file : path.resolve(base, file)
        let body: any
        try {
          body = fs.readFileSync(abs)
        } catch (err: any) {
          throw new SmokeError('page-error', 'mock bodyFile 读取失败: ' + file + ' (' + (err && err.message ? err.message : err) + ')')
        }
        const ext = path.extname(abs).toLowerCase()
        let contentType = 'application/octet-stream'
        if (ext === '.json') contentType = 'application/json; charset=utf-8'
        else if (ext === '.html' || ext === '.htm') contentType = 'text/html; charset=utf-8'
        else if (ext === '.txt' || ext === '.md') contentType = 'text/plain; charset=utf-8'
        const item = { body, contentType }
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
          const plan = planMockResponse(op, hitIndex)
          hitIndex += 1
          record.hits = hitIndex
          const req = typeof route.request === 'function' ? route.request() : null
          const entry = req ? requestMap.get(req) : null
          if (entry) { entry.mockHit = true; entry.mockPattern = pattern }
          if (plan.delayMs > 0) await delay(plan.delayMs)
          if (plan.action === 'abort') {
            await route.abort()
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
          const result = evaluateOrder(requests, { urls: op.urls, strict: op.strict === true, frameUrl })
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
        })),
        mocks: mockHistory.map((record: any) => ({ ...record })),
      }
    },

    /** 流量捕获素材（live / 诊断 / 后续契约文档用）。 */
    getTrafficExchanges(): any[] {
      return trafficExchanges.slice()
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

    async screenshotTo(absPath: string, options: any = {}): Promise<string> {
      try {
        fs.mkdirSync(path.dirname(absPath), { recursive: true })
        // 截图前稳定化：等字体 / 有限动画过渡结束、复位 overflow:hidden 容器被程序性滚走的位移；
        // 再以 animations:'disabled'（有限动画快进到终态）+ caret:'hide' 截，避免半透明 / 错位画面。
        await settleForScreenshot(page)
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
      const detach = (event: string, handler: any): void => {
        try {
          if (typeof page.off === 'function') page.off(event, handler)
          else if (typeof page.removeListener === 'function') page.removeListener(event, handler)
        } catch (_err) { /* 页面已关闭时忽略 */ }
      }
      detach('request', onRequest)
      detach('response', onResponse)
      detach('requestfailed', onRequestFailed)
      detach('console', onConsole)
      detach('pageerror', onPageError)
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
