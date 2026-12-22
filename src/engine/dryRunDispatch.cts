/**
 * dry-run 分流（拆分自 engine.cjs，2026-12-21 B2，行为零变化；BC7 迁 TS）：
 * dry-run 下的派发类 op 只找目标 + 可见性判定，不派发事件 / 不触发业务动作；
 * 0 matches 走三分判据（loading / cascade / suspect，判据纯函数在 lib/dryRun.cts）。
 */

import { classifyZeroMatches, describeFound, describePending, describeSuspect } from '../lib/dryRun.cjs'

const TARGET_DISPATCH_OPS = new Set(['click', 'move', 'input', 'type', 'selectOption', 'upload', 'scroll'])

interface DryRunDispatchArgs {
  executor: any
  op: any
  index: number
  dryRunState: any
  settledQuiet: number
  ctx?: any
}

/** dry-run 下的派发类 op：只找目标 + 可见性判定，不派发事件 / 不触发业务动作。 */
async function dryRunDispatch({ executor, op, index, dryRunState, settledQuiet, ctx }: DryRunDispatchArgs): Promise<any> {
  const opName = op.op
  if (!TARGET_DISPATCH_OPS.has(opName) || typeof op.target !== 'string') {
    const suffix = opName === 'mock' ? '（不注册路由）' : '（无目标，未派发）'
    return { ok: true, detail: 'skipped (dry-run): ' + opName + suffix, dryRun: { classification: 'skipped' } }
  }
  // ctx 透传给 inspectTarget：flow 级默认 frame（ctx.frameDefault）在 dry-run 同样生效
  const inspect = await executor.inspectTarget(op, ctx)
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
  let net: any = { inFlight: 0, lastCompletedAt: null }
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
    const detail = describePending(classification, opName, op.target)
    dryRunState.pending.push({ index, op: opName, target: op.target, classification, detail })
    return { ok: true, detail, dryRun: { classification: 'pending', reason: classification, matched: 0, visible: 0 } }
  }
  return {
    ok: false,
    detail: describeSuspect(opName, op.target),
    dryRun: { classification: 'suspect', matched: 0, visible: 0 },
  }
}

export { TARGET_DISPATCH_OPS, dryRunDispatch }
export type { DryRunDispatchArgs }
