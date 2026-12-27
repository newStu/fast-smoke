/**
 * 页面加载性能板块（fast-smoke页面加载性能分析方案 F1/F2/F3 + V2 F-A/F-B）：
 * - 采集面：init script 源（首屏前注册 buffered PerformanceObserver 缓存 LCP / FCP / layout-shift /
 *   event timing / longtask）与页面内采集函数——两者必须自包含（不引用模块作用域），经序列化进页面；
 * - 契约面：flow.perf / flow.throttle 规格化（budget 键白名单 + 正数、slowestTopN 正整数、
 *   throttle 档位白名单 + 自定义互斥，校验期与运行期同源）；
 * - 判定面：budget 违规明细（导航级 violations 与 goto 步失败诊断共用；交互级 cls/inpMs 挂
 *   perf.interaction.violations，flow 收尾判定）；
 * - repeat 汇总：按 stepIndex 对齐取中位数、interaction 跨遍中位、重算 violations；data-table 列可读结论。
 * 纯函数零 I/O，node --test 直测。
 */

import C from '../constants.cjs'
import type { PerfMetrics, PerfNavigation, PerfReportMaterial, PerfInteraction, ReportPerfBlock, ThrottleSpec, BudgetViolation, RunReport } from '../types/internal.cjs'
type InteractionRaw = { supported: boolean; shifts: number[]; durations: number[]; longTasks: number; clsSupported?: boolean; inpSupported?: boolean; ltSupported?: boolean }
type PerfWindow = Window & { __smokePerfSeen?: InteractionRaw & {fcp: number[]; lcp: number[]} }
type MetricsInput = Record<string, unknown>
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** budget 可断言的导航级指标键（flowSchema 校验 / 运行期判定 / repeat 重算三处共用）。 */
const PERF_BUDGET_KEYS = ['ttfbMs', 'fcpMs', 'dclMs', 'loadMs', 'lcpMs', 'resourceCount', 'transferKB'] as const

/** budget 可断言的交互级指标键（V2 F-B：CLS / INP，采在 perf.interaction 下，flow 收尾判定）。 */
const PERF_INTERACTION_KEYS = ['cls', 'inpMs'] as const

/** schema 校验用全量白名单（导航级 + 交互级）。 */
const PERF_BUDGET_ALL_KEYS: string[] = [...PERF_BUDGET_KEYS, ...PERF_INTERACTION_KEYS]

/** 内置节流档位名单（schema 白名单用；单源在 constants THROTTLE_PROFILES）。 */
const THROTTLE_PROFILE_NAMES = Object.keys(C.THROTTLE_PROFILES || {})

/** perf 展示用指标键（repeat 中位数聚合按这份逐项取；交互级单独聚合，不进导航逐条）。 */
const PERF_METRIC_KEYS = PERF_BUDGET_KEYS

/** flow 是否声明了 perf 能力（与 trace 同级：flow 顶层声明，无 CLI 开关——方案 F4 Q3）。 */
function flowUsesPerf(flow: unknown): boolean {
  return !!(isObject(flow) && flow.perf !== undefined && flow.perf !== null && flow.perf !== false)
}

/** flow.perf 规格化：`true` 等价 `{}`；未声明返回 null（执行器零开销路径）。budget 值按正数过滤
 * （校验期已拦非法值）。budget 收导航级 + 交互级键（V2 F-B）：budgetViolationsOf 按键归属分别查
 * nav 指标与 metrics.interaction，同一张表两处判定。 */
function perfSpecOf(flow: unknown): { budget: Record<string, number>; slowestTopN: number } | null {
  const raw = isObject(flow) ? flow.perf : undefined
  if (!flowUsesPerf(flow)) return null
  const obj = isObject(raw) ? raw : {}
  const budget: Record<string, number> = {}
  const rawBudget = isObject(obj.budget) ? obj.budget : {}
  for (const key of PERF_BUDGET_ALL_KEYS) {
    const value = rawBudget[key]
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) budget[key] = value
  }
  const slowestTopN = typeof obj.slowestTopN === 'number' && Number.isInteger(obj.slowestTopN) && obj.slowestTopN > 0
    ? obj.slowestTopN
    : C.DEFAULT_PERF_SLOWEST_TOP_N
  return { budget, slowestTopN }
}

/**
 * 首导航前 addInitScript 的注入源（方案 F1 + V2 F-B）：应用脚本执行前注册 buffered
 * PerformanceObserver，缓存 LCP / FCP / layout-shift / event timing / longtask 条目——整页导航会
 * 重建页面上下文，缓存天然按导航隔离。V2 口径（Q2/Q3/Q4 按倾向拍板）：CLS 简化求和
 * （hadRecentInput=false 条目 value 直加，非 Lighthouse session-window 分组）；INP 取交互事件
 * duration 的 p75 近似（durationThreshold 40，非正式「每交互最差事件 p75」）；longtask 只计数。
 */
function buildPerfInitScript(): string {
  return [
    '(() => {',
    '  try {',
    '    if (window.__smokePerfSeen) return',
    '    const seen = { lcp: [], fcp: [], shifts: [], durations: [], longTasks: 0 }',
    '    const record = (entry) => {',
    '      if (entry.entryType === "largest-contentful-paint") seen.lcp.push(entry.startTime)',
    '      else if (entry.entryType === "paint" && entry.name === "first-contentful-paint") seen.fcp.push(entry.startTime)',
    '      else if (entry.entryType === "layout-shift") { if (!entry.hadRecentInput) seen.shifts.push(entry.value) }',
    '      else if (entry.entryType === "event") seen.durations.push(entry.duration)',
    '      else if (entry.entryType === "longtask") seen.longTasks += 1',
    '    }',
    '    try {',
    '      const observer = new PerformanceObserver((list) => { for (const entry of list.getEntries()) record(entry) })',
    '      observer.observe({ type: "largest-contentful-paint", buffered: true })',
    '      observer.observe({ type: "paint", buffered: true })',
    '      try { observer.observe({ type: "layout-shift", buffered: true }); seen.clsSupported = true } catch (_err) { /* 老内核不支持：cls 按 null */ }',
    '      try { observer.observe({ type: "event", durationThreshold: 40, buffered: true }); seen.inpSupported = true } catch (_err) { /* 不支持：inpMs 按 null */ }',
    '      try { observer.observe({ type: "longtask" }); seen.ltSupported = true } catch (_err) { /* 不支持：计数按 null */ }',
    '    } catch (_err) { /* 老内核不支持 LCP observer：lcpMs 采不到按 null 展示 */ }',
    '    window.__smokePerfSeen = seen',
    '  } catch (_err) { /* 注入失败按无 perf 数据处理 */ }',
    '})()',
  ].join('\n')
}

/**
 * 页面内采集函数（page.evaluate 直传；方案 F1）：
 * Navigation Timing v2（ttfb / dcl / load，取 nav timing 而非 driver 侧等待耗时）+ observer 缓存的
 * FCP / LCP（取最后一条）+ resource 汇总（数量 / transferKB / 按 initiatorType 的最慢 topN）。
 * 已知口径坑（方案 F1 契约注记）：跨域资源与 mock fulfill 响应 transferSize=0 → transferKBApprox 标近似；
 * page.clock 假时钟接管 performance.now（非原生函数）→ clockDistorted 标失真。
 */
function collectPerfInPage(slowestTopN: number): PerfMetrics {
  const out: PerfMetrics = {
    clockDistorted: false,
    ttfbMs: null, fcpMs: null, dclMs: null, loadMs: null, lcpMs: null,
    resourceCount: 0, transferKB: 0, transferKBApprox: false,
    slowest: [],
  }
  try { out.clockDistorted = String(window.performance.now).indexOf('[native code]') < 0 } catch (_err) { /* 保持 false */ }
  try {
    const navs = performance.getEntriesByType ? performance.getEntriesByType('navigation') : []
    const nav = navs && navs.length ? navs[navs.length - 1] as PerformanceNavigationTiming : null
    if (nav) {
      if (nav.responseStart > 0) out.ttfbMs = Math.round(nav.responseStart)
      if (nav.domContentLoadedEventEnd > 0) out.dclMs = Math.round(nav.domContentLoadedEventEnd)
      if (nav.loadEventEnd > 0) out.loadMs = Math.round(nav.loadEventEnd)
    }
  } catch (_err) { /* nav timing 采不到按 null */ }
  try {
    const seen = (window as PerfWindow).__smokePerfSeen
    if (seen) {
      if (Array.isArray(seen.fcp) && seen.fcp.length) out.fcpMs = Math.round(seen.fcp[seen.fcp.length - 1])
      if (Array.isArray(seen.lcp) && seen.lcp.length) out.lcpMs = Math.round(seen.lcp[seen.lcp.length - 1])
    }
  } catch (_err) { /* observer 缓存取不到按 null */ }
  try {
    const resources = performance.getEntriesByType ? performance.getEntriesByType('resource') : []
    const rows: Array<{url: string; ms: number; kb: number; type: string}> = []
    let transferBytes = 0
    let approx = false
    for (const entry of (resources || []) as PerformanceResourceTiming[]) {
      const transferSize = entry.transferSize || 0
      if (!transferSize) approx = true
      rows.push({
        url: entry.name || '',
        ms: Math.round(Math.max(0, entry.responseEnd - entry.startTime)),
        kb: Math.round((transferSize / 1024) * 10) / 10,
        type: entry.initiatorType || '',
      })
      transferBytes += transferSize
    }
    out.resourceCount = rows.length
    out.transferKB = Math.round((transferBytes / 1024) * 10) / 10
    out.transferKBApprox = approx
    rows.sort((a, b) => b.ms - a.ms)
    out.slowest = rows.slice(0, Math.max(1, slowestTopN))
  } catch (_err) { /* resource 汇总失败保持空 */ }
  return out
}

/**
 * 交互类指标原始采集（V2 F-B，page.evaluate 直传）：读 init script 缓存的 layout-shift / event
 * timing / longtask 原始样本，p75 / 求和在 Node 侧做（percentileOf / interactionMetricsOf 可直测）。
 * supported 标记哪个 observer 注册成功——老内核采不到时对应指标按 null 而不是 0。
 */
function collectInteractionRawInPage(): InteractionRaw {
  const out: InteractionRaw = { supported: false, shifts: [], durations: [], longTasks: 0 }
  try {
    const seen = (window as PerfWindow).__smokePerfSeen
    if (!seen) return out
    out.supported = true
    if (Array.isArray(seen.shifts)) out.shifts = seen.shifts.slice()
    if (Array.isArray(seen.durations)) out.durations = seen.durations.slice()
    out.longTasks = Number(seen.longTasks) || 0
    out.clsSupported = seen.clsSupported === true
    out.inpSupported = seen.inpSupported === true
    out.ltSupported = seen.ltSupported === true
  } catch (_err) { /* 保持空样本 */ }
  return out
}

/** 分位数（最近秩法：ceil(ratio*n)-1，p75 与 Lighthouse 一致的取法）。 */
function percentileOf(values: number[], ratio: number): number {
  if (!values.length) return 0
  const sorted = values.slice().sort((a, b) => a - b)
  const idx = Math.max(0, Math.ceil(ratio * sorted.length) - 1)
  return sorted[idx]
}

/**
 * 交互原始样本 → 指标（V2 F-B）：cls = 无输入布局抖动 value 求和（Q2 简化口径，4 位小数）；
 * inpMs = 事件 duration p75（Q3 近似口径）；longTasks 只计数（Q4）。对应 observer 未支持 / 无样本
 * 时按 null（无真实交互的 flow inpMs 恒 null 属预期——INP 需要点击 / 输入才产生样本）。
 */
function interactionMetricsOf(raw: InteractionRaw | null | undefined): { cls: number | null; inpMs: number | null; longTasks: number | null } {
  const out: { cls: number | null; inpMs: number | null; longTasks: number | null } = { cls: null, inpMs: null, longTasks: null }
  if (!raw || raw.supported !== true) return out
  if (raw.clsSupported === true) out.cls = Math.round(raw.shifts.reduce((sum: number, v: number) => sum + v, 0) * 10000) / 10000
  if (raw.inpSupported === true && Array.isArray(raw.durations) && raw.durations.length) {
    out.inpMs = Math.round(percentileOf(raw.durations, 0.75))
  }
  if (raw.ltSupported === true) out.longTasks = raw.longTasks | 0
  return out
}

/**
 * 节流仿真规格化（V2 F-A）：字符串简写（Q1）等价 `{ profile }`；档位展开成 CDP 参数；
 * 校验期已拦 profile 与自定义互斥，这里按声明容错展开（非法声明返回 null 走无节流路径）。
 * 返回形状即报告顶层 throttle 署名（未声明返回 null，旧报告零变化）。
 */
function throttleSpecOf(flow: unknown): ThrottleSpec | null {
  const raw = isObject(flow) ? flow.throttle : undefined
  if (!raw) return null
  const base: Record<string, unknown> | null = typeof raw === 'string' ? { profile: raw } : (isObject(raw) ? raw : null)
  if (!base) return null
  const out: ThrottleSpec = {}
  const profileName = typeof base.profile === 'string' ? base.profile : null
  const profile = profileName && C.THROTTLE_PROFILES ? (C.THROTTLE_PROFILES as Record<string, ThrottleSpec>)[profileName] : null
  if (profile) {
    out.profile = profileName
    if (profile.offline === true) out.offline = true
    else {
      out.latency = profile.latency
      out.download = profile.download
      out.upload = profile.upload
    }
  } else if (!profileName) {
    // 无档位声明：吃自定义值（校验期保证类型，这里只收数字）
    if (typeof base.latency === 'number') out.latency = base.latency
    if (typeof base.download === 'number') out.download = base.download
    if (typeof base.upload === 'number') out.upload = base.upload
  }
  if (typeof base.cpu === 'number' && base.cpu > 0) out.cpu = base.cpu
  return Object.keys(out).length ? out : null
}

/** budget 违规明细（导航级 violations 与 goto 步失败诊断共用同一份；交互级键查 metrics.interaction 下；指标未采到不判）。 */
function budgetViolationsOf(metrics: MetricsInput, budget: Record<string, number> | null): Array<{ metric: string; budget: number; actual: number }> {
  const violations: Array<{ metric: string; budget: number; actual: number }> = []
  if (!budget || !metrics) return violations
  for (const key of PERF_BUDGET_KEYS) {
    if (budget[key] === undefined) continue
    const actual = metrics[key]
    if (typeof actual !== 'number') continue
    if (actual > budget[key]) violations.push({ metric: key, budget: budget[key], actual })
  }
  const interaction = metrics && typeof metrics.interaction === 'object' && metrics.interaction !== null ? metrics.interaction : null
  if (interaction) {
    for (const key of PERF_INTERACTION_KEYS) {
      if (budget[key] === undefined) continue
      const actual = (interaction as Record<string, unknown>)[key]
      if (typeof actual !== 'number') continue
      if (actual > budget[key]) violations.push({ metric: key, budget: budget[key], actual })
    }
  }
  return violations
}

/** 中位数（偶数个取中间两值均分）。 */
function medianOf(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/**
 * 执行器采集结果 → 报告 perf 字段（方案 F3 + V2 F-B，按需出现）：
 * budget 只在配置过时出现；navigations 为空（dry-run / 无 goto / 采集全败）不产出字段。
 * interaction（V2）：采到挂对象（cls / inpMs / longTasks 未采到的键为 null，budget 对 null 不判）、
 * 未采到（离屏无渲染帧 / evaluate 失败）挂 null；交互超预算挂 interaction.violations（flow 收尾判定，
 * 无步骤可归，runFlow 据此把 pass 翻失败）。
 */
function perfReportFieldOf(flow: unknown, collected: PerfReportMaterial | null): ReportPerfBlock | undefined {
  if (!collected || !Array.isArray(collected.navigations) || !collected.navigations.length) return undefined
  const spec = perfSpecOf(flow)
  const budget = spec && Object.keys(spec.budget).length ? { ...spec.budget } : undefined
  const interaction: ReportPerfBlock['interaction'] = collected.interaction === undefined ? null : collected.interaction
  if (interaction && budget) {
    const violated = budgetViolationsOf({ interaction }, budget)
    if (violated.length) interaction.violations = violated
  }
  return {
    ...(budget ? { budget } : {}),
    clockDistorted: collected.clockDistorted === true,
    transferKBApprox: collected.navigations.some((nav) => nav.transferKBApprox === true),
    interaction,
    navigations: collected.navigations,
  }
}

/**
 * repeat 汇总（方案 F3）：perf 展示取跨遍中位数——按 stepIndex 对齐各遍 navigation，
 * 逐指标取中位数后重算 violations；slowest 取 loadMs 为中位那一遍的明细（资源序列不做逐项中位）。
 * 遍数不一致（提前中止）对齐不上的条目丢弃；clockDistorted / transferKBApprox 任一遍为真即为真。
 * 无 perf 数据的 reports 返回 undefined（combineRepeatReports 回落第一遍原值）。
 */
function combinePerfForRepeat(reports: Array<Pick<RunReport, 'perf'>>): ReportPerfBlock | undefined {
  const perfs = (Array.isArray(reports) ? reports : [])
    .map((report) => (report && report.perf && Array.isArray(report.perf.navigations) ? report.perf : null))
    .filter((p): p is ReportPerfBlock => p !== null)
  if (!perfs.length) return undefined
  const byStep = new Map<number, PerfNavigation[]>()
  for (const perf of perfs) {
    for (const nav of perf.navigations) {
      if (typeof nav.stepIndex !== 'number') continue
      if (!byStep.has(nav.stepIndex)) byStep.set(nav.stepIndex, [])
      byStep.get(nav.stepIndex)!.push(nav)
    }
  }
  const budgetSample = perfs.find((perf) => perf.budget && Object.keys(perf.budget).length)
  const budget = budgetSample ? budgetSample.budget : undefined
  const navigations: Array<PerfNavigation & {stepIndex: number}> = []
  for (const [stepIndex, group] of byStep) {
    if (group.length !== perfs.length) continue
    const metrics: Record<string, number | null> = {}
    for (const key of PERF_METRIC_KEYS) {
      const values = group.map((nav) => (typeof nav[key] === 'number' ? nav[key] : null))
      metrics[key] = values.some((v: number | null) => v === null) ? null : medianOf(values as number[])
    }
    const medianRun = typeof metrics.loadMs === 'number'
      ? (group.find((nav) => nav.loadMs === metrics.loadMs) || group[0])
      : group[0]
    const violations = budget ? budgetViolationsOf(metrics, budget) : []
    navigations.push({
      stepIndex,
      url: group[0].url,
      ttfbMs: metrics.ttfbMs,
      fcpMs: metrics.fcpMs,
      dclMs: metrics.dclMs,
      loadMs: metrics.loadMs,
      lcpMs: metrics.lcpMs,
      resourceCount: metrics.resourceCount,
      transferKB: metrics.transferKB,
      ...(medianRun.transferKBApprox ? { transferKBApprox: true } : {}),
      ...(Array.isArray(medianRun.slowest) ? { slowest: medianRun.slowest } : {}),
      ...(violations.length ? { violations } : {}),
    })
  }
  navigations.sort((a, b) => a.stepIndex - b.stepIndex)
  // interaction 跨遍聚合（V2）：遍间任一遍没采到（null）即整体丢弃（对齐丢弃沿用 V1 规则）；
  // cls / inpMs 取中位（inpMs 无样本的遍为 null，同样触发丢弃），longTasks 取中位取整
  let interaction: ReportPerfBlock['interaction'] = null
  const samples = perfs.map((perf) => (perf.interaction && typeof perf.interaction === 'object' ? perf.interaction : null))
  if (samples.every((v) => v !== null)) {
    const pick = (key: keyof PerfInteraction): Array<number | null> => samples.map((s) => (typeof s[key] === 'number' ? s[key] : null))
    const clsVals = pick('cls')
    const inpVals = pick('inpMs')
    const ltVals = pick('longTasks')
    interaction = {
      cls: clsVals.some((v) => v === null) ? null : Math.round(medianOf(clsVals as number[]) * 10000) / 10000,
      inpMs: inpVals.some((v) => v === null) ? null : Math.round(medianOf(inpVals as number[])),
    }
    if (!ltVals.some((v) => v === null)) interaction.longTasks = Math.round(medianOf(ltVals as number[]))
    if (budget) {
      const violated = budgetViolationsOf({ interaction }, budget)
      if (violated.length) interaction.violations = violated
    }
  }
  return {
    ...(budget ? { budget } : {}),
    clockDistorted: perfs.some((perf) => perf.clockDistorted === true),
    transferKBApprox: perfs.some((perf) => perf.transferKBApprox === true),
    interaction,
    navigations,
  }
}

/** data-table「加载性能」列可读结论（无 perf 返回 null → 单元格留空；交互超预算一并点名）。 */
function perfReadoutOf(report: Pick<RunReport, 'perf'> | null | undefined): string | null {
  const perf = report && report.perf
  if (!perf || !Array.isArray(perf.navigations) || !perf.navigations.length) return null
  const navs: PerfNavigation[] = perf.navigations
  const violated = navs.filter((nav) => Array.isArray(nav.violations) && nav.violations.length)
  const it = perf.interaction && typeof perf.interaction === 'object' ? perf.interaction : null
  const itViolated: BudgetViolation[] = it && Array.isArray(it.violations) ? it.violations : []
  if (!violated.length && !itViolated.length) return navs.length + ' 次导航全达标'
  const bits: string[] = []
  for (const nav of violated.slice(0, 2)) {
    for (const v of (nav.violations || []).slice(0, 2)) {
      bits.push('#' + nav.stepIndex + ' ' + v.metric + '=' + v.actual + '>' + v.budget)
    }
  }
  for (const v of itViolated.slice(0, 2)) {
    bits.push('交互 ' + v.metric + '=' + v.actual + '>' + v.budget)
  }
  return '超标 ' + (violated.length + (itViolated.length ? 1 : 0)) + '/' + navs.length + '（' + bits.join('；') + '）'
}

export {
  PERF_BUDGET_KEYS,
  PERF_BUDGET_ALL_KEYS,
  PERF_INTERACTION_KEYS,
  PERF_METRIC_KEYS,
  THROTTLE_PROFILE_NAMES,
  flowUsesPerf,
  perfSpecOf,
  throttleSpecOf,
  buildPerfInitScript,
  collectPerfInPage,
  collectInteractionRawInPage,
  percentileOf,
  interactionMetricsOf,
  budgetViolationsOf,
  medianOf,
  perfReportFieldOf,
  combinePerfForRepeat,
  perfReadoutOf,
}
