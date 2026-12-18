'use strict'
/**
 * text= / text*= 目标匹配语义（纯函数，node --test 直测）。
 * 语义锁死（方案「目标定位与选择器」）：基于 innerText，trim + 连续空白折叠 + 大小写敏感；
 * 只考虑可见元素；全部匹配按文档序；取「后代元素数最少」者为最小可见元素（并列全返回，交给 strict 判歧义）。
 *
 * 同一份函数会被 toString() 注入页面里的自定义选择器引擎（executors/playwright.cjs），
 * 因此这里只能写自包含的纯逻辑：不许引用模块级常量 / import 其他函数。
 */

/** trim + 连续空白折叠（含换行 / tab / NBSP）。 */
function normalizeText(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim()
}

/** 已归一化的文本与查询做比较；大小写敏感。空查询不匹配任何元素。 */
function matchesText(normalizedText, normalizedQuery, contains) {
  const text = String(normalizedText == null ? '' : normalizedText)
  const query = String(normalizedQuery == null ? '' : normalizedQuery)
  if (!query) return false
  return contains ? text.indexOf(query) >= 0 : text === query
}

/**
 * candidates: [{ text, visible, descendantCount, ...任意附带字段 }]（按文档序）。
 * 返回所有可见匹配中 descendantCount 最小者（保持原序，保留 candidate 对象本身）。
 */
function pickMinimalMatches(candidates, query, contains) {
  const normalizedQuery = normalizeText(query)
  if (!normalizedQuery) return []
  const matched = []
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

module.exports = {
  normalizeText,
  matchesText,
  pickMinimalMatches,
}
