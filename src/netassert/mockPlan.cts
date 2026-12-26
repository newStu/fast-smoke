/**
 * 网络断言板块 · mock 计划纯函数（V3 R4 + V4 F1）：延迟响应 + 按命中次数分支 + occurrence 接管 + continue 透传。
 * delayMs：fulfill 延迟响应（弱网模拟主手段）；sequence：按命中次序取响应，超出沿用最后一项；
 * failTimes K：前 K 次命中 abort 失败，之后走本条 mock 的 fulfill 配置（自动重试场景前提）；
 * occurrence N（V4 F1）：只接管第 N 次命中，其余命中 passthrough 放行真实后端；
 * action continue（V4 F1）：不改响应体、延迟透传真实后端（弱化真实接口的主手段，不再手写固定 body）。
 * action hold（V4 F2）：命中后挂起请求（route 不 fulfill 不 abort），由 mockRelease op 释放；规则必须带 id。
 */

export interface MockPlanEntry {
  action: 'abort' | 'fulfill' | 'continue' | 'hold' | 'passthrough'
  status: number
  json?: unknown
  bodyFile?: string
  delayMs: number
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** 第 hitIndex（0 起始）次命中某 mock 规则时实际采用的响应计划（纯函数，不改入参）。 */
function planMockResponse(op: any, hitIndex: number): MockPlanEntry {
  const baseDelay = typeof op.delayMs === 'number' && Number.isFinite(op.delayMs) && op.delayMs > 0 ? op.delayMs : 0
  const baseStatus = op.status === undefined ? 200 : op.status
  const index = Number.isInteger(hitIndex) && hitIndex >= 0 ? hitIndex : 0
  // occurrence 门（V4 F1）：非目标次序的命中放行（passthrough），目标次序按规则其余字段接管
  const occurrence = Number.isInteger(op.occurrence) && op.occurrence >= 1 ? op.occurrence : null
  if (occurrence !== null && index + 1 !== occurrence) {
    return { action: 'passthrough', status: baseStatus, delayMs: 0 }
  }
  if (Array.isArray(op.sequence) && op.sequence.length > 0) {
    const entry = op.sequence[Math.min(index, op.sequence.length - 1)] || {}
    const entryAction = entry.action === 'abort' ? 'abort' : entry.action === 'continue' ? 'continue' : 'fulfill'
    return {
      action: entryAction,
      status: entry.status === undefined ? baseStatus : entry.status,
      ...(entry.json !== undefined ? { json: entry.json } : {}),
      ...(entry.bodyFile !== undefined ? { bodyFile: entry.bodyFile } : {}),
      delayMs: typeof entry.delayMs === 'number' && Number.isFinite(entry.delayMs) && entry.delayMs > 0 ? entry.delayMs : baseDelay,
    }
  }
  if (typeof op.failTimes === 'number' && Number.isInteger(op.failTimes) && op.failTimes >= 0 && index < op.failTimes) {
    return { action: 'abort', status: baseStatus, delayMs: baseDelay }
  }
  const action: MockPlanEntry['action'] = op.action === 'abort' ? 'abort' : op.action === 'continue' ? 'continue' : op.action === 'hold' ? 'hold' : 'fulfill'
  return {
    action,
    status: baseStatus,
    ...(action === 'fulfill' && op.json !== undefined ? { json: op.json } : {}),
    ...(action === 'fulfill' && op.bodyFile !== undefined ? { bodyFile: op.bodyFile } : {}),
    delayMs: baseDelay,
  }
}

/** mock 规则摘要（报告 R13 mock 摘要用，去掉大字段 json 只留形状；匹配面字段只记存在性，值不进报告）。 */
function describeMockRule(op: any): any {
  const rule: any = { urlPattern: String(op.urlPattern), action: op.action }
  if (op.id !== undefined) rule.id = String(op.id)
  if (op.method !== undefined) rule.method = String(op.method).toUpperCase()
  if (op.occurrence !== undefined) rule.occurrence = op.occurrence
  if (isPlainObject(op.headers)) rule.hasHeaders = true
  if (isPlainObject(op.query)) rule.hasQuery = true
  if (op.status !== undefined) rule.status = op.status
  if (typeof op.delayMs === 'number' && op.delayMs > 0) rule.delayMs = op.delayMs
  if (Array.isArray(op.sequence)) rule.sequence = op.sequence.length
  if (typeof op.failTimes === 'number') rule.failTimes = op.failTimes
  if (op.bodyFile !== undefined) rule.bodyFile = String(op.bodyFile)
  if (op.json !== undefined) rule.hasJson = true
  return rule
}

export { planMockResponse, describeMockRule }
