'use strict'
/**
 * flow target → Playwright 选择器翻译（纯函数）。
 * `text=xxx` 精确 / `text*=xxx` 包含 → 自定义引擎 `smoke-text` / `smoke-text-contains`（参数 encodeURIComponent，
 * 保留空格 / 换行 / 等号等字符）；其它一律当 CSS 原样透传。
 * 匹配语义不在这里做（见 textSelector.cjs），这里只做前缀与编码。
 */

const TEXT_ENGINE = 'smoke-text'
const TEXT_CONTAINS_ENGINE = 'smoke-text-contains'

function parseTargetSelector(target) {
  const raw = String(target == null ? '' : target)
  if (raw.startsWith('text*=')) {
    const query = raw.slice('text*='.length)
    return { engine: 'text-contains', query, selector: TEXT_CONTAINS_ENGINE + '=' + encodeURIComponent(query) }
  }
  if (raw.startsWith('text=')) {
    const query = raw.slice('text='.length)
    return { engine: 'text', query, selector: TEXT_ENGINE + '=' + encodeURIComponent(query) }
  }
  return { engine: 'css', query: null, selector: raw }
}

/** 把 target 翻译成可交给 Playwright locator() 的选择器；可选 index → nth(index)。 */
function translateTarget(target) {
  return parseTargetSelector(target).selector
}

/** 校验期的轻量检查：空串 / 空 text 查询直接拒绝。返回错误文案或 null。 */
function validateTarget(target) {
  if (typeof target !== 'string' || !target.trim()) return 'target 必须是非空字符串'
  const parsed = parseTargetSelector(target)
  if ((parsed.engine === 'text' || parsed.engine === 'text-contains') && !parsed.query.trim()) {
    return 'text= / text*= 的匹配文本不能为空'
  }
  return null
}

module.exports = {
  TEXT_ENGINE,
  TEXT_CONTAINS_ENGINE,
  parseTargetSelector,
  translateTarget,
  validateTarget,
}
