/**
 * dry-run 分流（拆分自 engine.cjs，2026-12-21 B2，行为零变化；BC7 迁 TS）：
 * dry-run 下的派发类 op 只找目标 + 可见性判定，不派发事件 / 不触发业务动作；
 * 0 matches 走三分判据（loading / cascade / suspect，判据纯函数在 lib/dryRun.cts）。
 */

import { classifyZeroMatches, describeFound, describePending, describeSuspect } from '../lib/dryRun.cjs'
import type { FlowStep, SmokeExecutor, StepContext, DryRunState, NetworkStateSnapshot } from '../types/internal.cjs'

const TARGET_DISPATCH_OPS = new Set(['click', 'move', 'input', 'type', 'selectOption', 'upload', 'scroll', 'download', 'expectPopup', 'expectDialog'])

interface DryRunDispatchArgs {
  executor: SmokeExecutor
  op: FlowStep
  index: number
  dryRunState: DryRunState
  settledQuiet: number
  ctx?: StepContext
}

/** 单目标检查：found / pending / suspect 三分判定。 */
async function inspectOneTarget(executor: SmokeExecutor, opName: string, target: string, extraOp: object, index: number, dryRunState: DryRunState, settledQuiet: number, ctx?: StepContext): Promise<{ ok: boolean; detail: string; dryRun: Record<string, unknown> }> {
  const inspect = await executor.inspectTarget({ ...(extraOp as { index?: unknown; frame?: unknown }), target }, ctx)
  const matched = inspect && inspect.matched !== undefined ? inspect.matched : (inspect && inspect.total) || 0
  const visible = inspect && inspect.visible !== undefined ? inspect.visible : 0
  if (matched > 0) {
    return {
      ok: true,
      detail: describeFound(opName, matched, visible),
      dryRun: { classification: 'found', matched, visible },
    }
  }
  const earlierZeroMatch = dryRunState.hadZeroMatchDispatch
  dryRunState.hadZeroMatchDispatch = true
  let net: NetworkStateSnapshot = { inFlight: 0, lastCompletedAt: null, lastActivityAt: null }
  try {
    if (typeof executor.getNetworkState === 'function') net = await executor.getNetworkState()
  } catch (_err) { /* 拿不到网络态按静默处理 */ }
  const classification = classifyZeroMatches({
    inFlight: net.inFlight || 0,
    lastCompletedAt: net.lastCompletedAt === undefined ? null : net.lastCompletedAt,
    settledQuiet,
    earlierZeroMatch,
    now: Date.now(),
  })
  if (classification === 'loading' || classification === 'cascade') {
    const detail = describePending(classification, opName, target)
    dryRunState.pending.push({ index, op: opName, target, classification, detail })
    return { ok: true, detail, dryRun: { classification: 'pending', reason: classification, matched: 0, visible: 0 } }
  }
  return {
    ok: false,
    detail: describeSuspect(opName, target),
    dryRun: { classification: 'suspect', matched: 0, visible: 0 },
  }
}

/** dry-run 下的派发类 op：只找目标 + 可见性判定，不派发事件 / 不触发业务动作。 */
async function dryRunDispatch({ executor, op, index, dryRunState, settledQuiet, ctx }: DryRunDispatchArgs): Promise<{ ok: boolean; detail: string; dryRun: Record<string, unknown> }> {
  const opName = op.op
  // drag 有 source + target 两端选择器，dry-run 两端都验
  if (op.op === 'drag' && typeof op.source === 'string' && typeof op.target === 'string') {
    const srcRes = await inspectOneTarget(executor, 'drag.source', op.source, { index: op.sourceIndex, frame: op.frame }, index, dryRunState, settledQuiet, ctx)
    if (!srcRes.ok) return srcRes
    const dstRes = await inspectOneTarget(executor, 'drag.target', op.target, { index: op.targetIndex, frame: op.frame }, index, dryRunState, settledQuiet, ctx)
    if (!dstRes.ok) return dstRes
    return {
      ok: true,
      detail: srcRes.detail + ' ; ' + dstRes.detail,
      dryRun: { classification: srcRes.dryRun.classification === 'found' && dstRes.dryRun.classification === 'found' ? 'found' : 'pending' },
    }
  }
  const target = (op as { target?: unknown }).target
  if (!TARGET_DISPATCH_OPS.has(opName) || typeof target !== 'string') {
    const suffix = opName === 'mock' ? '（不注册路由）' : '（无目标，未派发）'
    return { ok: true, detail: 'skipped (dry-run): ' + opName + suffix, dryRun: { classification: 'skipped' } }
  }
  return inspectOneTarget(executor, opName, target, op, index, dryRunState, settledQuiet, ctx)
}

export { TARGET_DISPATCH_OPS, dryRunDispatch }
export type { DryRunDispatchArgs }
