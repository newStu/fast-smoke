/**
 * 诊断包（拆分自 engine.cjs，2026-12-21 B2，行为零变化；BC7 迁 TS）：
 * 失败步与 stalled 共用的现场采集：normalizeStepError 归一错误；captureSnapshot 截当前步
 * 截图 + executor.diagnostics() 摘要（URL / readyState / 请求尾部 / in-flight / 可见元素 /
 * console 错误 / frames[] 各 frame 现场（V3 R12）/ 截图相对路径）。截图失败不掩盖主错误。
 */

import path from 'node:path'
import { SmokeError, classifyPlaywrightError, stripAnsi } from '../errors.cjs'
import { interpolateString } from '../lib/vars.cjs'
import { toRelPosix } from './util.cjs'
import type { FlowStep, SmokeExecutor, StepContext, StepSnapshot, DiagnosticsSnapshot } from '../types/internal.cjs'

function normalizeStepError(err: unknown): SmokeError {
  if (err instanceof SmokeError) return err
  return classifyPlaywrightError(err)
}

/** 采集诊断包（失败 / stalled 共用）：截当前步截图 + executor.diagnostics()。op / vars 用于 frames[] 的目标命中判定。 */
async function captureSnapshot(executor: SmokeExecutor, ctx: StepContext, index: number, shotName: string, op?: FlowStep, vars?: Record<string, unknown>): Promise<StepSnapshot> {
  let shotRel: string | null = null
  try {
    const shotPath = path.join(ctx.flowOutDir, shotName)
    await executor.screenshotTo(shotPath, { fullPage: false })
    shotRel = toRelPosix(ctx.cwd, shotPath)
    if (Array.isArray(ctx.screenshots)) ctx.screenshots.push(shotRel)
  } catch (_shotErr) { /* 截图失败不掩盖主错误 */ }
  let diagnostics: Partial<DiagnosticsSnapshot> & { error?: string } = {}
  try {
    // 目标类 op 失败时把 target 传给 diagnostics：frames[] 逐 frame 标注该目标是否命中（V3 R12）。
    // 插值失败（变量未定义本来就会在执行期先炸）按原样传，不影响诊断采集。
    let diagTarget: unknown
    const scoped = op as { target?: unknown } | undefined
    if (scoped && typeof scoped.target === 'string') {
      try { diagTarget = interpolateString(scoped.target, vars || {}) } catch (_err) { diagTarget = scoped.target }
    }
    diagnostics = await executor.diagnostics(diagTarget !== undefined ? { target: diagTarget } : {})
  } catch (diagErr: unknown) {
    const e = diagErr as { message?: string }
    diagnostics = { error: stripAnsi(e && e.message ? e.message : String(diagErr)) }
  }
  return {
    step: index,
    url: diagnostics.url === undefined ? null : diagnostics.url,
    readyState: diagnostics.readyState === undefined ? null : diagnostics.readyState,
    requestsTail: diagnostics.requestsTail || [],
    inFlight: !!diagnostics.inFlight,
    visibleCount: diagnostics.visibleCount === undefined ? 0 : diagnostics.visibleCount,
    visibleSummary: diagnostics.visibleSummary || [],
    consoleErrors: diagnostics.consoleErrors || [],
    frames: Array.isArray(diagnostics.frames) ? diagnostics.frames : [],
    screenshot: shotRel,
  }
}

export { normalizeStepError, captureSnapshot }
