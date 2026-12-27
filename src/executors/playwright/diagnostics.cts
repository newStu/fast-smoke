/**
 * playwright 执行器 · 诊断探查（架构治理方案 F1，自 playwright.cts 拆出）。
 * 职责边界：
 * - 截图稳定化 settleForScreenshot（字体 / 有限动画 / 滚动复位）+ screenshotTo
 *   （含 P0-7 滚动条显形注入与 V3 R1 frame 元素截图路径）；
 * - 可见 DOM 摘要 collectDomSummary（page / frame evaluate 直传，主 frame 与子 frame 同一语义）；
 * - diagnostics() 探查包（stalled / 失败诊断用）：URL / readyState / 请求尾部 / in-flight /
 *   可见元素摘要 / consoleErrors / frames[]（V3 R12）；
 * - progressProbe：DOM mutation 计数探针（stalled 检测与 transition quietMs 共用）。
 */

import fs from 'node:fs'
import path from 'node:path'
import { parseTargetSelector } from '../../lib/targetSelector.cjs'
import { redactUrl, recentRequests } from '../../lib/network.cjs'
import C from '../../constants.cjs'
import type { Page } from 'playwright-core'
import type { DiagnosticsSnapshot, ProgressProbeResult, DiagnosticsFrame, ConsoleErrorEntry, SmokeExecutor } from '../../types/internal.cjs'
import type { ExecutorRuntime } from './shared.cjs'
import { wrap, frameDescriptors, resolveFrameHandle } from './shared.cjs'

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
async function settleForScreenshot(page: Page): Promise<void> {
  try {
    await page.evaluate(async (timeoutMs: number) => {
      try {
        const fonts = document.fonts
        if (fonts && fonts.ready) await Promise.race([fonts.ready, new Promise((r) => setTimeout(r, 500))])
      } catch (_e) { /* 字体等待失败不拦截图 */ }
      const deadline = performance.now() + timeoutMs
      const isInfinite = (animation: Animation): boolean => {
        try {
          const timing = animation.effect && animation.effect.getTiming ? animation.effect.getTiming() : null
          return !!(timing && (timing.iterations === Infinity || timing.duration === Infinity))
        } catch (_e) { return false }
      }
      while (performance.now() < deadline) {
        const running = typeof document.getAnimations === 'function'
          ? document.getAnimations().filter((animation) => animation.playState === 'running' && !isInfinite(animation))
          : []
        if (!running.length) break
        await new Promise((r) => setTimeout(r, 30))
      }
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      const resetScroll = (el: Element | null): void => {
        if (!el || (!el.scrollLeft && !el.scrollTop)) return
        let cs: CSSStyleDeclaration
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
function collectDomSummary(limit: number): { readyState: string; visibleSummary: string[]; visibleCount: number } {
  const isVisible = (el: Element) => {
    const rect = el.getBoundingClientRect()
    if (!(rect.width > 0 && rect.height > 0)) return false
    const style = getComputedStyle(el)
    return !!style && style.visibility !== 'hidden' && style.visibility !== 'collapse'
  }
  const norm = (v: unknown) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim()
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
    const hasDirectText = Array.from(el.childNodes).some((node: Node) => node.nodeType === 3 && String(node.nodeValue || '').trim())
    if (!interactive && !hasDirectText) continue
    let desc = tag
    if (el.id) desc += '#' + el.id
    const cls = typeof el.className === 'string' ? el.className.trim() : ''
    if (cls) desc += '.' + cls.split(/\s+/).slice(0, 2).join('.')
    let text = norm((el as HTMLElement).innerText || '')
    if (!text && tag === 'input') text = norm(el.getAttribute('placeholder') || (el as HTMLInputElement).value || '')
    if (text) desc += ' "' + text.slice(0, 40) + '"'
    summary.push(desc)
  }
  return { readyState: document.readyState, visibleSummary: summary, visibleCount }
}

export function diagnosticsMethods(rt: ExecutorRuntime): Pick<SmokeExecutor, 'screenshotTo' | 'diagnostics' | 'progressProbe'> {
  return {
    async screenshotTo(absPath: string, options: { fullPage?: boolean; frame?: unknown; showScrollbars?: boolean } = {}): Promise<string> {
      const page = rt.page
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
        const shotOptions: { path: string; animations: 'disabled'; caret: 'hide' } = { path: absPath, animations: 'disabled', caret: 'hide' }
        // frame 作用域（V3 R1，screenshot op 专用路径）：截 iframe 元素本身（ElementHandle.screenshot）
        if (options.frame !== undefined && options.frame !== 'main') {
          const frame = await resolveFrameHandle(rt, options.frame, C.DEFAULT_WAIT_TIMEOUT_MS)
          const element = await frame!.frameElement()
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

    async diagnostics(opts: { target?: unknown } = {}): Promise<DiagnosticsSnapshot> {
      const page = rt.page
      let url: string | null = null
      try {
        url = redactUrl(page.url())
      } catch (_err) {
        url = null
      }
      let dom: { readyState: string | null; visibleSummary: string[]; visibleCount: number } = { readyState: null, visibleSummary: [], visibleCount: 0 }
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
      const withTimeout = <T,>(promise: Promise<T>, fallback: T): Promise<T> => {
        return Promise.race<T>([
          promise,
          new Promise<T>((resolve) => setTimeout(() => resolve(fallback), C.DIAGNOSTICS_FRAME_TIMEOUT_MS)),
        ]).catch(() => fallback)
      }
      const frames: DiagnosticsFrame[] = []
      const mainFrame = page.mainFrame()
      for (const descriptor of frameDescriptors(rt)) {
        const frame = descriptor.frame
        const emptyDom: { readyState: string; visibleSummary: string[]; visibleCount: number } = { readyState: '', visibleSummary: [], visibleCount: 0 }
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
        requestsTail: recentRequests(rt.requests, C.REQUEST_TAIL_LIMIT),
        inFlight: rt.requests.some((entry) => !entry.finished),
        visibleCount: dom.visibleCount || 0,
        visibleSummary: dom.visibleSummary || [],
        consoleErrors: rt.consoleErrors.slice(),
        frames,
      }
    },

    async progressProbe(): Promise<{ url: string | null; mutations: number; readyState: string | null }> {
      try {
        return await rt.page.evaluate(() => {
          // 页面全局扩展（stalled / quietMs 共用的 mutation 计数器）——window 窄断言
          const w = window as unknown as { __smokeDomMutationState?: { count: number } }
          if (!w.__smokeDomMutationState) {
            const state: { count: number } = { count: 0 }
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
            w.__smokeDomMutationState = state
          }
          return {
            url: location.href,
            mutations: w.__smokeDomMutationState!.count,
            readyState: document.readyState,
          }
        })
      } catch (_err) {
        return { url: null, mutations: 0, readyState: null }
      }
    },
  }
}
