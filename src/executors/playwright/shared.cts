/**
 * playwright 执行器 · 共享运行时上下文与小工具（架构治理方案 F1，自 playwright.cts 拆出）。
 * 职责边界：
 * - ExecutorRuntime：createPlaywrightExecutor 的全部可变状态与跨模块协作面（rt 模式，
 *   见 .claude/rules/coding-style.md §1.3——模块之间只经 rt 协作、懒调用）；
 * - 无状态小工具：delay / errorMessage / headerOf / readBodyFile / timeoutOf / wrap；
 * - frame 作用域帮助函数（V3 R1）：frameSpecOf / frameTimeoutOf / frameDescriptors /
 *   resolveFrameHandle / locatorOf——各 op 组共用，page 一律 rt.page 现读（switchPage /
 *   expectPopup / closePage 会改绑定）。
 * 本文件不做任何页面交互；类型精化属 F2（internal.cts），共享上下文使用统一内部契约、行为零变化。
 */

import fs from 'node:fs'
import path from 'node:path'
import { SmokeError, classifyPlaywrightError } from '../../errors.cjs'
import { parseTargetSelector } from '../../lib/targetSelector.cjs'
import { matchFrameDescriptor, describeFrameList } from '../../lib/frames.cjs'
import { redactUrl } from '../../lib/network.cjs'
import C from '../../constants.cjs'
import type { Page, Frame, Locator, ElementHandle, Route } from 'playwright-core'
import type {
  ExecutorFactoryArgs,
  FlowStep,
  SmokeExecutor,
  StepContext,
  RequestEntry,
  TrafficExchange,
  StreamEntry,
  MockRecord,
  CaptureRule,
  PerfNavigation,
  PerfSpec,
  ThrottleSpec,
  TransitionEntry,
  ConsoleErrorEntry,
  ExecutorEmitPayload,
} from '../../types/internal.cjs'

export const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export function errorMessage(err: unknown): string {
  const e = err as { message?: string }
  return e && e.message ? e.message : String(err)
}

export function headerOf(headers: Record<string, unknown>, name: string): string {
  const wanted = name.toLowerCase()
  for (const key of Object.keys(headers || {})) {
    if (key.toLowerCase() === wanted) return String(headers[key])
  }
  return ''
}

/** mock / mockRelease 共用的 bodyFile 读取：路径相对 base（cwd），按扩展名定 content-type。 */
export function readBodyFile(file: string, base: string, label = 'mock'): { body: Buffer; contentType: string } {
  const abs = path.isAbsolute(file) ? file : path.resolve(base, file)
  let body: Buffer
  try {
    body = fs.readFileSync(abs)
  } catch (err: unknown) {
    const e = err as { message?: string }
    throw new SmokeError('page-error', label + ' bodyFile 读取失败: ' + file + ' (' + (e && e.message ? e.message : String(err)) + ')')
  }
  const ext = path.extname(abs).toLowerCase()
  let contentType = 'application/octet-stream'
  if (ext === '.json') contentType = 'application/json; charset=utf-8'
  else if (ext === '.html' || ext === '.htm') contentType = 'text/html; charset=utf-8'
  else if (ext === '.txt' || ext === '.md') contentType = 'text/plain; charset=utf-8'
  return { body, contentType }
}

export function timeoutOf(value: unknown, ctx?: { waitTimeout?: number }, fallback: number = C.DEFAULT_WAIT_TIMEOUT_MS): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  if (ctx && typeof ctx.waitTimeout === 'number' && Number.isFinite(ctx.waitTimeout) && ctx.waitTimeout > 0) return ctx.waitTimeout
  return fallback
}

export function wrap(err: unknown, info?: object): SmokeError {
  return classifyPlaywrightError(err, info || {})
}

export interface PlaywrightExecutorArgs {
  page?: Page
  baseUrl?: string
  onEvent?: (payload: ExecutorEmitPayload) => void
  flow?: unknown
  flowOutDir?: string
  runIndex?: number
}

/** 执行器装配参数别名（internal.cts 单源；保留旧名导出兼容装配壳）。 */
export type { ExecutorFactoryArgs as PlaywrightExecutorFactoryArgs }

/**
 * 执行器装配运行时（rt）：createPlaywrightExecutor 创建单例，各子模块工厂（actions /
 * capabilities / control / diagnostics / mock / netAssert / networkState / perfBridge）
 * 接收同一个 rt。可变状态全部挂在 rt 上（原闭包 let/const 的一对一映射）；
 * 装配期就确定的协作面直接挂 rt，跨组回调用 rt.executor 懒调用（装配顺序解耦）。
 */
export interface ExecutorRuntime {
  // ── 装配参数 ──
  baseUrl?: string
  flow: unknown
  flowOutDir?: string
  runIndex: number
  emit: (payload: ExecutorEmitPayload) => void
  wrap: (err: unknown, info?: object) => SmokeError

  // ── 页面绑定（多页签切换会改 page；一律 rt.page 现读）──
  mainPage: Page
  page: Page
  managedPages: Array<{ page: Page; name: string | null }>

  // ── 监听挂接（networkState 组装并挂到主页签；capabilities / dispose 复用）──
  attachPageListeners: (targetPage: Page) => void
  detachPageListeners: (targetPage: Page) => void
  /** 等全部在途流量体读盘完成（netAssert 组收口 / getRequestSequence 用）。 */
  pendingCaptureTasks: () => Promise<void>
  /** apiCapture / apiAssert / paramDep 的捕获规则注册（netAssert 组用）。 */
  ensureCaptureRule: (rule: CaptureRule) => void

  // ── 请求 / 控制台记录（networkState 写，netAssert / diagnostics 读）──
  requests: RequestEntry[]
  requestMap: WeakMap<object, RequestEntry>
  consoleErrors: ConsoleErrorEntry[]

  // ── mock（mock.cts 写；netAssert 的 getRequestSequence 读 mockHistory）──
  mockRoutes: Map<string, Array<{ matcher: RegExp; handler: (route: Route) => Promise<void>; action: string }>>
  mockHistory: MockRecord[]
  heldByRule: Map<string, Array<{ route: Route; entry: RequestEntry | null }>>

  // ── 流式捕获（networkState onResponse 写 SSE 条目；capabilities streamAssert 读）──
  streamEntries: StreamEntry[]
  streamCaptureRules: Array<{ urlPattern?: string; kind: 'sse' | 'ws' | 'all' }>
  clipboardPermGranted: boolean

  // ── 流量捕获（V3 R2/R4 + 契约断言线）──
  captureRules: CaptureRule[]
  trafficExchanges: TrafficExchange[]
  trafficBySeq: Map<number, TrafficExchange>
  pendingCaptures: Set<Promise<void>>
  trafficDir: string | null

  // ── perf / 节流 / transition（perfBridge 初始化并读写；actions 的 goto 读 init promise）──
  perfSpec: PerfSpec | null
  perfNavigations: PerfNavigation[]
  perfClockDistorted: boolean
  perfInitReady: Promise<void> | null
  throttleSpec: ThrottleSpec | null
  throttleError: unknown
  throttleReady: Promise<void> | null
  transitionEntries: TransitionEntry[]
  transitionClockDistorted: boolean

  // ── 装配完成后回填：跨组协作（waitForQuiet 等）一律 rt.executor 懒调用 ──
  executor: SmokeExecutor

  // ── frame 作用域帮助函数（主装配创建，见下方实现）──
  frameSpecOf: (op: FlowStep, ctx: StepContext) => unknown
  frameTimeoutOf: (op: FlowStep, ctx: StepContext) => number
  frameDescriptors: () => Array<{ frame: Frame; name: string; url: string }>
  resolveFrameHandle: (spec: unknown, timeoutMs: number) => Promise<Frame | null>
  locatorOf: (target: unknown, index: unknown, frame: Frame | null) => Promise<Locator>
}

/** frame 作用域值：op 级 frame 优先，其次 flow 级默认（ctx.frameDefault）；'main' / 缺省 = 主 frame。 */
export function frameSpecOf(op: object | undefined, ctx: StepContext | undefined): unknown {
  const scoped = op as { frame?: unknown } | undefined
  if (scoped && scoped.frame !== undefined) return scoped.frame
  return ctx && ctx.frameDefault !== undefined ? ctx.frameDefault : undefined
}

/** frame 解析超时：与该 op 的等待超时同档（waitTimeout / timeout / 默认档）。 */
export function frameTimeoutOf(op: object | undefined, ctx: StepContext | undefined): number {
  const scoped = op as { waitTimeout?: unknown; timeout?: unknown } | undefined
  const raw = scoped && scoped.waitTimeout !== undefined ? scoped.waitTimeout : (scoped ? scoped.timeout : undefined)
  return timeoutOf(raw, ctx)
}

/** 当前 frames 的描述符列表（匹配与错误消息共用）。 */
export function frameDescriptors(rt: ExecutorRuntime): Array<{ frame: Frame; name: string; url: string }> {
  return rt.page.frames().map((frame) => {
    let url = ''
    let name = ''
    try { url = frame.url() } catch (_err) { /* ignore */ }
    try { name = frame.name() } catch (_err) { /* ignore */ }
    return { frame, name, url }
  })
}

/**
 * 解析 frame 作用域（V3 R1）为 Playwright Frame 对象：
 * 'main' / 缺省 → null（主 frame，走 page API，行为与旧版一致）；
 * 其余按 lib/frames.matchFrameDescriptor（name 精确 → URL 子串/正则）轮询匹配，
 * 未命中再按 iframe 元素选择器兜底（主 frame 里 $$ 找 <iframe>/<frame> → contentFrame）。
 * 全部未命中超时抛 target-not-found（消息附当前 frame 列表）。
 */
export async function resolveFrameHandle(rt: ExecutorRuntime, spec: unknown, timeoutMs: number): Promise<Frame | null> {
  if (spec === undefined || spec === null || spec === 'main') return null
  const wanted = String(spec)
  const deadline = Date.now() + (timeoutMs > 0 ? timeoutMs : C.DEFAULT_WAIT_TIMEOUT_MS)
  for (;;) {
    const descriptors = frameDescriptors(rt)
    const matched = matchFrameDescriptor(wanted, descriptors)
    if (matched) return matched.frame
    let selector: string | null = null
    try { selector = parseTargetSelector(wanted).selector } catch (_err) { selector = null }
    if (selector) {
      let handles: Array<ElementHandle> = []
      try { handles = await rt.page.$$(selector) } catch (_err) { handles = [] }
      for (const handle of handles) {
        try {
          const frame = await handle.contentFrame()
          if (frame) return frame
        } catch (_err) { /* iframe 未挂载完，下一轮重试 */ }
      }
    }
    if (Date.now() >= deadline) {
      throw new SmokeError(
        'target-not-found',
        'frame 作用域解析失败（timeout=' + timeoutMs + 'ms）: ' + wanted + '；当前 frames: ' + describeFrameList(descriptors.map((d) => ({ name: d.name, url: d.url ? redactUrl(d.url) : '' }))),
        { target: wanted },
      )
    }
    await delay(100)
  }
}

/** 定位器：有 frame 作用域时在该 Frame 内定位（text= 自定义引擎对 frame 内定位同样生效）。 */
export async function locatorOf(rt: ExecutorRuntime, target: unknown, index: unknown, frame: Frame | null): Promise<Locator> {
  const parsed = parseTargetSelector(target)
  const base = frame ? frame.locator(parsed.selector) : rt.page.locator(parsed.selector)
  return index === undefined ? base : base.nth(index as number)
}
