/**
 * 公共核程序化入口（项目适配器 / 测试从这里 require）。2026-12-21 BC8 迁 TS（行为零变化）。
 * 导出：defineAdapter、runFlow、validateFlow、报告纯函数、错误类型。
 * 零项目知识：不 require 任何项目路径。
 */

import * as executor from './executor.cjs'
import { createRemoteAdapter } from './remoteAdapter.cjs'
import { validateFlow, formatValidationErrors, OP_DEFS, FLOW_KIND, FLOW_VERSION } from './flowSchema.cjs'
import { runFlow } from './engine.cjs'
import { resolvePlaywrightFfmpeg } from './lib/ffmpeg.cjs'
import { resolveScenarioTypes, inferScenarioTypes, normalizeScenarioTypes, KNOWN_SCENARIO_TYPES } from './lib/scenarioTypes.cjs'
import { runProbe, type RunProbeOptions, type ProbeRunResult } from './probe/runProbe.cjs'
import { classifyProbeEvidence } from './probe/patterns.cjs'
import { collectDomEvidence } from './probe/domEvidence.cjs'
import { probeArtifactBaseName } from './probe/probeName.cjs'
import * as report from './report.cjs'
import { SmokeError, FlowValidationError, ERROR_KINDS } from './errors.cjs'

export const defineAdapter = executor.defineAdapter
export const isAdapterShape = executor.isAdapterShape
export const EXECUTOR_METHODS = executor.EXECUTOR_METHODS
export const assertExecutorShape = executor.assertExecutorShape
export { createRemoteAdapter }
export { validateFlow, formatValidationErrors, OP_DEFS, FLOW_KIND, FLOW_VERSION }
export { runFlow }
export { resolvePlaywrightFfmpeg }
export { resolveScenarioTypes, inferScenarioTypes, normalizeScenarioTypes, KNOWN_SCENARIO_TYPES }
// 场景探测 probe（场景探测方案 F1）：程序化入口与纯函数（扫描器单测 / 配方物化复用）
export { runProbe, classifyProbeEvidence, collectDomEvidence, probeArtifactBaseName }
export type { RunProbeOptions, ProbeRunResult }
export const REPORT_KIND = report.REPORT_KIND
export const REPORT_VERSION = report.REPORT_VERSION
export const buildReport = report.buildReport
export const exitCodeForReport = report.exitCodeForReport
export const summarizeStepMs = report.summarizeStepMs
export const combineRepeatReports = report.combineRepeatReports
export const writeReport = report.writeReport
export const describeValue = report.describeValue
export { SmokeError, FlowValidationError, ERROR_KINDS }
