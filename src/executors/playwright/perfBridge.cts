/**
 * playwright 执行器 · perf / 节流 / transition 桥（架构治理方案 F1，自 playwright.cts 拆出）。
 * 职责边界：
 * - 节流仿真（perf V2 F-A）：CDP Network.emulateNetworkConditions + Emulation.setCPUThrottlingRate；
 * - perf / throttle 装配期初始化（工厂同步创建 promise，首个 goto 前等落定——装配时序与拆分前一致）；
 * - goto 后的 perf 采集与预算判定（collectPerfAfterGoto，actions 的 goto 在导航完成后调用）；
 * - transition op（SPA 软导航度量）：t0 打点 → click → settle（selector / quietMs）→ t1 止表 + budget；
 * - 素材访问器：getPerf / getTransitions（可选能力，未启用返回 null）。
 * 静默检测（waitForQuiet）经 rt.executor 懒调用 progressProbe / getNetworkState（装配顺序解耦）。
 */

import { SmokeError } from '../../errors.cjs'
import { redactUrl } from '../../lib/network.cjs'
import { perfSpecOf, throttleSpecOf, buildPerfInitScript, collectPerfInPage, collectInteractionRawInPage, interactionMetricsOf, budgetViolationsOf } from '../../perf/metrics.cjs'
import C from '../../constants.cjs'
import type { Page } from 'playwright-core'
import type { StepContext, TransitionStep, PerfNavigation, TransitionEntry, PerfMetrics, NetworkStateSnapshot, ProgressProbeResult, PerfInteraction, PerfReportMaterial, SmokeExecutor, ThrottleSpec } from '../../types/internal.cjs'
import type { ExecutorRuntime } from './shared.cjs'
import { delay, timeoutOf, wrap, frameSpecOf, frameTimeoutOf, resolveFrameHandle, locatorOf } from './shared.cjs'
import { describeTarget } from './selectorEngine.cjs'

/**
 * 节流仿真（V2 F-A）：CDP Network.emulateNetworkConditions + Emulation.setCPUThrottlingRate，
 * 首个 goto 前调用一次生效、跨导航持续（CDP 会话跟随 page）。作用于真实网络层——mock 的
 * route.fulfill 不经网络不受影响（弱网 + mock 可组合）。仅 Chromium 线可用（本执行器两条线都是）。
 */
export async function applyThrottleConditions(page: Page, spec: ThrottleSpec): Promise<void> {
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

/**
 * 装配期初始化（主装配在 rt 创建后同步调用，时序与拆分前一致）：
 * - perf：flow 带 perf 才启用（不带零开销：不注入 initScript、不采集）；首个导航前 addInitScript
 *   注册 buffered PerformanceObserver——本适配器接到的 page 可能已有 launch 期导航，init 脚本
 *   只对其后的导航生效，正好覆盖 executor 里的每次 goto。
 * - 节流：flow 带 throttle 才启用；首个 goto 前应用（与 perf init 注入同款「工厂同步 + goto 前等落定」），
 *   应用失败记下、在首个 goto 步报错（弱网声明跑成无节流会出假结论，不能静默吞掉）。
 */
export function initPerfAndThrottle(rt: ExecutorRuntime): void {
  rt.perfSpec = perfSpecOf(rt.flow)
  rt.perfNavigations = []
  rt.perfClockDistorted = false
  // 工厂保持同步（runFlow 的 executorFactory 不 await），注入 promise 记下、首个 goto 前等它落定
  rt.perfInitReady = rt.perfSpec
    ? (async () => { await rt.page.addInitScript(buildPerfInitScript()) })().catch(() => { /* 注入失败按无 perf 数据处理 */ })
    : null

  rt.throttleSpec = throttleSpecOf(rt.flow)
  rt.throttleError = null
  rt.throttleReady = rt.throttleSpec
    ? applyThrottleConditions(rt.page, rt.throttleSpec).catch((err) => { rt.throttleError = err })
    : null

  // ── SPA 软导航度量（SPA软导航度量方案 F2）──────────────────────────────────
  // transition op 显式圈定一次软导航 / 交互过渡：页面内 performance.now() 打点（Q3 拍板口径），
  // 每次 transition 记一条 { stepIndex, trigger, settle, settleMs, budget?, violation? }。
  rt.transitionEntries = []
  rt.transitionClockDistorted = false
}

/**
 * goto 完成后的 perf 采集（perf 方案 F1/F2）：page.evaluate 采一次；超预算按功能失败
 * 判到本 goto 步（reason 'perf-budget' + violations 明细，exit 1 不新增退出码）。采集失败不拦导航。
 */
export async function collectPerfAfterGoto(rt: ExecutorRuntime, url: string, ctx: StepContext): Promise<void> {
  if (!rt.perfSpec) return
  const page = rt.page
  const stepIndex = ctx && typeof ctx.stepIndex === 'number' ? ctx.stepIndex : null
  const first: PerfMetrics | null = await page.evaluate(collectPerfInPage, rt.perfSpec.slowestTopN).catch(() => null)
  if (first) {
    let metrics: PerfMetrics = first
    // paint 补采（perf 方案 F1 勘误，2026-12-25 真机抓出）：脚本渲染的 SPA 首屏常在 load
    // 之后才绘制（Electron 内嵌 SPA 真机实测 FCP=load+512ms），load 返回即刻采集 fcp/lcp 为 null。
    // nav timing 取自 navigation entry 不受等待影响；补采取最新一份（资源汇总略更完整）。
    const paintDeadline = Date.now() + C.PERF_PAINT_WAIT_MS
    while ((metrics.fcpMs === null || metrics.lcpMs === null) && Date.now() < paintDeadline) {
      await delay(100)
      try {
        const latest: PerfMetrics | null = await page.evaluate(collectPerfInPage, rt.perfSpec.slowestTopN)
        if (latest) metrics = latest
      } catch (_err) { break }
    }
    if (metrics.clockDistorted === true) rt.perfClockDistorted = true
    const violations = budgetViolationsOf(metrics, rt.perfSpec.budget)
    const nav: PerfNavigation = {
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
    rt.perfNavigations.push(nav)
    if (violations.length) {
      throw new SmokeError(
        'perf-budget',
        '加载性能超预算 @ ' + redactUrl(url) + ': ' + violations.map((v) => v.metric + '=' + v.actual + ' > budget ' + v.budget).join('、'),
        { target: url, expected: { ...rt.perfSpec.budget }, actual: { violations } },
      )
    }
  }
}

/**
 * settle.quietMs 静默检测（方案 F2，Q2 拍板口径）：网络（无 in-flight / 无新活动）+
 * DOM（progressProbe 的 mutation 计数不变）双静默持续满 quietMs 窗口即落定；轮询间隔
 * TRANSITION_QUIET_POLL_MS。mock fulfill 响应计入网络活动（沿用 stalled 检测同款口径）。
 * quiet 窗口本身计入 settleMs（落定 = 安静满 quietMs 的那一刻，契约注记）。
 */
async function waitForQuiet(rt: ExecutorRuntime, quietMs: number, deadlineMs: number): Promise<void> {
  let lastChangeAt = Date.now()
  let lastMutations: number | null = null
  let lastNetActivity: number | null = null
  for (;;) {
    let probe: ProgressProbeResult | null = null
    let net: NetworkStateSnapshot | null = null
    try { probe = await rt.executor.progressProbe() } catch (_err) { probe = null }
    try { net = await rt.executor.getNetworkState() } catch (_err) { net = null }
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

export function perfMethods(rt: ExecutorRuntime): Pick<SmokeExecutor, 'transition' | 'getPerf' | 'getTransitions'> {
  return {
    /**
     * transition（SPA软导航度量方案 F2）：显式圈定一次软导航 / 交互过渡——
     * t0（点击派发前页面内打点）→ click target → settle 条件满足 → t1 止表，settleMs = t1 - t0。
     * settle.selector 走 locator.waitFor(visible)；settle.quietMs 走 waitForQuiet 轮询；都写 = 都满足。
     * settle 永不满足 → transition-settle-timeout；budget 超标该步 fail（reason 'transition-budget'，exit 1）；
     * page.clock 假时钟接管 performance.now → settleMs 失真，budget 跳过 + clockDistorted 标注（沿 perf 口径）。
     */
    async transition(op: TransitionStep, ctx: StepContext): Promise<string> {
      const timeout = timeoutOf(op.waitTimeout, ctx)
      const settle = op.settle && typeof op.settle === 'object' ? op.settle : {}
      const stepIndex = ctx && typeof ctx.stepIndex === 'number' ? ctx.stepIndex : null
      const frame = await resolveFrameHandle(rt, frameSpecOf(op, ctx), frameTimeoutOf(op, ctx))
      let t0: number
      try {
        t0 = await rt.page.evaluate(() => performance.now())
      } catch (err) {
        throw wrap(err, { target: op.target })
      }
      try {
        await (await locatorOf(rt, op.target, op.index, frame)).click({ timeout })
      } catch (err) {
        throw wrap(err, { target: op.target })
      }
      const deadline = Date.now() + timeout
      try {
        if (settle.selector !== undefined) {
          const remaining = Math.max(1, deadline - Date.now())
          try {
            await (frame ? frame.locator(settle.selector) : rt.page.locator(settle.selector)).waitFor({ state: 'visible', timeout: remaining })
          } catch (err: unknown) {
            const e = err as { message?: string }
            throw new SmokeError(
              'transition-settle-timeout',
              'transition settle.selector 等待超时（' + remaining + 'ms）: ' + settle.selector + ' 未出现；' + (e && e.message ? e.message : String(err)),
              { target: op.target },
            )
          }
        }
        if (settle.quietMs !== undefined) await waitForQuiet(rt, settle.quietMs, deadline)
      } catch (err) {
        if (err instanceof SmokeError) throw err
        throw wrap(err, { target: op.target })
      }
      // t1 止表 + 假时钟探测（clockDistorted 沿 perf 口径）；t1 采不到按 null（budget 不判，耗时展示 —）
      let settleMs: number | null = null
      let clockDistorted = false
      try {
        clockDistorted = await rt.page.evaluate(() => String(window.performance.now).indexOf('[native code]') < 0)
        const t1 = await rt.page.evaluate(() => performance.now())
        settleMs = Math.round(t1 - t0)
      } catch (_err) { /* 页面已关等极端场景按未测得处理 */ }
      const entry: TransitionEntry = {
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
      if (clockDistorted) { entry.clockDistorted = true; rt.transitionClockDistorted = true }
      const violated = budget !== null && settleMs !== null && !clockDistorted && settleMs > budget
      if (violated) entry.violation = { budget, actual: settleMs as number }
      rt.transitionEntries.push(entry)
      if (violated) {
        throw new SmokeError(
          'transition-budget',
          '过渡耗时超预算: settleMs=' + settleMs + ' > budget ' + budget + '（trigger: ' + entry.trigger + '）',
          { target: op.target, expected: { settleMs: budget }, actual: { settleMs } },
        )
      }
      return 'transition ' + describeTarget(op.target, op.index) + ' → settle ' + (settleMs === null ? '(unmeasured)' : settleMs + 'ms')
    },

    /**
     * 页面加载性能素材（perf 方案 F3 + V2 F-B；可选能力不在 EXECUTOR_METHODS 必需清单里，未启用返回 null）。
     * V2 起 flow 收尾时统一采一次交互指标（CLS / INP / longtask，evaluate 读 init 缓存），不做逐步归位。
     * 整个 run 没记录到任何 FCP 时 interaction 置 null——Electron 离屏窗口不产出渲染帧，
     * layout-shift / event timing 永远无样本（V1 paint 勘误同源），不能把「无渲染」当成「无抖动」报 0。
     */
    async getPerf(): Promise<PerfReportMaterial | null> {
      if (!rt.perfSpec) return null
      let interaction: PerfInteraction | null = null
      try {
        interaction = interactionMetricsOf(await rt.page.evaluate(collectInteractionRawInPage))
      } catch (_err) { /* 采集失败按未采到处理 */ }
      if (interaction && !rt.perfNavigations.some((nav: PerfNavigation) => nav.fcpMs !== null)) interaction = null
      return {
        navigations: rt.perfNavigations.slice(),
        clockDistorted: rt.perfClockDistorted,
        ...(interaction !== null ? { interaction } : { interaction: null }),
      }
    },

    /** SPA 软导航素材（方案 F3；可选能力不在 EXECUTOR_METHODS 必需清单里，无 transition 返回 null）。 */
    getTransitions(): { transitions: TransitionEntry[]; clockDistorted: boolean } | null {
      if (!rt.transitionEntries.length) return null
      return { transitions: rt.transitionEntries.slice(), clockDistorted: rt.transitionClockDistorted }
    },
  }
}
