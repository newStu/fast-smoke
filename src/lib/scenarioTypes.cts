/**
 * 场景类型模型（V3 R14）纯函数：声明值归一校验、按 op 集合推断、声明与推断合成。
 * 内建清单可扩展：未知类型只显示 chips，不影响既有渲染；旧 flow 无声明无命中 → 空数组，
 * 报告不出现 scenarioTypes 字段（展示零变化）。
 */

/** 内建场景类型与展示顺序（报告按此序渲染 chips；可扩展——未知类型追加在尾部）。 */
const KNOWN_SCENARIO_TYPES: readonly string[] = Object.freeze([
  'request-order',
  'api-assert',
  'content',
  'interaction',
  'navigation',
  'error-empty',
  'condition',
  'visual',
  'parameterized',
])

/** 归一声明值：字符串或字符串数组 → 去重数组；非法返回 null（校验期报错）。 */
function normalizeScenarioTypes(value: unknown): string[] | null {
  if (typeof value === 'string') {
    const token = value.trim()
    return token ? [token] : null
  }
  if (Array.isArray(value)) {
    if (!value.length) return null
    const out: string[] = []
    for (const item of value) {
      if (typeof item !== 'string' || !item.trim()) return null
      const token = item.trim()
      if (!out.includes(token)) out.push(token)
    }
    return out
  }
  return null
}

interface ScenarioFlowShape {
  setup?: unknown[]
  steps?: unknown[]
  expectedChecks?: unknown[]
}

/**
 * 按 op 集合推断场景类型（纯函数、确定性；返回按内建清单顺序排列）。
 * 推断口径（方案「场景类型」节）：网络断言 op → request-order；请求 / 契约 op → api-assert；
 * goto / waitGone → navigation；交互派发 op → interaction；内容级 assert（text/contains/count）
 * 或 evaluate → content；screenshot → visual。error-empty / condition / parameterized 不推断
 * （语义在 mock 序与数据来源，op 集合看不出来）。
 */
function inferScenarioTypes(flow: ScenarioFlowShape | null | undefined): string[] {
  const ops: any[] = []
  for (const key of ['setup', 'steps', 'expectedChecks'] as const) {
    const list = flow && (flow as any)[key]
    if (Array.isArray(list)) ops.push(...list)
  }
  const has = (name: string) => ops.some((op) => op && typeof op === 'object' && op.op === name)
  const found = new Set<string>()
  if (has('order') || has('forbid') || has('paramDep') || has('responseOrder')) found.add('request-order')
  if (has('request') || has('apiCapture') || has('apiAssert') || has('streamCapture') || has('streamAssert')) found.add('api-assert')
  if (has('goto') || has('waitGone') || has('expectPopup') || has('switchPage') || has('closePage') || has('transition')) found.add('navigation')
  if (['click', 'input', 'type', 'selectOption', 'upload', 'scroll', 'move', 'drag', 'download', 'expectDialog', 'clipboardWrite'].some(has)) found.add('interaction')
  const contentAssert = ops.some((op) => op && typeof op === 'object' && op.op === 'assert'
    && (op.text !== undefined || op.contains !== undefined || op.count !== undefined))
  if (contentAssert || has('evaluate') || has('clipboardAssert')) found.add('content')
  if (has('screenshot')) found.add('visual')
  return KNOWN_SCENARIO_TYPES.filter((t) => found.has(t))
}

/**
 * 合成报告用类型：声明优先（原样保留，含未知类型），未声明才用推断；两者皆空 → []。
 */
function resolveScenarioTypes(flow: (ScenarioFlowShape & { scenarioType?: unknown }) | null | undefined): string[] {
  const declared = flow ? normalizeScenarioTypes(flow.scenarioType) : null
  if (declared) return declared
  return inferScenarioTypes(flow)
}

export { KNOWN_SCENARIO_TYPES, normalizeScenarioTypes, inferScenarioTypes, resolveScenarioTypes }
