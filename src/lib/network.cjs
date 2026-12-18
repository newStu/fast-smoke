'use strict'
/**
 * 网络捕获的诊断辅助（纯函数，node --test 直测）：
 * - URL query 值打码（保留 path 与参数名；报告 / 截图 / console 错误统一走这里）；
 * - 请求去重汇总（url + method + status 全同合并计 count，total 为原始条数）；
 * - urlPattern 匹配（默认子串；`/pattern/flags` 形式当正则）与 request 断言的匹配计数。
 */

/** query 参数值打码：保留 path、参数名、#hash；无 query 原样返回。 */
function redactUrl(raw) {
  const input = String(raw == null ? '' : raw)
  if (!input) return ''
  const hashIdx = input.indexOf('#')
  const beforeHash = hashIdx >= 0 ? input.slice(0, hashIdx) : input
  const hash = hashIdx >= 0 ? input.slice(hashIdx) : ''
  const queryIdx = beforeHash.indexOf('?')
  if (queryIdx < 0) return input
  const base = beforeHash.slice(0, queryIdx)
  const query = beforeHash.slice(queryIdx + 1)
  if (!query) return input
  const redacted = query
    .split('&')
    .map((part) => {
      if (!part) return part
      const eq = part.indexOf('=')
      if (eq < 0) return part
      return part.slice(0, eq + 1) + '***'
    })
    .join('&')
  return base + '?' + redacted + hash
}

/** 把任意文本里的 http(s) URL query 值打码（console 错误同规则）。 */
function redactText(text) {
  return String(text == null ? '' : text).replace(/https?:\/\/[^\s"'<>]+/gi, (match) => {
    // 句子里的 URL 尾部常跟标点（: , . ; ! ? )），先剥出来再打码，避免标点被当成 query 值
    const trimmed = match.replace(/[),.;:!?]+$/, '')
    const suffix = match.slice(trimmed.length)
    return redactUrl(trimmed) + suffix
  })
}

/** 请求记录去重汇总：{ total, requests: [{ url, method, status, count }] }，按首次出现排序。 */
function summarizeNetwork(entries) {
  const list = Array.isArray(entries) ? entries : []
  const byKey = new Map()
  const requests = []
  for (const entry of list) {
    const url = redactUrl(entry.url)
    const method = String(entry.method || 'GET').toUpperCase()
    const status = entry.status == null ? null : entry.status
    const key = method + ' ' + url + ' ' + (status == null ? 'null' : String(status))
    const existing = byKey.get(key)
    if (existing) {
      existing.count += 1
      continue
    }
    const item = { url, method, status, count: 1 }
    byKey.set(key, item)
    requests.push(item)
  }
  return { total: list.length, requests }
}

/**
 * 解析 urlPattern：
 * - `/pattern/flags`（至少含首尾 `/` 且中间非空、flags 仅字母）→ 正则；
 * - 其它（如 `/api/echo` 只有一个 `/`）→ 子串。
 */
function parseUrlPattern(pattern) {
  const raw = String(pattern == null ? '' : pattern)
  if (raw.length > 2 && raw.startsWith('/')) {
    const last = raw.lastIndexOf('/')
    if (last > 0) {
      const flags = raw.slice(last + 1)
      // 只有合法正则标志才算 `/pattern/flags`；`/api/echo` 的 "echo" 不是标志 → 子串
      if (/^[dgimsuvy]*$/.test(flags)) {
        const source = raw.slice(1, last)
        try {
          // eslint-disable-next-line no-new
          new RegExp(source, flags)
          return { type: 'regex', source, flags }
        } catch (err) {
          return { type: 'invalid', error: err && err.message ? err.message : String(err) }
        }
      }
    }
  }
  return { type: 'substring', value: raw }
}

function validateUrlPattern(pattern) {
  if (typeof pattern !== 'string' || !pattern.trim()) return 'urlPattern 必须是非空字符串'
  const parsed = parseUrlPattern(pattern)
  if (parsed.type === 'invalid') return 'urlPattern 正则无效: ' + parsed.error
  if (parsed.type === 'regex') {
    try {
      // eslint-disable-next-line no-new
      new RegExp(parsed.source, parsed.flags)
    } catch (err) {
      return 'urlPattern 正则无效: ' + (err && err.message ? err.message : String(err))
    }
  }
  return null
}

function compileUrlPattern(pattern) {
  const parsed = parseUrlPattern(pattern)
  if (parsed.type === 'invalid' || parsed.type === 'regex') {
    let regex
    try {
      regex = new RegExp(parsed.source, parsed.flags)
    } catch (err) {
      throw new Error('无效的 urlPattern 正则: ' + (err && err.message ? err.message : String(err)))
    }
    return (url) => {
      regex.lastIndex = 0
      return regex.test(String(url == null ? '' : url))
    }
  }
  const needle = parsed.value
  return (url) => String(url == null ? '' : url).includes(needle)
}

/** 统计满足 urlPattern + method + status 的请求条数（spec 字段缺省即不过滤）。 */
function countMatchedRequests(entries, spec) {
  const test = compileUrlPattern(spec.urlPattern)
  const method = spec.method ? String(spec.method).toUpperCase() : null
  const status = spec.status == null ? null : Number(spec.status)
  let count = 0
  for (const entry of entries || []) {
    if (method && String(entry.method || 'GET').toUpperCase() !== method) continue
    if (status !== null && entry.status !== status) continue
    if (!test(entry.url)) continue
    count += 1
  }
  return count
}

/** 最近 limit 条请求（尾部），URL 已打码，供诊断包 / request-missing 使用。 */
function recentRequests(entries, limit = 20) {
  const list = Array.isArray(entries) ? entries : []
  return list.slice(Math.max(0, list.length - limit)).map((entry) => ({
    url: redactUrl(entry.url),
    method: String(entry.method || 'GET').toUpperCase(),
    status: entry.status == null ? null : entry.status,
    ts: entry.ts == null ? null : entry.ts,
  }))
}

module.exports = {
  redactUrl,
  redactText,
  summarizeNetwork,
  parseUrlPattern,
  validateUrlPattern,
  compileUrlPattern,
  countMatchedRequests,
  recentRequests,
}
