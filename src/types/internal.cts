/**
 * 内部类型单源（架构治理方案 F2）：引擎 / 执行器 / MCP 主链路的编译期契约。
 * 对外面（flow v1 schema、报告 JSON、退出码）以 flowSchema.cts / report.cts / docs/contracts.md 为真源，
 * 本文件是它们的**编译期镜像**——runtime 校验不变，新增 op / 报告字段时两处同步（校验真源优先）。
 * 仅类型导出（编译产物为空 .cjs + .d.ts），不引入任何运行时代码。
 *
 * 分组：① Flow 与 Step（discriminated union by op）② 执行器契约 ③ 报告与事件流 ④ 编排共享上下文。
 */

import type { RequestSummary } from '../lib/network.cjs'
import type {
  Page,
  Request as PWRequest,
  Response as PWResponse,
  Frame,
  Route,
  WebSocket as PWWebSocket,
  ConsoleMessage,
  Download,
  Dialog,
} from 'playwright-core'

// ─────────────────────────────────────────────────────────────────────────────
// ① Flow 与 Step
// ─────────────────────────────────────────────────────────────────────────────

/** URL 匹配规格（responseOrder 的 first / second 等）。 */
export interface UrlMatcherSpec {
  urlPattern: string
  method?: string
  [field: string]: unknown
}

/** mock sequence / failTimes 条目（结构校验在 flowSchema；此处为编译期面）。 */
export interface MockSequenceEntry {
  action?: 'fulfill' | 'abort' | 'continue' | 'passthrough' | 'hold'
  status?: number
  json?: unknown
  bodyFile?: string
  delayMs?: number
  [field: string]: unknown
}

/** 定位类 op 公共面（target 必有）。 */
export interface TargetedStepFields {
  target: string
  index?: number
  frame?: unknown
}

/** 等待类 op 公共面。 */
export interface TimeoutStepFields {
  waitTimeout?: number
  timeout?: number
}

export interface GotoStep {
  op: 'goto'
  url?: string
  path?: string
  waitTimeout?: number
}

export interface ClickStep extends TargetedStepFields {
  op: 'click'
  button?: 'left' | 'right' | 'middle'
  double?: boolean
  offset?: { x: number; y: number }
  waitTimeout?: number
}

export interface MoveStep {
  op: 'move'
  target?: string
  x?: number
  y?: number
  waitTimeout?: number
  index?: number
  frame?: unknown
}

export interface InputStep extends TargetedStepFields {
  op: 'input'
  value: string
  clear?: boolean
  pressEnter?: boolean
  typeDelay?: number
  waitTimeout?: number
}

export interface TypeStep extends TargetedStepFields {
  op: 'type'
  value: string
  clear?: boolean
  pressEnter?: boolean
  delay?: number
  waitTimeout?: number
}

export interface KeyStep {
  op: 'key'
  key: string
  modifiers?: string[]
}

export interface SelectOptionStep extends TargetedStepFields {
  op: 'selectOption'
  label: string
  optionTarget?: string
  waitTimeout?: number
}

export interface UploadStep extends TargetedStepFields {
  op: 'upload'
  files: string[]
  waitTimeout?: number
}

export interface ScrollStep extends TargetedStepFields {
  op: 'scroll'
  to?: 'top' | 'bottom'
  x?: number
  y?: number
}

export interface WaitStep extends TargetedStepFields {
  op: 'wait'
  state?: 'visible' | 'hidden' | 'attached' | 'existent'
  timeout?: number
}

export interface WaitGoneStep extends TargetedStepFields {
  op: 'waitGone'
  timeout?: number
}

export interface AssertStep extends TargetedStepFields {
  op: 'assert'
  exists?: boolean
  hidden?: boolean
  text?: string
  contains?: string
  count?: number
}

export interface EvaluateStep {
  op: 'evaluate'
  js: string
  save?: string
  frame?: unknown
}

export interface RequestStep {
  op: 'request'
  urlPattern: string
  method?: string
  status?: number
  atLeast?: number
  count?: number
  atMost?: number
  not?: boolean
  timeout?: number
  frame?: unknown
}

export interface MockStep {
  op: 'mock'
  urlPattern: string
  action?: 'fulfill' | 'abort' | 'continue' | 'hold' | 'passthrough' | 'sequence'
  status?: number
  json?: unknown
  bodyFile?: string
  clear?: boolean
  delayMs?: number
  sequence?: MockSequenceEntry[]
  failTimes?: unknown
  method?: string
  occurrence?: number
  headers?: Record<string, string>
  query?: Record<string, string>
  id?: string
}

export interface MockReleaseStep {
  op: 'mockRelease'
  id: string
  status?: number
  json?: unknown
  bodyFile?: string
  headers?: Record<string, string>
  delayMs?: number
}

export interface ApiCaptureStep {
  op: 'apiCapture'
  urlPattern?: string
  method?: string
}

export interface ApiAssertStep {
  op: 'apiAssert'
  urlPattern: string
  method?: string
  status?: number
  atLeast?: number
  timeout?: number
  mode?: 'subset' | 'exact'
  responseJson?: unknown
  requestJson?: unknown
  responseContains?: string
  requestContains?: string
  headers?: Record<string, string>
  requestHeaders?: Record<string, string>
  query?: Record<string, string>
}

export interface OrderStep {
  op: 'order'
  urls: string[]
  strict?: boolean
  frame?: unknown
}

export interface ResponseOrderStep {
  op: 'responseOrder'
  first: UrlMatcherSpec
  second: UrlMatcherSpec
  /** expect 令牌数组（缺省三条全查，白名单见 netassert/responseOrder） */
  expect?: string[]
}

export interface ForbidStep {
  op: 'forbid'
  urlPattern: string
  method?: string
  frame?: unknown
}

export interface ParamDepStep {
  op: 'paramDep'
  request: string
  from: string
  field: string
  in: string
  frame?: unknown
}

export interface SleepStep {
  op: 'sleep'
  ms: number
}

export interface ClockInstallStep {
  op: 'clockInstall'
  time?: number | string
}

export interface ClockFastForwardStep {
  op: 'clockFastForward'
  ms: number
}

export interface ClockRunForStep {
  op: 'clockRunFor'
  ms: number
}

export interface ClockPauseAtStep {
  op: 'clockPauseAt'
  time: number | string
}

export interface ClockResumeStep {
  op: 'clockResume'
}

export interface AddInitScriptStep {
  op: 'addInitScript'
  js?: string
  file?: string
}

export interface ScreenshotStep {
  op: 'screenshot'
  name: string
  frame?: unknown
  showScrollbars?: boolean
}

export interface SetViewportStep {
  op: 'setViewport'
  width: number
  height: number
}

export interface LogStep {
  op: 'log'
  message: string
}

export interface TransitionStep extends TargetedStepFields {
  op: 'transition'
  waitTimeout?: number
  settle?: { quietMs?: number; selector?: string }
  budget?: { settleMs: number }
}

export interface DownloadStep extends TargetedStepFields {
  op: 'download'
  filename?: string
  minBytes?: number
  containsText?: string
  timeout?: number
  save?: string
}

export interface ExpectPopupStep extends TargetedStepFields {
  op: 'expectPopup'
  urlPattern?: string
  timeout?: number
  switch?: boolean
  name?: string
}

export interface SwitchPageStep {
  op: 'switchPage'
  index?: number
  urlPattern?: string
  name?: string
}

export interface ClosePageStep {
  op: 'closePage'
  index?: number
  name?: string
}

export interface DragStep {
  op: 'drag'
  source: string
  target: string
  sourceIndex?: number
  targetIndex?: number
  sourceOffset?: { x: number; y: number }
  targetOffset?: { x: number; y: number }
  steps?: number
  waitTimeout?: number
  frame?: unknown
}

export interface ClipboardWriteStep {
  op: 'clipboardWrite'
  text: string
}

export interface ClipboardAssertStep {
  op: 'clipboardAssert'
  equals?: string
  contains?: string
  regex?: string
}

export interface ExpectDialogStep {
  op: 'expectDialog'
  target?: string
  type?: 'alert' | 'confirm' | 'prompt' | 'beforeunload'
  action?: 'accept' | 'dismiss'
  contains?: string
  promptText?: string
  timeout?: number
  index?: number
  frame?: unknown
}

export interface StreamCaptureStep {
  op: 'streamCapture'
  urlPattern?: string
  kind?: 'sse' | 'ws' | 'all'
}

export interface StreamAssertStep {
  op: 'streamAssert'
  urlPattern?: string
  kind?: 'sse' | 'ws' | 'all'
  contains?: string
  json?: unknown
  done?: boolean
  minEvents?: number
  timeout?: number
}

/** 步骤库 use 节点（展开在 expandFlowSteps，不进 executor）。 */
export interface UseStep {
  use: string
  name?: string
  value?: string
  [field: string]: unknown
}

/**
 * FlowStep discriminated union（by op，覆盖全部 45 op；use 节点在展开前出现）。
 * runtime 校验真源在 flowSchema.cts OP_DEFS / validateFlow——新增 op 两处同步。
 */
export type FlowStep =
  | GotoStep | ClickStep | MoveStep | InputStep | TypeStep | KeyStep | SelectOptionStep | UploadStep
  | ScrollStep | WaitStep | WaitGoneStep | AssertStep | EvaluateStep | RequestStep | MockStep
  | MockReleaseStep | ApiCaptureStep | ApiAssertStep | OrderStep | ResponseOrderStep | ForbidStep
  | ParamDepStep | SleepStep | ClockInstallStep | ClockFastForwardStep | ClockRunForStep
  | ClockPauseAtStep | ClockResumeStep | AddInitScriptStep | ScreenshotStep | SetViewportStep
  | LogStep | TransitionStep | DownloadStep | ExpectPopupStep | SwitchPageStep | ClosePageStep
  | DragStep | ClipboardWriteStep | ClipboardAssertStep | ExpectDialogStep | StreamCaptureStep
  | StreamAssertStep

/** 网络断言检查 op 的二级 discriminated union（netAssert 方法内 switch op.op）。 */
export type NetAssertStep = OrderStep | ForbidStep | ParamDepStep | ResponseOrderStep

/** 用例预期结果检查（expectedChecks[]；只读检查 op：assert / evaluate / request）。 */
export interface ExpectedCheck {
  op: 'assert' | 'evaluate' | 'request'
  label?: string
  message?: string
  [field: string]: unknown
}

/** flow 顶层定义（编译期面；未知字段经 runtime 校验，未枚举的进 index signature）。 */
export interface FlowDefinition {
  kind?: 'smoke-flow'
  version?: number
  name: string
  target?: string
  baseUrl?: string
  description?: string
  expected?: string
  expectedChecks?: ExpectedCheck[]
  setup?: FlowStep[]
  steps: FlowStep[]
  locale?: string
  viewport?: { width: number; height: number }
  frame?: unknown
  waitTimeout?: number
  stallAfter?: number
  settledQuiet?: number
  stepInterval?: number
  trace?: boolean
  stopOnFailure?: boolean
  clock?: { install?: boolean; time?: number | string }
  initScripts?: Array<string | { js?: string; file?: string }>
  [field: string]: unknown
}

// ─────────────────────────────────────────────────────────────────────────────
// ② 执行器契约
// ─────────────────────────────────────────────────────────────────────────────

/** dispatchOp / executeStep 传给 executor 方法的步骤上下文（executeRun 组装；stepIndex 由 executeStep 归步写入）。 */
export interface StepContext {
  waitTimeout: number
  flowBaseUrl?: string
  adapterBaseUrl?: string
  frameDefault?: unknown
  flowName: string
  flowOutDir: string
  cwd: string
  mode: 'batch' | 'dry-run' | 'live'
  screenshots: string[]
  /** perf / transition 按步骤归位（executeStep 写入；live 插 op 沿用上一步值） */
  stepIndex?: number
}

/** 执行器捕获的请求条目（networkState 写；netAssert / 报告读）。 */
export interface RequestEntry {
  seq: number
  url: string
  method: string
  status: number | null
  ts: number
  finishedAt: number | null
  finished: boolean
  frameUrl: string | null
  mockHit: boolean
  mockPattern: string | null
  trafficSeq: number | null
  /** V4 F2：mock hold 挂起标注 */
  held?: boolean
  heldId?: string
  released?: boolean
  releasedBy?: string
}

/** 流量捕获交换对（契约方案；captureTraffic 组装、apiAssert / apiDoc 消费）。 */
export interface TrafficExchange {
  seq: number
  ts: number
  finishedAt: number | null
  url: string
  method: string
  resourceType: string
  frameUrl: string | null
  requestHeaders: Record<string, string>
  requestBodyText: string | null
  requestBodySize: number
  responseStatus: number
  responseHeaders: Record<string, string>
  responseBodyText: string | null
  responseBodySize: number
  durationMs: number | null
  large: boolean
  huge: boolean
  captureErrors: string[]
  finished: boolean
  mockHit: boolean
  mockPattern: string | null
  /** 二进制响应体标注（非文本 content-type） */
  responseBodyBinary?: boolean
  /** 落盘相对路径（trafficDir 配置时写入） */
  trafficFile?: string
}

/** 流式捕获条目（SSE / WebSocket；networkState 写、streamAssert 读）。 */
export interface StreamEntry {
  kind: 'sse' | 'ws'
  url: string
  openedAt: number
  closedAt: number | null
  closed: boolean
  events: string[]
}

/** mock 规则摘要历史（报告 R13；describeMockRule 展开字段 + 命中统计）。 */
export type MockRecord = { hits: number; cleared: boolean } & Record<string, unknown>

/** 捕获规则（apiCapture / apiAssert / paramDep / flowScan 隐式注册）。 */
export interface CaptureRule {
  urlPattern?: string
  method?: string
  all?: boolean
  source: string
}

/** perf 导航采集条目（goto 后归步写入）。 */
export interface PerfNavigation {
  stepIndex: number | null
  url: string
  ttfbMs: number | null
  fcpMs: number | null
  dclMs: number | null
  loadMs: number | null
  lcpMs: number | null
  resourceCount: number | null
  transferKB: number | null
  transferKBApprox?: boolean
  slowest?: Array<Record<string, unknown>>
  violations?: BudgetViolation[]
}

export interface BudgetViolation {
  metric: string
  actual: number
  budget: number
}

/** perf 规格（flow.perf；判定纯函数在 perf/metrics.cjs）。 */
export interface PerfSpec {
  budget: Record<string, number>
  slowestTopN: number
  [field: string]: unknown
}

/** 节流仿真规格（flow.throttle；perf V2 F-A）。 */
export interface ThrottleSpec {
  offline?: boolean
  latency?: number
  download?: number
  upload?: number
  cpu?: number
  [field: string]: unknown
}

/** perf 页内采集样本（collectPerfInPage 返回面；纯函数真源在 perf/metrics.cjs）。 */
export interface PerfMetrics {
  ttfbMs: number | null
  fcpMs: number | null
  dclMs: number | null
  loadMs: number | null
  lcpMs: number | null
  resourceCount: number
  transferKB: number
  transferKBApprox?: boolean
  slowest?: Array<Record<string, unknown>>
  clockDistorted?: boolean
  [field: string]: unknown
}

/** 单次运行及 repeat 汇总共用的报告性能块；未采集长任务时汇总值可缺。 */
export interface ReportPerfBlock {
  budget?: Record<string, number>
  clockDistorted?: boolean
  transferKBApprox?: boolean
  navigations: PerfNavigation[]
  interaction?: (Omit<PerfInteraction, 'longTasks'> & { longTasks?: number | null; violations?: BudgetViolation[] }) | null
}

/** getPerf 返回材质（perf 方案 F3；perfReportFieldOf 消费）。 */
export interface PerfReportMaterial {
  navigations: PerfNavigation[]
  clockDistorted: boolean
  interaction?: PerfInteraction | null
}

/** perf 交互指标（CLS / INP / longtask；interactionMetricsOf 返回面）。 */
export interface PerfInteraction {
  cls: number | null
  inpMs: number | null
  longTasks: number | null
}

/** SPA 软导航 transition 条目。 */
export interface TransitionEntry {
  stepIndex: number | null
  trigger: string
  settle: { quietMs?: number; selector?: string }
  settleMs: number | null
  budget?: number
  clockDistorted?: boolean
  violation?: { budget: number; actual: number }
}

/** 网络状态快照（getNetworkState；stalled 检测 / transition quietMs 共用）。 */
export interface NetworkStateSnapshot {
  inFlight: number
  lastCompletedAt: number | null
  lastActivityAt: number | null
}

/** inspectTarget 入参（dry-run 分流；target 必有，index/frame 为插值后的任意值）。 */
export interface InspectTargetArgs {
  target: string
  index?: unknown
  frame?: unknown
}

/** dry-run 状态（executeRun 持有；三分判据 + pending 清单）。 */
export interface DryRunState {
  hadZeroMatchDispatch: boolean
  pending: DryRunPendingItem[]
}

/** stalled 记录（stallMonitor；报告 stalled[] 与事件共用）。 */
export interface StallRecord {
  stepIndex: number
  op: string
  phase: StepPhase
  atMs: number
  stallAfterMs: number
  snapshot: StepSnapshot | null
}

/** live 控制通道控制器（live.cjs；引擎只消费该面）。 */
/** live 控制器 attach() 入参（runFlow 步骤执行就绪后回填；live.cts 契约单源）。 */
export interface LiveAttachSpec {
  executor: SmokeExecutor
  ctx: StepContext
  vars: Record<string, unknown>
  runOp: (op: FlowStep) => Promise<string>
}

export interface LiveControllerLike {
  attach(spec: LiveAttachSpec): void
  waitBoundary(): Promise<boolean>
  setStepRunning(running: boolean): void
  setProgress(progress: Record<string, unknown>): void
  pauseForFailure(): void
  waitWhilePaused(): Promise<void>
  aborted: boolean
  /** live 控制信息（live 模式起服务后回填） */
  port: number
  token: string
  url: string
  tokenHeader: string
  close(): Promise<void>
  consumeRearm?(): boolean
  noteStall?(record: StallRecord): void
}

/** 单步执行结果（executeStep 返回；runFlow 组装 StepRecord 的素材）。 */
export interface StepExecuteResult {
  ok: boolean
  ms: number
  detail: string
  retried: number
  dryRun: Record<string, unknown> | null
  stalled: StallRecord[]
  reason?: string
  expected?: unknown
  actual?: unknown
  snapshot?: StepSnapshot | null
}

/** executeRun 单遍结果（报告 + 退出码 + live 控制信息）。 */
export interface ExecuteRunResult {
  report: RunReport
  exitCode: 0 | 1 | 2
  control?: LiveControlInfo | null
  trafficExchanges?: TrafficExchange[]
}

/** 运行模式 / 步骤 phase 单源。 */
export type RunMode = 'batch' | 'dry-run' | 'live'
export type StepPhase = 'setup' | 'steps' | 'expected'

/** dry-run 定位探查三分判据素材（inspectTarget）。 */
export interface TargetInspectResult {
  total: number
  matched: number
  visible: number
}

/** progressProbe：DOM mutation 计数探针（stalled 检测与 transition quietMs 共用）。 */
export interface ProgressProbeResult {
  url: string | null
  mutations: number
  readyState: string | null
}

/** 诊断包 frames[] 条目（V3 R12）。 */
export interface DiagnosticsFrame {
  url: string
  name: string
  main: boolean
  visible: boolean
  visibleCount: number
  visibleSummary: string[]
  targetMatched?: boolean
}

/** 诊断探查包（diagnostics()；stalled / 失败诊断共用）。 */
export interface DiagnosticsSnapshot {
  url: string | null
  readyState: string | null
  requestsTail: Array<Record<string, unknown>>
  inFlight: boolean
  visibleCount: number
  visibleSummary: string[]
  consoleErrors: ConsoleErrorEntry[]
  frames: DiagnosticsFrame[]
}

/** console / pageerror 条目（红act 后文本）。 */
export interface ConsoleErrorEntry {
  type: 'console' | 'pageerror'
  text: string
  ts: number
}

/** 假时钟面（page.clock；V4 F3）。 */
export interface ClockLike {
  install(o?: { time?: number | string }): Promise<void>
  fastForward(ms: number): Promise<void>
  runFor(ms: number): Promise<void>
  pauseAt(time: number | string): Promise<void>
  resume(): Promise<void>
}

/** 执行器 emit 的旁路事件（经 writer 落事件流）。 */
export type ExecutorEmitPayload =
  | { type: 'request'; url: string; method: string; status: number }
  | { type: 'console-error'; channel: 'console' | 'pageerror'; text: string }

/**
 * Playwright 执行器接口：EXECUTOR_METHODS 25 必需 + 按能力可选方法（dispatch 按需 typeof 探测，
 * 缺方法报 not-implemented）。playwright 模块完整实现；测试可只实现必需面。
 */
export interface SmokeExecutor {
  // ── EXECUTOR_METHODS 必需面 ──
  goto(op: GotoStep, ctx: StepContext): Promise<string>
  click(op: ClickStep, ctx: StepContext): Promise<string>
  move(op: MoveStep, ctx: StepContext): Promise<string>
  input(op: InputStep, ctx: StepContext): Promise<string>
  type(op: TypeStep, ctx: StepContext): Promise<string>
  key(op: KeyStep, ctx: StepContext): Promise<string>
  selectOption(op: SelectOptionStep, ctx: StepContext): Promise<string>
  upload(op: UploadStep, ctx: StepContext): Promise<string>
  scroll(op: ScrollStep, ctx: StepContext): Promise<string>
  wait(op: WaitStep, ctx: StepContext): Promise<string>
  waitGone(op: WaitGoneStep, ctx: StepContext): Promise<string>
  assert(op: AssertStep, ctx: StepContext): Promise<string>
  evaluate(op: EvaluateStep, ctx: StepContext): Promise<{ detail: string; value: unknown }>
  request(op: RequestStep, ctx: StepContext): Promise<string>
  mock(op: MockStep, ctx: StepContext): Promise<string>
  inspectTarget(op: InspectTargetArgs, ctx?: StepContext): Promise<TargetInspectResult>
  progressProbe(): Promise<ProgressProbeResult>
  getNetworkState(): Promise<NetworkStateSnapshot>
  startTracing(): Promise<string>
  stopTracing(absPath: string): Promise<boolean>
  setViewport(op: SetViewportStep, ctx: StepContext): Promise<string>
  screenshotTo(absPath: string, options?: { fullPage?: boolean; frame?: unknown; showScrollbars?: boolean }): Promise<string>
  diagnostics(opts?: { target?: unknown }): Promise<DiagnosticsSnapshot>
  getNetworkSummary(): { total: number; requests: RequestSummary[] }
  getConsoleErrors(): ConsoleErrorEntry[]
  // ── 能力可选面（typeof 探测后调用）──
  transition?(op: TransitionStep, ctx: StepContext): Promise<string>
  mockRelease?(op: MockReleaseStep, ctx: StepContext): Promise<string>
  flushHeldRequests?(): Promise<void>
  clockApi?(): ClockLike
  clockInstall?(op: ClockInstallStep, ctx?: StepContext): Promise<string>
  clockFastForward?(op: ClockFastForwardStep, ctx?: StepContext): Promise<string>
  clockRunFor?(op: ClockRunForStep, ctx?: StepContext): Promise<string>
  clockPauseAt?(op: ClockPauseAtStep, ctx?: StepContext): Promise<string>
  clockResume?(ctx?: StepContext): Promise<string>
  addInitScript?(op: AddInitScriptStep, ctx: StepContext): Promise<string>
  apiCapture?(op: ApiCaptureStep, ctx?: StepContext): Promise<string>
  apiAssert?(op: ApiAssertStep, ctx: StepContext): Promise<string>
  netAssert?(op: NetAssertStep, ctx: StepContext): Promise<string>
  getRequestSequence?(): Promise<{ entries: Array<Record<string, unknown>>; mocks: MockRecord[] }>
  getTrafficExchanges?(): TrafficExchange[]
  getPerf?(): Promise<PerfReportMaterial | null>
  getTransitions?(): { transitions: TransitionEntry[]; clockDistorted: boolean } | null
  currentUrl?(): Promise<string | null>
  dispose?(): void
  // ── P0 能力组（capabilities.cts；0.11 引擎补齐八族）──
  download?(op: DownloadStep, ctx: StepContext): Promise<{ detail: string; filename: string; size: number }>
  expectPopup?(op: ExpectPopupStep, ctx: StepContext): Promise<string>
  switchPage?(op: SwitchPageStep, ctx?: StepContext): Promise<string>
  closePage?(op: ClosePageStep, ctx?: StepContext): Promise<string>
  drag?(op: DragStep, ctx: StepContext): Promise<string>
  clipboardWrite?(op: ClipboardWriteStep, ctx?: StepContext): Promise<string>
  clipboardAssert?(op: ClipboardAssertStep, ctx?: StepContext): Promise<string>
  expectDialog?(op: ExpectDialogStep, ctx: StepContext): Promise<string>
  streamCapture?(op: StreamCaptureStep, ctx?: StepContext): Promise<string>
  streamAssert?(op: StreamAssertStep, ctx: StepContext): Promise<string>
}

/** executorFactory 入参（runFlow 组装、适配器 handle 提供）。 */
export interface ExecutorFactoryArgs {
  page: Page
  baseUrl?: string
  onEvent?: (payload: ExecutorEmitPayload) => void
  flow?: FlowDefinition
  flowOutDir?: string
  runIndex?: number
}

/** 适配器 launch(opts) 入参（runFlow 透传，F2 第二批收口）。适配器签名统一 `opts: Record<string, unknown>`，
 * 内部 `as AdapterLaunchOptions` 一次窄断言后按本契约取字段（strictFunctionTypes 下箭头属性参数逆变，收紧参数会破坏 shared.adapter 赋值）。 */
export interface AdapterLaunchOptions {
  flow: FlowDefinition
  keep: boolean
  mode: RunMode
  video: boolean
  outDir: string
  /** CLI --storage-state（文件路径字符串）或环境变量解析后的对象（V3 R8） */
  storageState?: unknown
  saveState?: string
  /** CLI --header 注入的 context 级请求头 */
  extraHTTPHeaders?: Array<{ name: string; value: string }>
}

/** Electron 主进程侧窗口最小面（electronVideo capturePage 兜底 evaluate 用；不依赖 electron 类型包）。 */
export interface ElectronWindowLike {
  webContents: {
    getURL(): string
    invalidate(): void
    capturePage(): Promise<{ toJPEG(quality: number): Buffer }>
  }
}

/** Electron 线录屏 capturePage 兜底用 electronApp 最小面（playwright-core 的 ElectronApplication.evaluate
 * 回调首参依赖 `typeof import('electron')`，本仓库无 electron 依赖时不实例化该类型）。 */
export interface ElectronAppLike {
  evaluate<R, A>(pageFunction: (electron: { BrowserWindow: { getAllWindows(): ElectronWindowLike[] } }, arg: A) => R, arg: A): Promise<R>
}

// ─────────────────────────────────────────────────────────────────────────────
// ③ 报告与事件流
// ─────────────────────────────────────────────────────────────────────────────

/** 环境检查清单条目（preflight / env 失败报告）。 */
export interface EnvCheckItem {
  check: string
  ok: boolean
  hint: string
  skipped?: boolean
}

/** 失败步诊断包（step-fail 附带；captureSnapshot 组装）。 */
export interface StepSnapshot {
  step: number
  url: string | null
  readyState: string | null
  requestsTail: Array<Record<string, unknown>>
  inFlight: boolean
  visibleCount: number
  visibleSummary: string[]
  consoleErrors: ConsoleErrorEntry[]
  frames: DiagnosticsFrame[]
  screenshot: string | null
}

/** dry-run pending 条目（三分判据）。 */
export interface DryRunPendingItem {
  index: number
  op: string
  target?: string
  classification: 'loading' | 'cascade'
  detail: string
  [field: string]: unknown
}

/** 报告 steps[] 条目（executeRun 组装；use 溯源 / expected 标注按需出现）。 */
export interface StepRecord {
  index: number
  op: string
  ok: boolean
  ms: number
  detail: string
  phase: 'setup' | 'steps' | 'expected'
  /** F5 溯源：use 展开产出的步骤带节点信息 */
  use?: string
  useSeq?: number
  useParams?: Record<string, unknown>
  useMeta?: { probe?: { recipeId: string; patternId: string; selector: string | null } }
  /** expected 检查项可读结论 */
  label?: string
  message?: string
  retried?: number
  dryRun?: Record<string, unknown>
  stalled?: boolean
  /** 失败步附加面 */
  reason?: string
  expected?: unknown
  actual?: unknown
  snapshot?: StepSnapshot
}

/** --repeat runs[] 条目。 */
export interface RepeatRunSummary {
  run: number
  pass: boolean
  failedStep: number | null
  exitCode: 0 | 1 | 2
  durationMs: number
}

/** --repeat 汇总块（combineRepeatReports 组装）。 */
export interface RepeatSummary {
  count: number
  consistent: boolean
  runs: RepeatRunSummary[]
  steps: Array<{ index: number; op: string; minMs: number; maxMs: number }>
}

/**
 * 报告 JSON（smoke-report v1）编译期镜像；runtime 组装真源在 report.cts buildReport。
 * 多数扩展字段按需出现（网络断言 / perf / transitions / 环境标识等），index signature 兜底。
 */
export interface RunReport {
  kind: 'smoke-report'
  version: number
  flow: string
  target: string | null
  pass: boolean
  env: boolean
  mode: 'batch' | 'dry-run' | 'live'
  envChecks: EnvCheckItem[]
  failedStep: number | null
  steps: StepRecord[]
  network: { total: number; requests: Array<Record<string, unknown>> }
  consoleErrors: ConsoleErrorEntry[]
  screenshots: string[]
  trace: string | null
  video: string | null
  durationMs: number
  description?: string
  expected?: string
  expectedChecks?: ExpectedCheck[]
  repeat?: RepeatSummary
  pending?: DryRunPendingItem[]
  stalled?: Array<Record<string, unknown>>
  stopped?: boolean
  requestSequence?: import('../netassert/reportSection.cjs').RequestSequence
  perf?: ReportPerfBlock
  throttle?: Record<string, unknown>
  transitions?: TransitionEntry[]
  reportName?: string
  envLabel?: string
  baseUrl?: string
  authSource?: string
  extraHeaders?: Array<{ name: string; value: string }>
  scenarioTypes?: string[]
  [field: string]: unknown
}

/** 事件流 LiveEvent（by type discriminated union；引擎 + 执行器旁路事件全集）。 */
export type LiveEvent =
  | { type: 'started'; mode: string; totalSteps: number; repeat?: number }
  | { type: 'step-start'; stepIndex: number; totalSteps: number; op: string; phase: string; target?: string }
  | { type: 'step-waiting'; stepIndex: number; totalSteps: number; op: string; elapsedMs: number }
  | { type: 'step-ok'; stepIndex: number; totalSteps: number; op: string; ms: number; detail: string; retried?: number }
  | {
      type: 'step-fail'
      stepIndex: number
      totalSteps: number
      op: string
      phase: string
      reason: string
      detail: string
      retried?: number
      expected?: unknown
      actual?: unknown
      target?: string
      snapshot: StepSnapshot | null
    }
  | {
      type: 'stalled'
      stepIndex: number
      totalSteps: number
      op: string
      phase: string
      reason: string
      detail: string
      snapshot: StepSnapshot | null
    }
  | { type: 'request'; url: string; method: string; status: number }
  | { type: 'console-error'; channel: 'console' | 'pageerror'; text: string }
  | {
      type: 'done'
      pass: boolean
      env: boolean
      failedStep: number | null
      durationMs: number
      screenshot: string | null
      trace: string | null
      video: string | null
      stopped?: boolean
      error?: string
    }

/** runFlow 入参（bin / live / MCP / export 共用；库调用只填 adapter）。 */
export interface RunFlowOptions {
  adapter?: RunFlowSharedContext['adapter']
  cwd?: string
  outDir?: string
  /** V2 需求分组：slug | 'tmp'；缺省 V1 布局 */
  group?: string | null
  mode?: RunMode
  keep?: boolean
  repeat?: number
  heartbeatMs?: number
  retryDelayMs?: number
  trace?: boolean
  storageState?: unknown
  saveState?: boolean | string
  controlPort?: number
  onControlReady?: (info: LiveControlInfo) => void
  closeTimeoutMs?: number
  networkSettleTimeoutMs?: number
  stream?: { write: (chunk: string) => unknown } | null
  executorFactory?: (args: ExecutorFactoryArgs) => SmokeExecutor
  stepIntervalMs?: number
  reportName?: string
  envLabel?: string
  params?: Record<string, unknown>
  extraHeaders?: Array<{ name: string; value: string }> | Record<string, string>
  skipPreflight?: boolean
  video?: boolean
  stepLibraryFiles?: string[]
  stepProvenance?: StepProvenance[]
  /** env:<名> 解析用的进程环境层 */
  env?: Record<string, string | undefined>
  reportHtml?: boolean
  reportStyle?: 'full' | 'data-table'
  reportRows?: 'detail' | 'summary'
  reportColumns?: unknown
  exportConfigColumns?: unknown
  [field: string]: unknown
}

/** runFlow 返回（报告落盘路径 + repeat runs + 契约文档路径）。 */
export interface RunFlowResult {
  report: RunReport
  exitCode: 0 | 1 | 2
  reportPath: string
  livePath: string
  flowOutDir: string
  runs: ExecuteRunResult[]
  control?: LiveControlInfo | null
  apiDocFiles?: { jsonPath: string; htmlPath: string }
}

/** 事件写入器（eventWriter.cts）。 */
export interface EventWriterLike {
  emit: (payload: Record<string, unknown>) => void
  close: () => void
}

// ─────────────────────────────────────────────────────────────────────────────
// ③b MCP 工具层契约（动态 JSON 边界：args 统一 Record 面，产物 / run 记录收结构）
// ─────────────────────────────────────────────────────────────────────────────

/** MCP 工具入参（协议层已校验为对象；字段面在各工具 inputSchema）。 */
export type McpToolArgs = Record<string, unknown>

/** MCP 工具上下文（bin/mcp.cjs 传 { cwd }）。 */
export interface McpCtx {
  cwd: string
}

/** 本机报告页服务面（reportServer.cts；工具层只消费 ensure / urlFor / baseUrl / close）。 */
export interface McpReportState {
  ensure(): Promise<unknown>
  urlFor(rel: string): string | null
  baseUrl(): string | null
  close(): void
}

/** 产物地址对象（path / absPath / fileUrl 恒有；url 需报告页服务已启）。 */
export interface McpArtifactAddress {
  path: string
  absPath: string
  fileUrl: string
  url: string | null
}

/** 后台 run 注册表条目（execTools.startRun 组装）。 */
export interface McpRunRecord {
  runId: string
  flow: string
  group: string | null
  reportBase: string
  pid: number | undefined
  alive: boolean
  exitCode: number | null
  logAbs: string
  logPath: string
  exitPromise: Promise<unknown>
  startedAt: string
  reportRel?: string
  eventsRel?: string
  htmlRel?: string
  error?: string
}

/** 后台 run 注册表（每个 MCP server 实例一份）。 */
export interface McpRunState {
  runs: Map<string, McpRunRecord>
  latestByFlow: Map<string, McpRunRecord>
}

/** 后台 run 状态摘要（客户端可见面）。 */
export interface McpRunStatus {
  runId: string
  pid: number | undefined
  alive: boolean
  exitCode: number | null
  logPath: string
  logTail?: string
}

/** 事件流增量读取结果（smoke_read_events / smoke_wait_flow 共用）。 */
export interface McpEventsResult {
  path: string
  fileSizeBytes: number
  events: LiveEvent[]
  nextOffset: number
  truncated: boolean
  hasDone: boolean
  brokenLines?: number
  run?: McpRunStatus
}

/** MCP 工具目录条目（tools.cts；handler 返回值序列化为 content[0].text）。 */
export interface McpToolDef {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  annotations?: Record<string, boolean>
  handler: (args: McpToolArgs, ctx: McpCtx) => unknown
}

// ─────────────────────────────────────────────────────────────────────────────
// ④ 编排共享上下文
// ─────────────────────────────────────────────────────────────────────────────

/** live 控制通道就绪信息（onControlReady 回调入参）。 */
export interface LiveControlInfo {
  port: number
  token: string
  url: string
  header: string
}

/** 步骤库 use 溯源（F5；expandFlowSteps 回传）。 */
export interface StepProvenance {
  use: string
  seq: number
  params: Record<string, unknown>
  meta?: { probe?: { recipeId: string; patternId: string; selector: string | null } }
}

/**
 * executeRun(flow, shared) 的共享上下文（runFlow 组装；30+ 字段收口）。
 * repeat 时 runIndex / totalRuns / keep 每遍覆盖。
 */
export interface RunFlowSharedContext {
  adapter: {
    name: string
    launch: (opts: Record<string, unknown>) => Promise<{ page: Page; close: () => Promise<void>; baseUrl?: string }>
    baseUrl?: string
    preflight?: () => Promise<EnvCheckItem[]>
    castLocale?: (page: Page, locale: string) => Promise<void>
    anyTarget?: boolean
  }
  mode: 'batch' | 'dry-run' | 'live'
  cwd: string
  flowName: string
  flowOutDir: string
  livePath: string
  stream: { write: (chunk: string) => unknown } | null
  keep?: boolean
  heartbeatMs: number
  retryDelayMs: number
  executorFactory: (args: ExecutorFactoryArgs) => SmokeExecutor
  traceRequested: boolean
  video: boolean
  stepIntervalMs?: number
  storageState?: unknown
  saveState?: boolean | string
  controlPort?: number
  onControlReady?: (info: LiveControlInfo) => void
  closeTimeoutMs?: number
  networkSettleTimeoutMs?: number
  envLabel?: string
  stepLibraryFiles?: string[]
  stepProvenance?: StepProvenance[]
  reportName?: string
  authSource?: string
  params?: Record<string, unknown>
  extraHeaders: Array<{ name: string; value: string }>
  skipPreflight: boolean
  /** repeat 每遍覆盖 */
  runIndex?: number
  totalRuns?: number
}

// 重新导出 playwright-core 类型，供主链路引用时收敛到本单源
export type {
  Page,
  PWRequest,
  PWResponse,
  Frame,
  Route,
  PWWebSocket,
  ConsoleMessage,
  Download,
  Dialog,
}

// lib 层编译期面（getNetworkSummary 返回；RequestSummary 真源在 lib/network.cts）
export type { RequestSummary }
