/**
 * 执行内核实现 #1：Playwright（playwright-core）——装配壳 + barrel（架构治理方案 F1）。
 * 2026-12-21 BC8 迁 TS；2026-12-26 F1 拆分为 playwright/ 子模块（行为零变化，本文件只留装配）。
 * 职责边界：
 * - 创建 ExecutorRuntime（全部可变状态单点）→ setupNetworkState（监听 + 流量捕获）→
 *   attachPageListeners(mainPage) → initPerfAndThrottle（perf / 节流装配期初始化）→
 *   组装各子模块工厂的 op 方法 → 回填 rt.executor（跨组协作懒调用）。
 * - barrel 导出面零变化：chromium / _electron / ensureSelectorEngines / buildTextSelectorEngineSource /
 *   buildKeyCombo / createPlaywrightExecutor / PlaywrightExecutorArgs。
 * 子模块地图（依赖只朝下，互相只经 rt 协作）：
 * - shared.cts —— rt 类型 + 小工具 + frame 作用域帮助函数；
 * - selectorEngine.cts —— text=/text*= 自定义引擎注册 + describeTarget；
 * - networkState.cts —— 监听 / 流量捕获 / 网络素材访问器；
 * - mock.cts —— mock / hold / mockRelease / 收尾放行；
 * - netAssert.cts —— request / apiCapture / apiAssert / netAssert 断言 op；
 * - perfBridge.cts —— 节流仿真 / perf 初始化与采集 / transition / perf 素材；
 * - diagnostics.cts —— 截图稳定化 / diagnostics 探查包 / progressProbe；
 * - actions.cts —— 基础交互 op（click / input / wait / assert / evaluate…）；
 * - control.cts —— goto / 假时钟 / addInitScript / inspectTarget / tracing / viewport；
 * - capabilities.cts —— P0 能力 op（download / 多页签 / drag / 剪贴板 / dialog / stream）。
 * 浏览器 / Electron 进程的启动归适配器（defineAdapter.launch），这里只接收已连的 page。
 */

import { chromium, _electron } from 'playwright-core'
import type { PlaywrightExecutorArgs, ExecutorRuntime } from './playwright/shared.cjs'
import type { SmokeExecutor, ExecutorEmitPayload, RequestEntry, TrafficExchange } from '../types/internal.cjs'
import { setupNetworkState } from './playwright/networkState.cjs'
import { networkStateMethods } from './playwright/networkState.cjs'
import { mockMethods } from './playwright/mock.cjs'
import { netAssertMethods } from './playwright/netAssert.cjs'
import { initPerfAndThrottle, perfMethods } from './playwright/perfBridge.cjs'
import { diagnosticsMethods } from './playwright/diagnostics.cjs'
import { actionMethods, buildKeyCombo } from './playwright/actions.cjs'
import { controlMethods } from './playwright/control.cjs'
import { capabilityMethods } from './playwright/capabilities.cjs'
import { ensureSelectorEngines, buildTextSelectorEngineSource } from './playwright/selectorEngine.cjs'
import { frameSpecOf, frameTimeoutOf, frameDescriptors, resolveFrameHandle, locatorOf, wrap } from './playwright/shared.cjs'

export type { PlaywrightExecutorArgs }

/**
 * 创建 Playwright 执行器。
 */
function createPlaywrightExecutor({ page: initialPage, baseUrl, onEvent, flow, flowOutDir, runIndex = 0 }: PlaywrightExecutorArgs = {}): SmokeExecutor {
  if (!initialPage || typeof initialPage.locator !== 'function') throw new Error('createPlaywrightExecutor: 缺少 Playwright page')
  const mainPage = initialPage

  // ── ExecutorRuntime：原闭包可变状态的一对一映射（子模块一律 rt.xxx 读写）──
  const rt: ExecutorRuntime = {
    baseUrl,
    flow,
    flowOutDir,
    runIndex,
    emit: (payload: ExecutorEmitPayload): void => {
      if (typeof onEvent === 'function') onEvent(payload)
    },
    wrap,

    mainPage,
    page: initialPage,
    /** 多页签表（P0-2）：索引 0 恒为主页签；expectPopup 追加，closePage 移除，dispose 统一清理。 */
    managedPages: [{ page: mainPage, name: 'main' }],

    attachPageListeners: () => {},
    detachPageListeners: () => {},
    pendingCaptureTasks: async () => {},
    ensureCaptureRule: () => {},

    /** 捕获的请求条目：{ seq, url, method, status, ts, finishedAt, finished, frameUrl, mockHit, mockPattern, trafficSeq }；status null = 尚无响应。 */
    requests: [],
    requestMap: new WeakMap<object, RequestEntry>(),
    consoleErrors: [],

    /** mock 路由表：urlPattern 原串 → [{ matcher, handler, action }]（可叠加、可按 pattern 清除）。 */
    mockRoutes: new Map(),
    /** mock 规则摘要历史（报告 R13：规则清单 + 命中次数；clear 后仍保留命中统计）。 */
    mockHistory: [],
    /** mock hold 挂起队列（V4 F2）：规则 id → [{ route, entry }]；mockRelease 取队首，收尾统一放行。 */
    heldByRule: new Map(),

    /** 流式捕获表（P0-6）：SSE / WebSocket 连接与帧记录（监听写入，streamAssert 读）。 */
    streamEntries: [],
    streamCaptureRules: [],
    clipboardPermGranted: false,

    captureRules: [],
    trafficExchanges: [],
    trafficBySeq: new Map<number, TrafficExchange>(),
    pendingCaptures: new Set<Promise<void>>(),
    trafficDir: null,

    perfSpec: null,
    perfNavigations: [],
    perfClockDistorted: false,
    perfInitReady: null,
    throttleSpec: null,
    throttleError: null,
    throttleReady: null,
    transitionEntries: [],
    transitionClockDistorted: false,

    // 装配后回填（waitForQuiet 等跨组协作在装配完成前不会触发）；此处窄断言绕开初始化顺序
    executor: null as unknown as SmokeExecutor,

    frameSpecOf: (op, ctx) => frameSpecOf(op, ctx),
    frameTimeoutOf: (op, ctx) => frameTimeoutOf(op, ctx),
    frameDescriptors: () => frameDescriptors(rt),
    resolveFrameHandle: (spec: unknown, timeoutMs: number) => resolveFrameHandle(rt, spec, timeoutMs),
    locatorOf: (target, index, frame) => locatorOf(rt, target, index, frame),
  }

  // ── 装配时序（与拆分前的同步语句顺序等价；返回前监听 / init 全部就位）──
  setupNetworkState(rt)
  rt.attachPageListeners(mainPage)
  initPerfAndThrottle(rt)

  const executor: SmokeExecutor = {
    ...actionMethods(rt),
    ...controlMethods(rt),
    ...perfMethods(rt),
    ...networkStateMethods(rt),
    ...netAssertMethods(rt),
    ...mockMethods(rt),
    ...diagnosticsMethods(rt),
    ...capabilityMethods(rt),

    dispose(): void {
      for (const item of rt.managedPages) {
        rt.detachPageListeners(item.page)
        if (item.page !== rt.mainPage) {
          try { Promise.resolve(item.page.close()).catch(() => {}) } catch (_err) { /* ignore */ }
        }
      }
      rt.managedPages.length = 1
      rt.page = rt.mainPage
    },
  }

  // 装配完成后回填：waitForQuiet 等跨组协作经 rt.executor 懒调用（装配顺序解耦）
  rt.executor = executor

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
