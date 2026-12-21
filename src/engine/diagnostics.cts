/**
 * 诊断包（拆分自 engine.cjs，2026-12-21 B2，行为零变化；BC7 迁 TS）：
 * 失败步与 stalled 共用的现场采集：normalizeStepError 归一错误；captureSnapshot 截当前步
 * 截图 + executor.diagnostics() 摘要（URL / readyState / 请求尾部 / in-flight / 可见元素 /
 * console 错误 / 截图相对路径）。截图失败不掩盖主错误。
 */

import path from 'node:path'
import { SmokeError, classifyPlaywrightError, stripAnsi } from '../errors.cjs'
import { toRelPosix } from './util.cjs'

function normalizeStepError(err: any): SmokeError {
  if (err instanceof SmokeError) return err
  return classifyPlaywrightError(err)
}

/** 采集诊断包（失败 / stalled 共用）：截当前步截图 + executor.diagnostics()。 */
async function captureSnapshot(executor: any, ctx: any, index: number, shotName: string): Promise<any> {
  let shotRel: string | null = null
  try {
    const shotPath = path.join(ctx.flowOutDir, shotName)
    await executor.screenshotTo(shotPath, { fullPage: false })
    shotRel = toRelPosix(ctx.cwd, shotPath)
    if (Array.isArray(ctx.screenshots)) ctx.screenshots.push(shotRel)
  } catch (_shotErr) { /* 截图失败不掩盖主错误 */ }
  let diagnostics: any = {}
  try {
    diagnostics = await executor.diagnostics()
  } catch (diagErr: any) {
    diagnostics = { error: stripAnsi(diagErr && diagErr.message ? diagErr.message : String(diagErr)) }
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
    screenshot: shotRel,
  }
}

export { normalizeStepError, captureSnapshot }
