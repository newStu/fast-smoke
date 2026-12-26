/**
 * 网络断言板块 · flow 扫描纯函数（V3 R2/R4 + 接口契约断言线）：
 * - collectImplicitCaptureRules：启动前扫描 flow 里 apiAssert / paramDep 的捕获规则（隐式注册，无需显式 apiCapture）；
 * - flowUsesTrafficCapture：flow 是否走流量落盘（run 前清理旧 traffic / 报告带 requestSequence 的判据）；
 * - flowUsesNetworkAssertions：flow 是否用了网络断言能力（旧 flow 报告形状 / HTML 展示保持不变的门槛）。
 */

export interface CaptureRule {
  urlPattern?: string
  method?: string
  all?: boolean
  source: string
}

function opListsOf(flow: any): any[] {
  if (!flow || typeof flow !== 'object') return []
  const lists: any[] = []
  if (Array.isArray(flow.setup)) lists.push(...flow.setup)
  if (Array.isArray(flow.steps)) lists.push(...flow.steps)
  if (Array.isArray(flow.expectedChecks)) lists.push(...flow.expectedChecks)
  return lists.filter((op) => op && typeof op === 'object')
}

/**
 * 启动前隐式捕获规则：所有 apiAssert 的 urlPattern/method + paramDep 的 from 来源。
 * apiCapture 不在此列——它在 op 执行位置由执行器注册（作用于其后的响应，见 contracts）。
 */
function collectImplicitCaptureRules(flow: any): CaptureRule[] {
  const rules: CaptureRule[] = []
  for (const op of opListsOf(flow)) {
    if (op.op === 'apiAssert') {
      rules.push({ urlPattern: op.urlPattern, ...(op.method !== undefined ? { method: op.method } : {}), source: 'apiAssert' })
    } else if (op.op === 'paramDep') {
      if (typeof op.from === 'string') rules.push({ urlPattern: op.from, source: 'paramDep.from' })
    }
  }
  return rules
}

/** flow 是否启用流量捕获（apiCapture / apiAssert / paramDep）。 */
function flowUsesTrafficCapture(flow: any): boolean {
  return opListsOf(flow).some((op) => op.op === 'apiCapture' || op.op === 'apiAssert' || op.op === 'paramDep')
}

/** flow 是否使用网络断言能力（V3 R2/R4 + V4 F2 竞态线）：旧 flow 报告不带 requestSequence、HTML 不渲染网络板块。 */
function flowUsesNetworkAssertions(flow: any): boolean {
  for (const op of opListsOf(flow)) {
    if (op.op === 'apiCapture' || op.op === 'apiAssert' || op.op === 'order' || op.op === 'forbid' || op.op === 'paramDep' || op.op === 'responseOrder') return true
    if (op.op === 'request' && (op.count !== undefined || op.atMost !== undefined || op.not !== undefined)) return true
    if (op.op === 'mock' && (op.delayMs !== undefined || op.sequence !== undefined || op.failTimes !== undefined || op.action === 'hold')) return true
    if (op.op === 'mockRelease') return true
  }
  return false
}

/** flow 是否包含任一会触发网络捕获需求（含 expectedChecks 里的 paramDep）。 */
function flowNeedsNetworkCapture(flow: any): boolean {
  return flowUsesTrafficCapture(flow) || opListsOf(flow).some((op) => op.op === 'order' || op.op === 'forbid')
}

/** flow 是否含接口契约 op（apiCapture / apiAssert）：契约文档 <name>.api.json/html 的生成门槛（P2）。 */
function flowUsesApiContract(flow: any): boolean {
  return opListsOf(flow).some((op) => op.op === 'apiCapture' || op.op === 'apiAssert')
}

export { collectImplicitCaptureRules, flowUsesTrafficCapture, flowUsesNetworkAssertions, flowNeedsNetworkCapture, flowUsesApiContract }
