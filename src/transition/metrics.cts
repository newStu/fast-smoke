/**
 * SPA 软导航度量板块（SPA软导航度量方案 F1/F3）：
 * - 契约面：transition budget 键白名单（校验期与运行期同源）、flow 是否声明 transition 能力；
 * - repeat 汇总：按 stepIndex 对齐取中位数、重算 violations（budget 判定按遍，沿 perf 口径）；
 * - data-table 列可读结论。
 * 计时口径（方案 F2，Q3 拍板页面内打点）在执行器（executors/playwright.cts 的 transition 方法），
 * 这里的纯函数只处理报告面；node --test 直测。
 */

import type { FlowDefinition, TransitionEntry } from '../types/internal.cjs'
type ReportTransitions = { transitions?: TransitionEntry[] }

/** budget 可断言的指标键（白名单单源：flowSchema 校验 / 执行器判定 / repeat 重算三处共用）。 */
const TRANSITION_BUDGET_KEYS = ['settleMs']

/** flow 是否用了 transition op（setup / steps 扫描；expectedChecks 是只读检查段，不可能是 transition）。 */
function flowUsesTransitions(flow: Pick<FlowDefinition, 'steps' | 'setup'> | null | undefined): boolean {
  const phases = [flow && flow.setup, flow && flow.steps]
  for (const ops of phases) {
    if (!Array.isArray(ops)) continue
    for (const op of ops) {
      if (op && op.op === 'transition') return true
    }
  }
  return false
}

/** 中位数（偶数个取中间两值均分；与 perf/metrics.medianOf 同式，不跨模块引依赖保持自包含）。 */
function medianOf(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/**
 * repeat 汇总（方案 F3）：transitions 展示取跨遍中位数——按 stepIndex 对齐各遍条目，
 * settleMs 取中位数后重算 violations（某遍超标该遍即 fail，结论不一致整体判 fail 的口径不变）；
 * trigger / settle 条件取第一遍（声明性字段跨遍一致）；clockDistorted 任一遍为真即为真。
 * 遍数不一致（提前中止）对齐不上的条目丢弃；无 transition 数据的 reports 返回 undefined
 * （combineRepeatReports 回落第一遍原值）。
 */
function combineTransitionsForRepeat(reports: ReportTransitions[]): TransitionEntry[] | undefined {
  const groups = (Array.isArray(reports) ? reports : [])
    .map((report) => (report && Array.isArray(report.transitions) ? report.transitions : []))
    .filter((list) => list.length)
  if (!groups.length) return undefined
  const byStep = new Map<number, TransitionEntry[]>()
  for (const list of groups) {
    for (const item of list) {
      if (typeof item.stepIndex !== 'number') continue
      if (!byStep.has(item.stepIndex)) byStep.set(item.stepIndex, [])
      byStep.get(item.stepIndex)!.push(item)
    }
  }
  const combined: Array<TransitionEntry & { stepIndex: number }> = []
  for (const [stepIndex, group] of byStep) {
    if (group.length !== groups.length) continue
    const budgetItem = group.find((item) => typeof item.budget === 'number')
    const budget = budgetItem && typeof budgetItem.budget === 'number' ? budgetItem.budget : undefined
    const settleMsValues = group.map((item) => (typeof item.settleMs === 'number' ? item.settleMs : null))
    const settleMs = settleMsValues.some((v: number | null) => v === null) ? null : medianOf(settleMsValues as number[])
    const violation = budget && typeof settleMs === 'number' && settleMs > budget
      ? { budget, actual: settleMs }
      : null
    combined.push({
      stepIndex,
      trigger: group[0].trigger,
      settle: group[0].settle,
      settleMs,
      ...(budget !== undefined ? { budget } : {}),
      ...(violation ? { violation } : {}),
      ...(group.some((item) => item.clockDistorted === true) ? { clockDistorted: true } : {}),
    })
  }
  combined.sort((a, b) => a.stepIndex - b.stepIndex)
  return combined
}

/** data-table「过渡耗时」列可读结论（无 transition 返回 null → 单元格留空）。 */
function transitionReadoutOf(report: ReportTransitions | null | undefined): string | null {
  const items = report && Array.isArray(report.transitions) ? report.transitions : []
  if (!items.length) return null
  const violated = items.filter((item): item is TransitionEntry & {violation: NonNullable<TransitionEntry['violation']>} => !!item.violation)
  if (!violated.length) return items.length + ' 次过渡全达标'
  const bits: string[] = []
  for (const item of violated.slice(0, 2)) {
    bits.push('#' + item.stepIndex + ' settleMs=' + item.violation.actual + '>' + item.violation.budget)
  }
  return '超标 ' + violated.length + '/' + items.length + '（' + bits.join('；') + '）'
}

export {
  TRANSITION_BUDGET_KEYS,
  flowUsesTransitions,
  medianOf,
  combineTransitionsForRepeat,
  transitionReadoutOf,
}
