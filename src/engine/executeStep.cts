/**
 * 单步执行（拆分自 engine.cjs，2026-12-21 B3，行为零变化；BC7 迁 TS）：
 * step-start → 插值 → dry-run 分流 / 真派发（page-error 重试 1 次）→ step-ok / step-fail；
 * 长等待每 heartbeatMs 发 step-waiting 心跳；非 dry-run 且 stallAfter > 0 时挂 stall 监视；
 * 失败附诊断包 snapshot（fail-step<N>.png）。
 */

import { SmokeError } from '../errors.cjs'
import { interpolateStep } from '../lib/vars.cjs'
import { delay } from './util.cjs'
import { DISPATCH_OPS, dispatchOp, applyAutoVars } from './dispatch.cjs'
import { normalizeStepError, captureSnapshot } from './diagnostics.cjs'
import { createStallMonitor } from './stallMonitor.cjs'
import { dryRunDispatch } from './dryRunDispatch.cjs'
import type { FlowStep, SmokeExecutor, StepContext, DryRunState, LiveControllerLike, RunMode, StepExecuteResult, StepPhase, EventWriterLike, StallRecord } from '../types/internal.cjs'

interface ExecuteStepArgs {
  executor: SmokeExecutor
  ctx: StepContext
  op: FlowStep
  index: number
  phase: StepPhase
  totalSteps: number
  writer: EventWriterLike
  vars: Record<string, unknown>
  heartbeatMs: number
  retryDelayMs: number
  mode: RunMode
  dryRunState: DryRunState | null
  settledQuiet: number
  stallAfter: number
  live: LiveControllerLike | null
}

async function executeStep({
  executor,
  ctx,
  op,
  index,
  phase,
  totalSteps,
  writer,
  vars,
  heartbeatMs,
  retryDelayMs,
  mode,
  dryRunState,
  settledQuiet,
  stallAfter,
  live,
}: ExecuteStepArgs): Promise<StepExecuteResult> {
  const startedAt = Date.now()
  const opName = op.op
  const targetField: Record<string, unknown> = typeof (op as { target?: unknown }).target === 'string' ? { target: (op as { target: string }).target } : {}
  writer.emit({ type: 'step-start', stepIndex: index, totalSteps, op: opName, phase, ...targetField })

  let heartbeat: ReturnType<typeof setInterval> | null = null
  if (heartbeatMs > 0) {
    heartbeat = setInterval(() => {
      writer.emit({ type: 'step-waiting', stepIndex: index, totalSteps, op: opName, elapsedMs: Date.now() - startedAt })
    }, heartbeatMs)
    if (typeof heartbeat.unref === 'function') heartbeat.unref()
  }

  let monitor: { stop: () => Promise<void>; records: () => StallRecord[] } | null = null
  if (mode !== 'dry-run' && stallAfter > 0) {
    monitor = createStallMonitor({
      executor,
      ctx,
      writer,
      index,
      phase,
      totalSteps,
      opName,
      targetField,
      stallAfter,
      live,
      startedAt,
      op,
      vars,
    })
  }

  let retried = 0
  // perf 归步（perf 方案 F1）：执行器采集的导航按步骤 index 归位写报告；引擎顺序派发下共享 ctx
  // 写 index 是准确的（live 控制通道插 op 没有 index，沿用上一步值，罕见场景可接受）
  ctx.stepIndex = index
  try {
    let resolvedOp: FlowStep
    try {
      resolvedOp = interpolateStep(op as unknown as Record<string, unknown>, vars) as unknown as FlowStep
    } catch (err) {
      throw normalizeStepError(err)
    }
    let detail = ''
    let dryRunMeta: Record<string, unknown> | null = null
    for (let attempt = 0; ; attempt += 1) {
      try {
        if (mode === 'dry-run' && DISPATCH_OPS.has(resolvedOp.op)) {
          const dry = await dryRunDispatch({ executor, op: resolvedOp, index, dryRunState: dryRunState!, settledQuiet, ctx })
          dryRunMeta = dry.dryRun
          // evaluate 不执行：给 save 变量占位，后续 op 的 ${var} 插值不至于炸（占位值明示 dry-run）
          if (resolvedOp.op === 'evaluate' && resolvedOp.save) vars[resolvedOp.save] = '<dry-run>'
          if (!dry.ok) {
            const err = new SmokeError('selector-suspect', dry.detail, { target: (resolvedOp as { target?: unknown }).target })
            err.dryRun = dry.dryRun
            throw err
          }
          detail = dry.detail
        } else {
          const result = await dispatchOp(executor, resolvedOp, ctx, vars)
          detail = result === undefined || result === null ? '' : String(result)
          await applyAutoVars(resolvedOp, executor, vars)
        }
        break
      } catch (err) {
        const normalized = normalizeStepError(err)
        if (normalized.kind === 'page-error' && attempt === 0) {
          retried = 1
          await delay(retryDelayMs)
          continue
        }
        normalized.retried = retried
        throw normalized
      }
    }
    if (heartbeat) {
      clearInterval(heartbeat)
      heartbeat = null
    }
    if (monitor) await monitor.stop()
    const ms = Date.now() - startedAt
    writer.emit({ type: 'step-ok', stepIndex: index, totalSteps, op: opName, ms, detail, ...(retried ? { retried } : {}) })
    return {
      ok: true,
      ms,
      detail,
      retried,
      dryRun: dryRunMeta as unknown as Record<string, unknown> | null,
      stalled: monitor ? monitor.records() : [],
    }
  } catch (err) {
    const se = normalizeStepError(err)
    if (heartbeat) {
      clearInterval(heartbeat)
      heartbeat = null
    }
    if (monitor) await monitor.stop()
    const snapshot = await captureSnapshot(executor, ctx, index, 'fail-step' + index + '.png', op, vars)
    const ms = Date.now() - startedAt
    const dryRun = (se.dryRun || (mode === 'dry-run' ? { classification: 'failed' } : null)) as unknown as Record<string, unknown> | null
    writer.emit({
      type: 'step-fail',
      stepIndex: index,
      totalSteps,
      op: opName,
      phase,
      reason: se.kind || 'page-error',
      detail: se.message,
      ...(se.retried ? { retried: se.retried } : {}),
      ...(se.expected !== undefined ? { expected: se.expected } : {}),
      ...(se.actual !== undefined ? { actual: se.actual } : {}),
      ...targetField,
      snapshot,
    })
    return {
      ok: false,
      ms,
      detail: se.message,
      reason: se.kind || 'page-error',
      retried: se.retried || 0,
      expected: se.expected,
      actual: se.actual,
      dryRun,
      snapshot,
      stalled: monitor ? monitor.records() : [],
    }
  } finally {
    if (heartbeat) clearInterval(heartbeat)
  }
}

export { executeStep }
export type { ExecuteStepArgs }
