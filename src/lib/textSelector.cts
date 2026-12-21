/**
 * text= / text*= 目标匹配语义（纯函数，node --test 直测）。2026-12-21 BC2 迁 TS（行为零变化）。
 * 语义锁死（方案「目标定位与选择器」）：基于 innerText，trim + 连续空白折叠 + 大小写敏感；
 * 只考虑可见元素；全部匹配按文档序；取「后代元素数最少」者为最小可见元素（并列全返回，交给 strict 判歧义）。
 *
 * 同一份函数会被 toString() 注入页面里的自定义选择器引擎（executors/playwright.cjs），
 * 因此这里只能写自包含的纯逻辑：不许引用模块级常量 / import 其他函数（类型标注会被剥离，不影响注入文本的可执行性）。
 */

/** trim + 连续空白折叠（含换行 / tab / NBSP）。 */
function normalizeText(value: unknown): string {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim()
}

/** 已归一化的文本与查询做比较；大小写敏感。空查询不匹配任何元素。 */
function matchesText(normalizedText: unknown, normalizedQuery: unknown, contains?: boolean): boolean {
  const text = String(normalizedText == null ? '' : normalizedText)
  const query = String(normalizedQuery == null ? '' : normalizedQuery)
  if (!query) return false
  return contains ? text.indexOf(query) >= 0 : text === query
}

/** 候选元素（按文档序）：text 为 innerText 原文，visible 为可见性，descendantCount 为后代元素数。 */
interface TextCandidate {
  text?: unknown
  visible?: unknown
  descendantCount?: unknown
  [key: string]: unknown
}

/**
 * 返回所有可见匹配中 descendantCount 最小者（保持原序，保留 candidate 对象本身）。
 */
function pickMinimalMatches(candidates: TextCandidate[] | null | undefined, query: unknown, contains?: boolean): TextCandidate[] {
  const normalizedQuery = normalizeText(query)
  if (!normalizedQuery) return []
  const matched: Array<{ candidate: TextCandidate; descendantCount: number }> = []
  for (const candidate of candidates || []) {
    if (!candidate || !candidate.visible) continue
    const normalized = normalizeText(candidate.text)
    if (!matchesText(normalized, normalizedQuery, contains)) continue
    const descendantCount = Number(candidate.descendantCount)
    matched.push({ candidate, descendantCount: Number.isFinite(descendantCount) ? descendantCount : 0 })
  }
  if (!matched.length) return []
  let min = Infinity
  for (const item of matched) {
    if (item.descendantCount < min) min = item.descendantCount
  }
  return matched.filter((item) => item.descendantCount === min).map((item) => item.candidate)
}

export { normalizeText, matchesText, pickMinimalMatches }
export type { TextCandidate }
