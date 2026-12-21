/**
 * dry-run 选择器分诊纯函数（方案「运行模式 · dry-run」0 matches 三分判据）。
 * 2026-12-21 BC2 迁 TS（行为零变化）。
 *   ① 有 in-flight 请求，或 settledQuiet（默认 2s）内刚有请求完成 → pending (loading)
 *   ② 更早的派发 op 已 0 matches → pending (cascade)
 *   ③ 网络已静默、更早的派发目标全命中 → 0 matches (suspect)
 * 误差方向刻意「宁可把真 pending 误报 suspect」；只抓选择器写错，不抓流程逻辑错。
 */

export type ZeroMatchClassification = 'loading' | 'cascade' | 'suspect'

interface ZeroMatchInput {
  inFlight?: number
  lastCompletedAt?: number | null
  settledQuiet?: number
  earlierZeroMatch?: boolean
  now?: number
}

function classifyZeroMatches({
  inFlight = 0,
  lastCompletedAt = null,
  settledQuiet = 2000,
  earlierZeroMatch = false,
  now = Date.now(),
}: ZeroMatchInput = {}): ZeroMatchClassification {
  const quietWindowOpen = typeof lastCompletedAt === 'number'
    && Number.isFinite(lastCompletedAt)
    && now - lastCompletedAt <= settledQuiet
  if (inFlight > 0 || quietWindowOpen) return 'loading'
  if (earlierZeroMatch) return 'cascade'
  return 'suspect'
}

function describeFound(opName: string, matched: number, visible: number): string {
  const vis = visible > 0 ? 'visible' : 'hidden'
  return `would ${opName}: found ${matched} (${vis})`
}

function describePending(reason: string, opName: string, target: string): string {
  return `pending (${reason}): ${opName} 0 matches for ${target}`
}

function describeSuspect(opName: string, target: string): string {
  return `would ${opName}: 0 matches (suspect) for ${target}`
}

export { classifyZeroMatches, describeFound, describePending, describeSuspect }
