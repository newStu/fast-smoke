/**
 * 网络断言板块 · mock 计划纯函数（V3 R4）：延迟响应 + 按命中次数分支。
 * delayMs：fulfill 延迟响应（弱网模拟主手段）；sequence：按命中次序取响应，超出沿用最后一项；
 * failTimes K：前 K 次命中 abort 失败，之后走本条 mock 的 fulfill 配置（自动重试场景前提）。
 */

export interface MockPlanEntry {
  action: 'abort' | 'fulfill'
  status: number
  json?: unknown
  bodyFile?: string
  delayMs: number
}

/** 第 hitIndex（0 起始）次命中某 mock 规则时实际采用的响应计划（纯函数，不改入参）。 */
function planMockResponse(op: any, hitIndex: number): MockPlanEntry {
  const baseDelay = typeof op.delayMs === 'number' && Number.isFinite(op.delayMs) && op.delayMs > 0 ? op.delayMs : 0
  const baseStatus = op.status === undefined ? 200 : op.status
  const index = Number.isInteger(hitIndex) && hitIndex >= 0 ? hitIndex : 0
  if (Array.isArray(op.sequence) && op.sequence.length > 0) {
    const entry = op.sequence[Math.min(index, op.sequence.length - 1)] || {}
    return {
      action: entry.action === 'abort' ? 'abort' : 'fulfill',
      status: entry.status === undefined ? baseStatus : entry.status,
      ...(entry.json !== undefined ? { json: entry.json } : {}),
      ...(entry.bodyFile !== undefined ? { bodyFile: entry.bodyFile } : {}),
      delayMs: typeof entry.delayMs === 'number' && Number.isFinite(entry.delayMs) && entry.delayMs > 0 ? entry.delayMs : baseDelay,
    }
  }
  if (typeof op.failTimes === 'number' && Number.isInteger(op.failTimes) && op.failTimes >= 0 && index < op.failTimes) {
    return { action: 'abort', status: baseStatus, delayMs: baseDelay }
  }
  const action: 'abort' | 'fulfill' = op.action === 'abort' ? 'abort' : 'fulfill'
  return {
    action,
    status: baseStatus,
    ...(action === 'fulfill' && op.json !== undefined ? { json: op.json } : {}),
    ...(action === 'fulfill' && op.bodyFile !== undefined ? { bodyFile: op.bodyFile } : {}),
    delayMs: baseDelay,
  }
}

/** mock 规则摘要（报告 R13 mock 摘要用，去掉大字段 json 只留形状）。 */
function describeMockRule(op: any): any {
  const rule: any = { urlPattern: String(op.urlPattern), action: op.action }
  if (op.status !== undefined) rule.status = op.status
  if (typeof op.delayMs === 'number' && op.delayMs > 0) rule.delayMs = op.delayMs
  if (Array.isArray(op.sequence)) rule.sequence = op.sequence.length
  if (typeof op.failTimes === 'number') rule.failTimes = op.failTimes
  if (op.bodyFile !== undefined) rule.bodyFile = String(op.bodyFile)
  if (op.json !== undefined) rule.hasJson = true
  return rule
}

export { planMockResponse, describeMockRule }
