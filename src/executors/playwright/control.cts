/**
 * playwright 执行器 · 导航与环境控制 op 组（架构治理方案 F1，自 playwright.cts 拆出）。
 * 职责边界：
 * - goto：URL 解析（lib/navigation）→ 节流 / perf init 落定等待 → 导航 → perf 采集收口
 *   （collectPerfAfterGoto 在 perfBridge，超预算按功能失败判到本步）；
 * - 假时钟（V4 F3）：透出 Playwright page.clock（install / fastForward / runFor / pauseAt / resume）；
 * - addInitScript（V4 F4）：导航前主世界注入，goto 刷新不丢；js 内联 / file 相对 cwd 二选一；
 * - dry-run 定位探查 inspectTarget（三分判据：frame 解析失败返回 0 matches）；
 * - tracing / viewport / currentUrl（步骤库自动变量 ${pageUrl} 取值）。
 */

import fs from 'node:fs'
import path from 'node:path'
import { SmokeError } from '../../errors.cjs'
import { resolveGotoUrl } from '../../lib/navigation.cjs'
import { parseTargetSelector } from '../../lib/targetSelector.cjs'
import { redactUrl } from '../../lib/network.cjs'
import type { Frame } from 'playwright-core'
import type { GotoStep, ClockInstallStep, ClockFastForwardStep, ClockRunForStep, ClockPauseAtStep, AddInitScriptStep, TargetedStepFields, TargetInspectResult, SetViewportStep, StepContext } from '../../types/internal.cjs'
import type { ExecutorRuntime } from './shared.cjs'
import type { SmokeExecutor, ClockLike } from '../../types/internal.cjs'
import { errorMessage, timeoutOf, wrap, frameSpecOf, frameTimeoutOf, resolveFrameHandle, locatorOf } from './shared.cjs'
import { collectPerfAfterGoto } from './perfBridge.cjs'

/** 假时钟面收口：page.clock 不存在时抛 page-error（需要 playwright-core ≥ 1.45 且页面为 Chromium）。 */
function clockApiOf(rt: ExecutorRuntime): ClockLike {
  const clock = (rt.page as unknown as { clock?: ClockLike }).clock
  if (!clock || typeof clock.install !== 'function') {
    throw new SmokeError('page-error', '当前环境不支持 page.clock（需要 playwright-core ≥ 1.45 且页面为 Chromium）')
  }
  return clock
}

export function controlMethods(rt: ExecutorRuntime): Pick<SmokeExecutor, 'goto' | 'clockApi' | 'clockInstall' | 'clockFastForward' | 'clockRunFor' | 'clockPauseAt' | 'clockResume' | 'addInitScript' | 'inspectTarget' | 'startTracing' | 'stopTracing' | 'setViewport' | 'currentUrl'> {
  return {
    async goto(op: GotoStep, ctx: StepContext): Promise<string> {
      const url = resolveGotoUrl(op, {
        flowBaseUrl: ctx && ctx.flowBaseUrl,
        launchBaseUrl: rt.baseUrl,
        adapterBaseUrl: ctx && ctx.adapterBaseUrl,
      })
      if (!url) {
        throw new SmokeError('invalid-url', 'goto 无法解析 URL：' + (op.url !== undefined ? op.url : op.path) + '（缺少 baseUrl？）')
      }
      try {
        if (rt.throttleReady) {
          await rt.throttleReady
          if (rt.throttleError) {
            throw new SmokeError('throttle-failed', '节流仿真应用失败：' + errorMessage(rt.throttleError), { target: url })
          }
        }
        if (rt.perfInitReady) await rt.perfInitReady
        await rt.page.goto(url, { waitUntil: 'load', timeout: timeoutOf(op.waitTimeout, ctx) })
      } catch (err) {
        throw wrap(err, { target: url, timeoutKind: 'page-error' })
      }
      // perf 采集（perf 方案 F1/F2）：goto（load）完成后 page.evaluate 采一次（在 perfBridge）。
      await collectPerfAfterGoto(rt, url, ctx)
      return 'goto ' + redactUrl(url)
    },

    // ── 假时钟（V4 F3）：透出 Playwright page.clock ────────────────────────────
    // 被控对象：Date / Temporal.Now / setTimeout / setInterval / requestAnimationFrame / performance。
    // install 经 init-script 机制跨导航持续生效（实测）；sleep op 恒为真实时间（driver 侧等待）。

    clockApi(): ClockLike {
      return clockApiOf(rt)
    },

    async clockInstall(op: ClockInstallStep): Promise<string> {
      const options: { time?: number | string } = {}
      if (op.time !== undefined) options.time = op.time
      await clockApiOf(rt).install(options)
      return 'clockInstall' + (op.time !== undefined ? ' time=' + op.time : '')
    },

    async clockFastForward(op: ClockFastForwardStep): Promise<string> {
      // fastForward 语义：跳时间窗、到期定时器最多触发一次（setInterval 一次调用只走一拍）
      await clockApiOf(rt).fastForward(op.ms)
      return 'clockFastForward ' + op.ms + 'ms'
    },

    async clockRunFor(op: ClockRunForStep): Promise<string> {
      // runFor 语义：按真实耗时推进、过程中回调照常触发（轮询一拍一拍断言用这个）
      await clockApiOf(rt).runFor(op.ms)
      return 'clockRunFor ' + op.ms + 'ms'
    },

    async clockPauseAt(op: ClockPauseAtStep): Promise<string> {
      await clockApiOf(rt).pauseAt(op.time)
      return 'clockPauseAt ' + op.time
    },

    async clockResume(): Promise<string> {
      await clockApiOf(rt).resume()
      return 'clockResume'
    },

    /** addInitScript（V4 F4）：导航前主世界注入（page.addInitScript），goto 刷新不丢；js 内联 / file 相对 cwd 二选一。 */
    async addInitScript(op: AddInitScriptStep, ctx: StepContext): Promise<string> {
      let source: string
      if (op.js !== undefined) {
        source = String(op.js)
      } else {
        const base = ctx && ctx.cwd ? ctx.cwd : process.cwd()
        const abs = path.isAbsolute(String(op.file)) ? String(op.file) : path.resolve(base, String(op.file))
        try {
          source = fs.readFileSync(abs, 'utf8')
        } catch (err: unknown) {
          const e = err as { message?: string }
          throw new SmokeError('page-error', 'addInitScript 脚本文件读取失败: ' + op.file + ' (' + (e && e.message ? e.message : String(err)) + ')')
        }
      }
      await rt.page.addInitScript(source)
      return 'addInitScript ' + (op.js !== undefined ? '(inline ' + source.length + ' chars)' : String(op.file))
    },

    async inspectTarget(op: TargetedStepFields, ctx?: StepContext): Promise<TargetInspectResult> {
      // dry-run 用（dryRunDispatch）：frame 解析失败返回 0 matches，交给三分判据走 pending / suspect
      let frame: Frame | null = null
      try {
        frame = await resolveFrameHandle(rt, frameSpecOf(op, ctx), frameTimeoutOf(op, ctx))
      } catch (_err) {
        return { total: 0, matched: 0, visible: 0 }
      }
      const parsed = parseTargetSelector(op.target)
      const base = frame ? frame.locator(parsed.selector) : rt.page.locator(parsed.selector)
      let info: { total: number; flags: boolean[] } | null = null
      try {
        info = await base.evaluateAll((els: Element[]) => {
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
      const data = info as { total: number; flags: boolean[] }
      const total = data.total || 0
      const flags: boolean[] = data.flags || []
      if (op.index !== undefined) {
        const exists = op.index >= 0 && op.index < total
        const visible = exists && flags[op.index] ? 1 : 0
        return { total, matched: exists ? 1 : 0, visible }
      }
      const visibleCount = flags.filter(Boolean).length
      return { total, matched: total, visible: visibleCount }
    },

    async startTracing(): Promise<string> {
      const page = rt.page
      const context = page.context ? page.context() : null
      if (!context || !context.tracing || typeof context.tracing.start !== 'function') {
        throw new Error('当前页面 context 不支持 Playwright tracing')
      }
      await context.tracing.start({ screenshots: true, snapshots: true, sources: false })
      return 'tracing started'
    },

    async stopTracing(absPath: string): Promise<boolean> {
      const page = rt.page
      const context = page.context ? page.context() : null
      if (!context || !context.tracing || typeof context.tracing.stop !== 'function') return false
      fs.mkdirSync(path.dirname(absPath), { recursive: true })
      await context.tracing.stop({ path: absPath })
      return fs.existsSync(absPath)
    },

    async setViewport(op: SetViewportStep): Promise<string> {
      try {
        await rt.page.setViewportSize({ width: op.width, height: op.height })
      } catch (err) {
        throw wrap(err)
      }
      return 'viewport ' + op.width + 'x' + op.height
    },

    /** 当前页面 URL（步骤库自动变量 ${pageUrl} 取值用；可选能力，不在 EXECUTOR_METHODS 必需清单里）。 */
    async currentUrl(): Promise<string | null> {
      try { return rt.page.url() } catch (_err) { return null }
    },
  }
}
