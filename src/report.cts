/**
 * 报告组装与退出码（纯函数 + 落盘）—— 方案「报告契约（smoke-out）」。2026-12-21 BC6 迁 TS（行为零变化）。
 * 报告 JSON 契约：{ kind: 'smoke-report', version: 1, flow, target, pass, env, mode, envChecks,
 *   failedStep, steps, network, consoleErrors, screenshots, trace, video, durationMs, repeat? }。
 * 退出码：pass 0 / 功能失败 1 / 环境起不来 2（env:true 优先于 pass）。
 * 实现期补充字段（已同步方案「实现记录（P1）」）：失败步可带 reason / expected / actual / snapshot；repeat 节形状。
 */

import fs from 'node:fs'
import path from 'node:path'
import type { FlowDefinition, ExpectedCheck, RunReport, StepRecord, RepeatSummary, RepeatRunSummary, ConsoleErrorEntry, EnvCheckItem } from './types/internal.cjs'
import { combinePerfForRepeat } from './perf/metrics.cjs'
import { combineTransitionsForRepeat } from './transition/metrics.cjs'

const REPORT_KIND = 'smoke-report'
const REPORT_VERSION = 1

type ReportInput = Record<string, unknown>

function normalizeNetwork(network: unknown): { total: number; requests: Array<Record<string, unknown>> } {
  if (!network || typeof network !== 'object') return { total: 0, requests: [] }
  const n = network as Record<string, unknown>
  return {
    total: Number(n.total) || 0,
    requests: Array.isArray(n.requests) ? (n.requests as Array<Record<string, unknown>>) : [],
  }
}

/** 由执行结果组装报告（不做 I/O，字段顺序稳定，便于 diff 与 node --test）。 */
function buildReport(input: ReportInput = {}): RunReport {
  const flow = (input.flow && typeof input.flow === 'object' ? input.flow : {}) as Partial<FlowDefinition> & Record<string, unknown>
  const report: RunReport = {
    kind: REPORT_KIND,
    version: REPORT_VERSION,
    flow: String(flow.name ?? input.flowName ?? ''),
    target: (input.target !== undefined ? input.target : (flow.target !== undefined ? flow.target : null)) as RunReport['target'],
    pass: !!input.pass,
    env: !!input.env,
    mode: (input.mode || 'batch') as RunReport['mode'],
    envChecks: (Array.isArray(input.envChecks) ? input.envChecks : []) as EnvCheckItem[],
    failedStep: (input.failedStep === undefined || input.failedStep === null ? null : input.failedStep) as RunReport['failedStep'],
    steps: (Array.isArray(input.steps) ? input.steps : []) as StepRecord[],
    network: normalizeNetwork(input.network),
    consoleErrors: (Array.isArray(input.consoleErrors) ? input.consoleErrors : []) as ConsoleErrorEntry[],
    screenshots: (Array.isArray(input.screenshots) ? input.screenshots : []) as string[],
    trace: (input.trace === undefined ? null : input.trace) as RunReport['trace'],
    video: (input.video === undefined ? null : input.video) as RunReport['video'],
    durationMs: Math.max(0, Math.round(Number(input.durationMs) || 0)),
  }
  // description：flow 顶层内容介绍（写 flow 时填，报告列表 / 详情页「这条在测什么」）
  const description = input.description !== undefined ? input.description : flow.description
  if (typeof description === 'string' && description.trim()) report.description = description.trim()
  const expected = input.expected !== undefined ? input.expected : flow.expected
  if (expected !== undefined && expected !== null && expected !== '') report.expected = String(expected)
  const expectedChecks = Array.isArray(input.expectedChecks)
    ? (input.expectedChecks as ExpectedCheck[])
    : (Array.isArray(flow.expectedChecks) ? (flow.expectedChecks as ExpectedCheck[]) : null)
  if (expectedChecks && expectedChecks.length) report.expectedChecks = expectedChecks
  if (input.repeat !== undefined && input.repeat !== null) report.repeat = input.repeat as RepeatSummary
  // P2b 扩展（按需出现，保持 batch 报告形状不变）：
  // - dry-run 的 pending 清单；- stalled 记录；- stopped（live stop 指令中止）
  if (input.pending !== undefined) report.pending = (Array.isArray(input.pending) ? input.pending : []) as RunReport['pending']
  if (Array.isArray(input.stalled) && input.stalled.length) report.stalled = input.stalled as RunReport['stalled']
  if (input.stopped) report.stopped = true
  // 网络断言板块（V3 R3）：仅 flow 用了网络断言能力时出现，旧报告形状不变
  if (input.requestSequence !== undefined && input.requestSequence !== null) report.requestSequence = input.requestSequence as RunReport['requestSequence']
  // 页面加载性能板块（perf 方案 F3）：仅 flow 带 perf 且采到导航时出现，旧报告形状不变
  if (input.perf !== undefined && input.perf !== null) report.perf = input.perf as RunReport['perf']
  // 节流仿真署名（perf V2 方案 F-A）：仅 flow 声明 throttle 时出现，旧报告形状不变
  if (input.throttle !== undefined && input.throttle !== null) report.throttle = input.throttle as Record<string, unknown>
  // SPA 软导航板块（方案 F3）：仅 flow 带 transition 且采到过渡时出现，旧报告形状不变
  if (Array.isArray(input.transitions) && input.transitions.length) report.transitions = input.transitions as RunReport['transitions']
  // V3 单C（R6/R14）：环境标识与场景类型——按需出现，旧报告形状不变
  if (typeof input.reportName === 'string' && input.reportName) report.reportName = input.reportName
  if (typeof input.envLabel === 'string' && input.envLabel) report.envLabel = input.envLabel
  if (typeof input.baseUrl === 'string' && input.baseUrl) report.baseUrl = input.baseUrl
  if (typeof input.authSource === 'string' && input.authSource) report.authSource = input.authSource
  // V3 R8：CLI 注入请求头只记头名，值一律打码（调用方给原始值，这里统一脱敏）
  if (Array.isArray(input.extraHeaders) && input.extraHeaders.length) {
    report.extraHeaders = input.extraHeaders
      .filter((header: { name?: unknown }) => header && typeof header.name === 'string' && header.name.trim())
      .map((header: { name?: unknown }) => ({ name: String(header.name), value: '***' }))
  }
  if (Array.isArray(input.scenarioTypes) && input.scenarioTypes.length) report.scenarioTypes = (input.scenarioTypes as unknown[]).map(String)
  return report
}

/** 退出码映射：环境问题 2 优先；否则 pass 0 / 失败 1。 */
function exitCodeForReport(report: RunReport | Record<string, unknown> | null): 0 | 1 | 2 {
  if (report && report.env) return 2
  return report && report.pass ? 0 : 1
}

function summarizeRun(report: RunReport, exitCode: 0 | 1 | 2, run: number): RepeatRunSummary {
  return {
    run,
    pass: !!report.pass,
    failedStep: report.failedStep === undefined ? null : report.failedStep,
    exitCode,
    durationMs: report.durationMs,
  }
}

/** 每步耗时 min/max（跨多遍；只在某遍存在的步骤按已有值算）。 */
function summarizeStepMs(reports: RunReport[]): Array<{ index: number; op: string; minMs: number; maxMs: number }> {
  const byIndex = new Map<number, { index: number; op: string; minMs: number; maxMs: number }>()
  for (const report of reports) {
    for (const step of report.steps || []) {
      if (typeof step.ms !== 'number' || !Number.isFinite(step.ms)) continue
      const existing = byIndex.get(step.index)
      if (!existing) {
        byIndex.set(step.index, { index: step.index, op: step.op, minMs: step.ms, maxMs: step.ms })
      } else {
        if (step.ms < existing.minMs) existing.minMs = step.ms
        if (step.ms > existing.maxMs) existing.maxMs = step.ms
      }
    }
  }
  return Array.from(byIndex.values()).sort((a, b) => a.index - b.index)
}

/**
 * --repeat 汇总：只比结论（pass / failedStep / exitCode），不比 DOM 细节。
 * 结论不一致 → 整体判 fail，failedStep 附失败那遍的 failedStep。
 * entries: [{ report, exitCode }]（按跑序），expectedRuns 为请求的遍数（提前中止时 < 预期 → 不一致）。
 */
function combineRepeatReports(entries: Array<{ report: RunReport; exitCode: 0 | 1 | 2 }>, expectedRuns?: number): { report: RunReport; exitCode: 0 | 1 | 2 } {
  const list: Array<{ report: RunReport; exitCode: 0 | 1 | 2 }> = Array.isArray(entries) ? entries : []
  if (!list.length) throw new Error('combineRepeatReports: 至少需要一遍报告')
  const first = list[0].report
  const expected = expectedRuns == null ? list.length : expectedRuns
  const runs = list.map((entry, index) => summarizeRun(entry.report, entry.exitCode, index))
  const sameConclusion = list.every((entry) => (
    entry.report.pass === first.pass
    && entry.report.failedStep === first.failedStep
    && entry.exitCode === list[0].exitCode
    && !!entry.report.env === !!first.env
  ))
  const consistent = list.length === expected && sameConclusion
  const envRun = list.find((entry) => entry.report.env)
  const env = !!envRun
  const failing = list.find((entry) => entry.report.failedStep !== null && entry.report.failedStep !== undefined)
    || list.find((entry) => !entry.report.pass)
  const failedStep = consistent
    ? (first.failedStep === undefined ? null : first.failedStep)
    : (failing && failing.report.failedStep !== undefined ? failing.report.failedStep : null)
  const pass = consistent && !env && list.every((entry) => entry.report.pass)
  const durationMs = list.reduce((sum, entry) => sum + (Number(entry.report.durationMs) || 0), 0)
  // perf 展示取跨遍中位数（perf 方案 F3：按 stepIndex 对齐取中位、重算 violations；无 perf 回落第一遍原值）
  const perfCombined = combinePerfForRepeat(list.map((entry) => entry.report))
  // transitions 展示取跨遍中位数（方案 F3：按 stepIndex 对齐取中位、重算 violation；无 transition 回落第一遍原值）
  const transitionsCombined = combineTransitionsForRepeat(list.map((entry) => entry.report))
  const repeat = {
    count: expected,
    consistent,
    runs,
    steps: summarizeStepMs(list.map((entry) => entry.report)),
  }
  const report = buildReport({
    flow: { name: first.flow },
    target: first.target,
    pass,
    env,
    mode: first.mode,
    envChecks: envRun ? envRun.report.envChecks : first.envChecks,
    failedStep,
    steps: first.steps,
    network: first.network,
    consoleErrors: first.consoleErrors,
    screenshots: first.screenshots,
    trace: first.trace,
    video: first.video,
    durationMs,
    expected: first.expected,
    expectedChecks: first.expectedChecks,
    description: first.description,
    repeat,
    pending: first.pending,
    stalled: first.stalled,
    stopped: first.stopped,
    requestSequence: first.requestSequence,
    perf: perfCombined !== undefined ? perfCombined : first.perf,
    throttle: first.throttle,
    transitions: transitionsCombined !== undefined ? transitionsCombined : first.transitions,
    reportName: first.reportName,
    envLabel: first.envLabel,
    baseUrl: first.baseUrl,
    authSource: first.authSource,
    extraHeaders: first.extraHeaders,
    scenarioTypes: first.scenarioTypes,
  })
  return { report, exitCode: exitCodeForReport(report) }
}

function writeReport(report: RunReport, filePath: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, JSON.stringify(report, null, 2) + '\n', 'utf8')
}

/** 把任意值截断成 detail 用的短文本（evaluate 返回值摘要）。 */
function describeValue(value: unknown, maxLength = 200): string {
  let text: string
  if (value === undefined) {
    text = 'undefined'
  } else if (typeof value === 'string') {
    text = JSON.stringify(value)
  } else {
    try {
      text = JSON.stringify(value)
    } catch (_err) {
      text = String(value)
    }
    if (text === undefined) text = String(value)
  }
  if (text.length > maxLength) return text.slice(0, maxLength - 1) + '…'
  return text
}

export {
  REPORT_KIND,
  REPORT_VERSION,
  buildReport,
  exitCodeForReport,
  summarizeStepMs,
  combineRepeatReports,
  writeReport,
  describeValue,
}
