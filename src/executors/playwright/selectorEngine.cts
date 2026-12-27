/**
 * playwright 执行器 · 自定义选择器引擎（架构治理方案 F1，自 playwright.cts 拆出）。
 * 职责边界：
 * - text= / text*= 引擎注入脚本生成与 selectors.register 注册（runFlow 在 adapter.launch 前
 *   await ensureSelectorEngines，必须在页面创建前完成）；
 * - 匹配纯函数来自 lib/textSelector.cjs，用 toString() 内联进页面脚本，
 *   保证「匹配语义单源」在 Node 测试与页面执行是同一段代码；
 * - describeTarget：op 结果消息里的目标描述（各 op 组共用）。
 * 不做任何交互；页面里只做「收集候选 → 纯函数选最小可见元素」，
 * 不绕过 Playwright 的 strict / auto-wait / actionability。
 */

import { selectors } from 'playwright-core'
import { normalizeText, matchesText, pickMinimalMatches } from '../../lib/textSelector.cjs'
import { TEXT_ENGINE, TEXT_CONTAINS_ENGINE } from '../../lib/targetSelector.cjs'

/**
 * 生成注入页面的自定义选择器引擎脚本。
 * 纯函数用 toString() 内联，保证「匹配语义单源」在 Node 测试与页面执行是同一段代码。
 */
export function buildTextSelectorEngineSource(contains: boolean): string {
  return [
    '(() => {',
    '  const normalizeText = ' + normalizeText.toString(),
    '  const matchesText = ' + matchesText.toString(),
    '  const pickMinimalMatches = ' + pickMinimalMatches.toString(),
    '  const contains = ' + (contains ? 'true' : 'false'),
    '  const isVisible = function (el) {',
    '    const rect = el.getBoundingClientRect()',
    '    if (!(rect.width > 0 && rect.height > 0)) return false',
    '    const style = getComputedStyle(el)',
    '    if (!style) return true',
    '    return style.visibility !== "hidden" && style.visibility !== "collapse"',
    '  }',
    '  const collect = function (root, selector) {',
    '    let query = ""',
    '    try { query = decodeURIComponent(String(selector == null ? "" : selector)) } catch (_err) { query = String(selector == null ? "" : selector) }',
    '    const all = root && root.querySelectorAll ? Array.from(root.querySelectorAll("*")) : []',
    '    const candidates = []',
    '    for (const el of all) {',
    '      if (!isVisible(el)) continue',
    '      const raw = el.innerText',
    '      if (!raw || !raw.trim()) continue',
    '      candidates.push({ el: el, text: raw, visible: true, descendantCount: el.querySelectorAll("*").length })',
    '    }',
    '    return pickMinimalMatches(candidates, query, contains).map((c) => c.el)',
    '  }',
    '  return {',
    '    query(root, selector) { return collect(root, selector)[0] || null },',
    '    queryAll(root, selector) { return collect(root, selector) },',
    '  }',
    '})()',
  ].join('\n')
}

let registrationPromise: Promise<void> | null = null

/** 注册自定义引擎（必须在页面创建前完成；runFlow 在 adapter.launch 前 await 它）。 */
export function ensureSelectorEngines(): Promise<void> {
  if (!registrationPromise) {
    registrationPromise = (async () => {
      await selectors.register(TEXT_ENGINE, { content: buildTextSelectorEngineSource(false) })
      await selectors.register(TEXT_CONTAINS_ENGINE, { content: buildTextSelectorEngineSource(true) })
    })().catch((err: unknown) => {
      registrationPromise = null
      throw err
    })
  }
  return registrationPromise
}

/** op 结果消息里的目标描述：带 index 时追加「(index N)」。 */
export function describeTarget(target: unknown, index: unknown): string {
  return index === undefined ? String(target) : String(target) + ' (index ' + index + ')'
}
