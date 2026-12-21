/**
 * 执行内核实现 #1：Playwright（playwright-core，钉精确版本）。2026-12-21 BC8 迁 TS（行为零变化）。
 * 职责边界：
 * - 注册 text= / text*= 的自定义选择器引擎（selectors.register）：匹配纯函数来自 lib/textSelector.cjs，
 *   只在页面里做「收集候选 → 纯函数选最小可见元素」，不绕过 Playwright 的 strict / auto-wait / actionability。
 * - 把每个 op 映射成 locator / page API，抛 SmokeError（错误分类经 errors.classifyPlaywrightError）。
 * - 挂网络捕获（request/response/requestfailed）与 console error / pageerror 监听；
 *   上报的 URL 一律经 lib/network.redactUrl 打码 query 值。
 * - 诊断探查 diagnostics()：URL / readyState / 请求尾部 / in-flight / 可见元素摘要。
 * 浏览器 / Electron 进程的启动归适配器（defineAdapter.launch），这里只接收已连的 page。
 */

import fs from 'node:fs'
import path from 'node:path'
import { chromium, _electron, selectors } from 'playwright-core'
import { SmokeError, classifyPlaywrightError } from '../errors.cjs'
import { normalizeText, matchesText, pickMinimalMatches } from '../lib/textSelector.cjs'
import { parseTargetSelector, TEXT_ENGINE, TEXT_CONTAINS_ENGINE } from '../lib/targetSelector.cjs'
import { buildEvaluateExpression } from '../lib/vars.cjs'
import { redactUrl, redactText, summarizeNetwork, countMatchedRequests, recentRequests, parseUrlPattern } from '../lib/network.cjs'
import { resolveGotoUrl } from '../lib/navigation.cjs'
import { describeValue } from '../report.cjs'
import C from '../constants.cjs'

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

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
}

/**
 * 创建 Playwright 执行器。
 */
function createPlaywrightExecutor({ page, baseUrl, onEvent }: PlaywrightExecutorArgs = {}): any {
  if (!page || typeof page.locator !== 'function') throw new Error('createPlaywrightExecutor: 缺少 Playwright page')
  const emit = (payload: any): void => {
    if (typeof onEvent === 'function') onEvent(payload)
  }

  /** 捕获的请求条目：{ url, method, status, ts, finishedAt, finished }；status null = 尚无响应。 */
  const requests: any[] = []
  const requestMap = new WeakMap<object, any>()
  const consoleErrors: any[] = []
  /** mock 路由表：urlPattern 原串 → [{ matcher, handler, action }]（可叠加、可按 pattern 清除）。 */
  const mockRoutes = new Map<string, any[]>()

  const onRequest = (request: any): void => {
    const entry = { url: request.url(), method: request.method(), status: null, ts: Date.now(), finishedAt: null, finished: false }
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
  }
  const onRequestFailed = (request: any): void => {
    const entry = requestMap.get(request)
    if (!entry) return
    entry.status = 0
    entry.finished = true
    entry.finishedAt = Date.now()
    emit({ type: 'request', url: redactUrl(entry.url), method: entry.method, status: 0 })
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

  const locatorOf = (target: unknown, index: unknown): any => {
    const parsed = parseTargetSelector(target)
    const base = page.locator(parsed.selector)
    return index === undefined ? base : base.nth(index)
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
      const options: any = { timeout: timeoutOf(op.waitTimeout, ctx) }
      if (op.button) options.button = op.button
      if (op.double) options.clickCount = 2
      if (op.offset) options.position = { x: op.offset.x, y: op.offset.y }
      try {
        await locatorOf(op.target, op.index).click(options)
      } catch (err) {
        throw wrap(err, { target: op.target })
      }
      return 'click ' + describeTarget(op.target, op.index)
    },

    async move(op: any, ctx: any): Promise<string> {
      if (op.target !== undefined) {
        try {
          await locatorOf(op.target, op.index).hover({ timeout: timeoutOf(op.waitTimeout, ctx) })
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
      const timeout = timeoutOf(op.waitTimeout, ctx)
      try {
        const locator = locatorOf(op.target, op.index)
        let value = op.value
        if (op.clear === false) {
          const current = await locator.inputValue({ timeout })
          value = current + value
        }
        await locator.fill(value, { timeout })
        if (op.pressEnter) await locator.press('Enter', { timeout })
      } catch (err) {
        throw wrap(err, { target: op.target })
      }
      return 'input ' + describeTarget(op.target, op.index)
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
      const optionSelector = op.optionTarget || '[role="option"]'
      const wanted = normalizeText(op.label)
      const deadline = Date.now() + timeout
      try {
        await locatorOf(op.target, op.index).click({ timeout })
        for (;;) {
          const visibleMatches: number[] = await page.locator(optionSelector).evaluateAll((els: any[], label: string) => {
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
            await page.locator(optionSelector).nth(visibleMatches[0]).click({ timeout: remaining })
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
      const base = ctx && ctx.cwd ? ctx.cwd : process.cwd()
      const files: string[] = op.files.map((file: string) => (path.isAbsolute(file) ? file : path.resolve(base, file)))
      for (const file of files) {
        if (!fs.existsSync(file)) {
          throw new SmokeError('upload-file-missing', 'upload 文件不存在: ' + file + '（相对 cwd: ' + base + '）', { target: op.target })
        }
      }
      try {
        // Playwright 原生 filechooser：点 target 弹出文件选择器 → setFiles 灌入真实文件
        // （不走 DataTransfer 伪造；页面 change/files 处理与用户选文件一致）。
        const [chooser]: any[] = await Promise.all([
          page.waitForEvent('filechooser', { timeout }),
          locatorOf(op.target, op.index).click({ timeout }),
        ])
        await chooser.setFiles(files)
      } catch (err) {
        throw wrap(err, { target: op.target })
      }
      return 'upload ' + files.length + ' file(s) → ' + describeTarget(op.target, op.index)
    },

    async scroll(op: any, ctx: any): Promise<string> {
      try {
        const locator = locatorOf(op.target, op.index)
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
      try {
        await locatorOf(op.target, op.index).waitFor({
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
      const deadline = Date.now() + timeout
      try {
        const locator = locatorOf(op.target, op.index)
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

    async assert(op: any): Promise<string> {
      let info: any
      try {
        info = await locatorOf(op.target, op.index).evaluateAll((els: any[]) => {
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

    async evaluate(op: any): Promise<{ detail: string; value: any }> {
      let expression: string
      try {
        expression = buildEvaluateExpression(op.js)
      } catch (err: any) {
        throw new SmokeError('page-error', err && err.message ? err.message : String(err))
      }
      try {
        const value = await page.evaluate(expression)
        return { detail: 'evaluate → ' + describeValue(value, C.EVALUATE_DETAIL_LIMIT), value }
      } catch (err) {
        throw wrap(err, { target: 'evaluate' })
      }
    },

    async request(op: any, ctx: any): Promise<string> {
      const timeout = timeoutOf(op.timeout, ctx)
      const atLeast = op.atLeast === undefined ? 1 : op.atLeast
      const spec = { urlPattern: op.urlPattern, method: op.method, status: op.status }
      const deadline = Date.now() + timeout
      try {
        for (;;) {
          const matched = countMatchedRequests(requests, spec)
          if (matched >= atLeast) return 'request ' + op.urlPattern + ' matched ' + matched
          if (Date.now() >= deadline) {
            throw new SmokeError(
              'request-missing',
              'request 等待超时（timeout=' + timeout + 'ms）: pattern=' + op.urlPattern + ' 期望 ≥' + atLeast + ' 条命中，实际命中 ' + matched + ' 条',
              {
                target: op.urlPattern,
                expected: { urlPattern: op.urlPattern, method: op.method === undefined ? null : op.method, status: op.status === undefined ? null : op.status, atLeast },
                actual: { matched, total: requests.length, requestsTail: recentRequests(requests, C.REQUEST_MISSING_TAIL_LIMIT) },
              },
            )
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
        return 'mock clear ' + pattern
      }
      let body: any = ''
      let contentType = 'text/plain; charset=utf-8'
      const status = op.status === undefined ? 200 : op.status
      if (op.action === 'fulfill') {
        if (op.bodyFile !== undefined) {
          const base = ctx && ctx.cwd ? ctx.cwd : process.cwd()
          const abs = path.isAbsolute(op.bodyFile) ? op.bodyFile : path.resolve(base, op.bodyFile)
          try {
            body = fs.readFileSync(abs)
          } catch (err: any) {
            throw new SmokeError('page-error', 'mock bodyFile 读取失败: ' + op.bodyFile + ' (' + (err && err.message ? err.message : err) + ')')
          }
          const ext = path.extname(abs).toLowerCase()
          if (ext === '.json') contentType = 'application/json; charset=utf-8'
          else if (ext === '.html' || ext === '.htm') contentType = 'text/html; charset=utf-8'
          else if (ext === '.txt' || ext === '.md') contentType = 'text/plain; charset=utf-8'
          else contentType = 'application/octet-stream'
        } else if (op.json !== undefined) {
          body = JSON.stringify(op.json)
          contentType = 'application/json; charset=utf-8'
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
      const action = op.action
      const handler = async (route: any): Promise<void> => {
        try {
          if (action === 'abort') await route.abort()
          else await route.fulfill({ status, body, contentType })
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

    async inspectTarget(op: any): Promise<{ total: number; matched: number; visible: number }> {
      const parsed = parseTargetSelector(op.target)
      const base = page.locator(parsed.selector)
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
      let inFlight = 0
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
        await page.screenshot({ path: absPath, fullPage: !!options.fullPage })
      } catch (err) {
        throw wrap(err)
      }
      return absPath
    },

    async diagnostics(): Promise<any> {
      let url: string | null = null
      try {
        url = redactUrl(page.url())
      } catch (_err) {
        url = null
      }
      let dom: any = { readyState: null, visibleSummary: [], visibleCount: 0 }
      try {
        dom = await page.evaluate((limit: number) => {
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
        }, C.VISIBLE_SUMMARY_LIMIT)
      } catch (_err) {
        dom = { readyState: null, visibleSummary: [], visibleCount: 0 }
      }
      return {
        url,
        readyState: dom.readyState,
        requestsTail: recentRequests(requests, C.REQUEST_TAIL_LIMIT),
        inFlight: requests.some((entry) => !entry.finished),
        visibleCount: dom.visibleCount || 0,
        visibleSummary: dom.visibleSummary || [],
        consoleErrors: consoleErrors.slice(),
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
