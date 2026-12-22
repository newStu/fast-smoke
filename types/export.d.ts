/**
 * fast-smoke — 通用冒烟流程 Runner 公共核：程序化接入类型声明。
 *
 * 对应运行时入口 `src/export.cjs`；契约同 README「flow 文件（契约 v1）」与报告 `smoke-report` v1。
 * 手写声明（零构建，2026-12-21 类型面方案 A 档）；宽松处用 any，不为类型改运行时行为。
 * 改公共核对外接口（export.cjs / flow 契约 / 报告字段）时同步本文件，并跑 `npm run typecheck`。
 */

/** 三态退出码：0 pass / 1 功能失败或校验失败 / 2 环境起不来。 */
export type ExitCode = 0 | 1 | 2

/** flow 顶层可选步骤（契约 v1；与 scripts/flows/*.json 逐字段对应）。 */
export interface SmokeOp {
  op: string
  /** goto / click / input / assert / wait / waitGone / evaluate / request / mock / screenshot / sleep / log / key / move / selectOption / upload / scroll / setViewport */
  target?: string
  url?: string
  path?: string
  value?: string
  name?: string
  ms?: number
  label?: string
  js?: string
  save?: string
  message?: string
  key?: string
  modifiers?: string[]
  status?: number
  atLeast?: number
  timeout?: number
  method?: string
  urlPattern?: string
  action?: 'abort' | 'fulfill'
  json?: unknown
  bodyFile?: string
  clear?: boolean
  exists?: boolean
  hidden?: boolean
  text?: string
  contains?: string
  count?: number
  state?: 'visible' | 'existent'
  index?: number
  double?: boolean
  button?: 'left' | 'right'
  offset?: { x: number; y: number }
  to?: 'top' | 'bottom'
  x?: number
  y?: number
  width?: number
  height?: number
  files?: string[]
  pressEnter?: boolean
  optionTarget?: string
  fullPage?: boolean
  [key: string]: unknown
}

/** flow 文件（契约 v1）。`kind:'smoke-flow'`、`version:1`；validateFlow 会全量校验。 */
export interface SmokeFlow {
  kind: string
  version: number
  /** 安全文件名 /^[A-Za-z0-9][A-Za-z0-9._-]*$/；报告与产物目录名 */
  name: string
  /** 必须等于适配器 name（anyTarget 适配器免校验） */
  target?: string
  locale?: string
  baseUrl?: string
  viewport?: { width: number; height: number }
  stopOnFailure?: boolean
  waitTimeout?: number
  stallAfter?: number
  settledQuiet?: number
  stepInterval?: number
  /** 人可读预期结果文本（允许测试给的模糊原文） */
  expected?: string
  /** 只读检查 op（assert / evaluate / request），steps 后自动执行，全部通过才 pass:true */
  expectedChecks?: SmokeOp[]
  trace?: boolean
  setup?: SmokeOp[]
  steps: SmokeOp[]
}

/** 预检清单条目：任一 ok:false → env:true + 退出码 2。 */
export interface EnvCheck {
  check: string
  ok: boolean
  hint: string
  /** V3 R9：--skip-preflight 跳过预检的标注 */
  skipped?: boolean
  /** V3 R9：探测失败分类（dns / refused / timeout / tls / reset / gateway-4xx / gateway-5xx / other） */
  errorCategory?: string
  attempts?: number
}

/** 失败步 / stalled 附的诊断包快照。 */
export interface Snapshot {
  step: number
  url: string | null
  readyState: string | null
  requestsTail: unknown[]
  inFlight: boolean
  visibleCount: number
  visibleSummary: string[]
  consoleErrors: string[]
  screenshot: string | null
}

/** 报告 steps[] 条目。 */
export interface ReportStep {
  index: number
  op: string
  ok: boolean
  ms: number
  detail: string
  phase: 'setup' | 'steps' | 'expected'
  retried?: number
  dryRun?: { classification: string; matched?: number; visible?: number; reason?: string }
  stalled?: boolean
  reason?: string
  expected?: unknown
  actual?: unknown
  snapshot?: Snapshot
}

/** dry-run 分诊条目（0 matches 三分判据：loading / cascade / suspect）。 */
export interface PendingItem {
  index: number
  op: string
  target: string
  classification: 'loading' | 'cascade'
  detail: string
}

/** stalled 记录。 */
export interface StalledRecord {
  stepIndex: number
  op: string
  phase: string
  atMs: number
  stallAfterMs: number
  snapshot: Snapshot
}

/** 报告 `smoke-report` v1（smoke-out/<flow名>.json）。 */
export interface SmokeReport {
  kind: string
  version: number
  flow: string
  target: string
  pass: boolean
  env: boolean
  mode: 'batch' | 'dry-run' | 'live'
  envChecks: EnvCheck[]
  failedStep: number | null
  steps: ReportStep[]
  network: { total: number; requests: unknown[] }
  consoleErrors: string[]
  screenshots: string[]
  trace: string | null
  video: string | null
  durationMs: number
  pending?: PendingItem[]
  stalled?: StalledRecord[]
  stopped?: true
  repeat?: {
    count: number
    consistent: boolean
    runs: Array<{ pass: boolean; exitCode: ExitCode; durationMs: number }>
    steps: Array<{ index: number; op: string; minMs: number; maxMs: number }>
  }
  expected?: string
  expectedChecks?: Array<{ op: string; ok: boolean; detail?: string }>
  /** V3 R8：CLI --header 注入的请求头（只记头名，值固定 ***） */
  extraHeaders?: Array<{ name: string; value: '***' }>
  /** V3 R6：环境标识（按需出现） */
  reportName?: string
  envLabel?: string
  baseUrl?: string
  authSource?: string
}

/** 适配器 launch 返回值：已连且就绪的 Playwright page + 关闭函数（必须杀整棵进程树）。 */
export interface AdapterHandle {
  page: any
  baseUrl?: string
  close: () => Promise<void> | void
}

/** 适配器契约（defineAdapter 入参 = 返回值；零项目知识，项目知识全在适配器文件里）。 */
export interface SmokeAdapter {
  /** flow.target 校验用；anyTarget:true 时免校验（远程线） */
  name: string
  anyTarget?: boolean
  baseUrl?: string
  /** 启动前逐项查前置；任一失败 → env:true + envChecks + exit 2，不启动浏览器 */
  preflight?: () => Promise<EnvCheck[]> | EnvCheck[]
  /** 起浏览器 / Electron；video:true 时浏览器线给 context 加 recordVideo */
  launch: (opts: { flow: SmokeFlow; keep: boolean; mode: string; video: boolean; outDir: string; storageState?: string | Record<string, unknown>; saveState?: string; extraHTTPHeaders?: Array<{ name: string; value: string }> }) => Promise<AdapterHandle>
  /** 可选；flow 写 locale 但未实现 → 校验期报错 */
  castLocale?: (page: any, locale: string) => Promise<void> | void
}

/** executor 抽象面（适配器 launch 返回 page 后由公共核注入；一般无需自己实现）。 */
export interface SmokeExecutor {
  [key: string]: any
}

/** runFlow options（全部可选，见 README「完整用法」）。 */
export interface RunFlowOptions {
  adapter: SmokeAdapter
  cwd?: string
  outDir?: string
  mode?: 'batch' | 'dry-run' | 'live'
  keep?: boolean
  repeat?: number
  heartbeatMs?: number
  retryDelayMs?: number
  trace?: boolean
  storageState?: string
  saveState?: string
  /** V3 R8：--header 注入的请求头（数组或对象；值不会进报告 / 日志） */
  extraHeaders?: Array<{ name: string; value: string }> | Record<string, string>
  /** V3 R7：运行时参数（inline flow 的 ${var} 插值来源，校验期视为已定义变量） */
  params?: Record<string, string>
  /** V3 R8：--storage-state env:<名> 读取用的环境变量表（缺省 process.env） */
  env?: Record<string, string | undefined>
  /** V3 R9：--skip-preflight 逃生口（跳过预检，报告 envChecks 带跳过标注） */
  skipPreflight?: boolean
  envLabel?: string
  reportName?: string
  stepLibraryFiles?: string[]
  controlPort?: number
  onControlReady?: (control: { port: number; token: string; url: string; header: string }) => void
  stream?: { write: (chunk: string) => void } | null
  executorFactory?: (args: { page: any; baseUrl?: string; onEvent: (payload: Record<string, unknown>) => void; flow: SmokeFlow }) => SmokeExecutor
  reportHtml?: boolean
  stepIntervalMs?: number
  closeTimeoutMs?: number
  networkSettleTimeoutMs?: number
  video?: boolean
}

/** live 控制通道信息（--live 就绪时回调 / 返回值里带）。 */
export interface LiveControl {
  port: number
  token: string
  url: string
  header: string
}

/** runFlow 返回值。 */
export interface RunFlowResult {
  report: SmokeReport
  exitCode: ExitCode
  reportPath: string
  livePath: string
  flowOutDir: string
  runs: Array<{ report: SmokeReport; exitCode: ExitCode; control?: LiveControl }>
  control?: LiveControl
}

export interface ValidationIssue {
  [key: string]: unknown
}

/** 远程线内置适配器选项（零项目文件直连测试环境）。 */
export interface RemoteAdapterOptions {
  baseUrl: string
  [key: string]: unknown
}

/** playwright ffmpeg 解析结果（--video 前置检测；缺时 hint 给安装命令）。 */
export interface FfmpegResolution {
  ok: boolean
  hint?: string
  [key: string]: unknown
}

/** 归一为 SmokeError；未知错误按 classifyPlaywrightError 分类。 */
export declare class SmokeError extends Error {
  kind: string
  message: string
  retried?: number
  expected?: unknown
  actual?: unknown
  target?: string
  dryRun?: unknown
  constructor(kind: string, message: string, extra?: Record<string, unknown>)
}

/** flow 校验失败（validateFlow !ok 时抛；errors 为格式化清单）。 */
export declare class FlowValidationError extends Error {
  errors: string[]
  constructor(errors: string[])
}

/** 契约常量：'smoke-flow' */
export const FLOW_KIND: string
/** 契约常量：1 */
export const FLOW_VERSION: number
/** 契约常量：'smoke-report' */
export const REPORT_KIND: string
/** 契约常量：1 */
export const REPORT_VERSION: number
/** op 定义表（op 名 → 字段契约，纯数据） */
export const OP_DEFS: Record<string, Record<string, unknown>>
/** executor 抽象面方法名清单（冻结） */
export const EXECUTOR_METHODS: readonly string[]
/** 错误 kind 清单（冻结） */
export const ERROR_KINDS: readonly string[]

/** 适配器契约定义：透传入参对象并做形状校验（不起进程）。 */
export function defineAdapter(adapter: SmokeAdapter): SmokeAdapter
/** 判断对象是否满足适配器形状（defineAdapter 的返回值）。 */
export function isAdapterShape(value: unknown): boolean
/** 断言 executor 形状，不满足抛错（runFlow 内部使用；测试注入自定义 executor 时复用）。 */
export function assertExecutorShape(executor: unknown): void

/** 内置远程环境适配器：headless Edge 直连测试环境，自带可达性 preflight。 */
export function createRemoteAdapter(options: RemoteAdapterOptions): SmokeAdapter

/** flow 全量校验（纯函数，不启动任何进程）；!ok 时 errors 为条目数组。 */
export function validateFlow(flow: SmokeFlow, opts?: { adapterName?: string; adapterHasCastLocale?: boolean; paramKeys?: string[] }): { ok: boolean; errors: ValidationIssue[] }
/** 校验错误格式化为人可读清单（validateFlow !ok 后给用户看）。 */
export function formatValidationErrors(errors: ValidationIssue[]): string[]

/**
 * 运行一份已校验的 flow（完整环境生命周期；repeat N 每遍完整重启，只比结论）。
 * 报告落 <outDir>/<flow名>.json；事件流落 <outDir>/<flow名>.live.jsonl。
 */
export function runFlow(flow: SmokeFlow, options: RunFlowOptions): Promise<RunFlowResult>

/** --video 前置：按 playwright-core browsers.json 的 ffmpeg revision 精确检测。 */
export function resolvePlaywrightFfmpeg(): FfmpegResolution

/** 组装 `smoke-report` v1 报告对象（纯函数，不落盘）。 */
export function buildReport(input: Record<string, unknown>): SmokeReport
/** 报告 → 三态退出码（0 pass / 1 功能失败 / 2 环境）。 */
export function exitCodeForReport(report: SmokeReport): ExitCode
/** repeat 汇总：steps[] 逐项取 min/max ms，结论不一致整体 fail。 */
export function combineRepeatReports(runs: Array<{ report: SmokeReport; exitCode: ExitCode }>, count: number): { report: SmokeReport; exitCode: ExitCode }
/** 报告落盘（JSON.stringify 缩进 2；目录不存在自动建）。 */
export function writeReport(report: SmokeReport, filePath: string): void
/** repeat steps[] 每步耗时统计（min/max，按 index 聚合）。 */
export function summarizeStepMs(steps: ReportStep[]): Array<{ index: number; op: string; minMs: number; maxMs: number }>
/** 值描述（报告 detail 用；对象 JSON 化并截断）。 */
export function describeValue(value: unknown): string
