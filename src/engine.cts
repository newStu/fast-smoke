/**
 * 流程解释器 barrel（原 1,037 行协议层核心，2026-12-21 B1–B4 拆分完成，行为零变化；BC7 迁 TS）。
 * 职责落点——
 * - engine/util.cts           delay / toRelPosix
 * - engine/eventWriter.cts    事件写入器（EVENT_KIND / EVENT_VERSION / createEventWriter）
 * - engine/dispatch.cts       op 分发（DISPATCH_OPS / dispatchOp / applyAutoVars）
 * - engine/diagnostics.cts    错误归一 + 诊断包（normalizeStepError / captureSnapshot）
 * - engine/stallMonitor.cts   卡死检测（createStallMonitor）
 * - engine/dryRunDispatch.cts dry-run 分流（TARGET_DISPATCH_OPS / dryRunDispatch）
 * - engine/executeStep.cts    单步执行（executeStep）
 * - engine/envReport.cts      环境失败报告（normalizeEnvChecks / createEnvFailureReport）
 * - engine/runFlow.cts        run 编排（waitForNetworkSettle / executeRun / runFlow）
 * 对外导出清单与拆分前一致；行为契约（事件 schema / 三态退出码 / 报告字段）零变化。
 * 拆分过程与核对清单见 tools/docs/已处理/冒烟Runner引擎拆分重构单.md。
 */

import { EVENT_KIND, EVENT_VERSION, createEventWriter } from './engine/eventWriter.cjs'
import { DISPATCH_OPS, dispatchOp } from './engine/dispatch.cjs'
import { executeStep } from './engine/executeStep.cjs'
import { runFlow } from './engine/runFlow.cjs'

export {
  EVENT_KIND,
  EVENT_VERSION,
  DISPATCH_OPS,
  createEventWriter,
  executeStep,
  dispatchOp,
  runFlow,
}
