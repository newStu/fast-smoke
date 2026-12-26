/**
 * 网络捕获的诊断辅助（纯函数，node --test 直测）。2026-12-21 BC2 迁 TS（行为零变化）。
 * - URL query 值打码（保留 path 与参数名；报告 / 截图 / console 错误统一走这里）；
 * - 请求去重汇总（url + method + status 全同合并计 count，total 为原始条数）；
 * - urlPattern 匹配（默认子串；`/pattern/flags` 形式当正则）与 request 断言的匹配计数。
 */

/** query 参数值打码：保留 path、参数名、#hash；无 query 原样返回。 */
function redactUrl(raw: unknown): string {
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
function redactText(text: unknown): string {
  return String(text == null ? '' : text).replace(/https?:\/\/[^\s"'<>]+/gi, (match) => {
    // 句子里的 URL 尾部常跟标点（: , . ; ! ? )），先剥出来再打码，避免标点被当成 query 值
    const trimmed = match.replace(/[),.;:!?]+$/, '')
    const suffix = match.slice(trimmed.length)
    return redactUrl(trimmed) + suffix
  })
}

export interface RequestRecord {
  url: string
  method?: string
  status?: number | null
  ts?: number | null
}

export interface RequestSummary {
  url: string
  method: string
  status: number | null
  count: number
}

/** 请求记录去重汇总：{ total, requests: [...] }，按首次出现排序。 */
function summarizeNetwork(entries: unknown): { total: number; requests: RequestSummary[] } {
  const list = (Array.isArray(entries) ? entries : []) as RequestRecord[]
  const byKey = new Map<string, RequestSummary>()
  const requests: RequestSummary[] = []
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
    const item: RequestSummary = { url, method, status, count: 1 }
    byKey.set(key, item)
    requests.push(item)
  }
  return { total: list.length, requests }
}

export type UrlPattern =
  | { type: 'regex'; source: string; flags: string }
  | { type: 'invalid'; error: string }
  | { type: 'substring'; value: string }

/**
 * 解析 urlPattern：
 * - `/pattern/flags`（至少含首尾 `/` 且中间非空、flags 仅字母）→ 正则；
 * - 其它（如 `/api/echo` 只有一个 `/`）→ 子串。
 */
function parseUrlPattern(pattern: unknown): UrlPattern {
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
        } catch (err: any) {
          return { type: 'invalid', error: err && err.message ? err.message : String(err) }
        }
      }
    }
  }
  return { type: 'substring', value: raw }
}

function validateUrlPattern(pattern: unknown): string | null {
  if (typeof pattern !== 'string' || !pattern.trim()) return 'urlPattern 必须是非空字符串'
  const parsed = parseUrlPattern(pattern)
  if (parsed.type === 'invalid') return 'urlPattern 正则无效: ' + parsed.error
  if (parsed.type === 'regex') {
    try {
      // eslint-disable-next-line no-new
      new RegExp(parsed.source, parsed.flags)
    } catch (err: any) {
      return 'urlPattern 正则无效: ' + (err && err.message ? err.message : String(err))
    }
  }
  return null
}

function compileUrlPattern(pattern: unknown): (url: unknown) => boolean {
  const parsed = parseUrlPattern(pattern)
  if (parsed.type === 'invalid' || parsed.type === 'regex') {
    // 原实现（.cjs）对 'invalid' 也会走到这里：source / flags 为 undefined → new RegExp(undefined, undefined)，
    // 行为零变化起见用 any 透传（实际调用前 flowSchema 已 validateUrlPattern，invalid 为死路径）
    const legacy = parsed as { source?: string; flags?: string }
    let regex: RegExp
    try {
      regex = new RegExp(legacy.source as string, legacy.flags as string)
    } catch (err: any) {
      throw new Error('无效的 urlPattern 正则: ' + (err && err.message ? err.message : String(err)))
    }
    return (url: unknown) => {
      regex.lastIndex = 0
      return regex.test(String(url == null ? '' : url))
    }
  }
  const needle = parsed.value
  return (url: unknown) => String(url == null ? '' : url).includes(needle)
}

export interface RequestSpec {
  urlPattern?: string
  method?: string
  status?: number | null
}

/** 统计满足 urlPattern + method + status 的请求条数（spec 字段缺省即不过滤）。 */
function countMatchedRequests(entries: unknown, spec: RequestSpec): number {
  const test = compileUrlPattern(spec.urlPattern)
  const method = spec.method ? String(spec.method).toUpperCase() : null
  const status = spec.status == null ? null : Number(spec.status)
  let count = 0
  for (const entry of (Array.isArray(entries) ? entries : []) as RequestRecord[]) {
    if (method && String(entry.method || 'GET').toUpperCase() !== method) continue
    if (status !== null && entry.status !== status) continue
    if (!test(entry.url)) continue
    count += 1
  }
  return count
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** 请求头子集匹配（V4 F1）：键名大小写不敏感，给出的键值全等（字符串化），其余头不参与。 */
function headersSubsetMatch(actualHeaders: unknown, expectedHeaders: unknown): boolean {
  if (!isPlainObject(expectedHeaders)) return true
  const actual = new Map<string, string>()
  if (isPlainObject(actualHeaders)) {
    for (const key of Object.keys(actualHeaders)) actual.set(key.toLowerCase(), String(actualHeaders[key]))
  }
  return Object.keys(expectedHeaders).every((key) => actual.get(key.toLowerCase()) === String(expectedHeaders[key]))
}

/** URL query 子集匹配（V4 F1）：期望的每个参数键值全等（字符串化；同参数多值取首个），其余参数不参与。 */
function querySubsetMatch(url: unknown, expectedQuery: unknown): boolean {
  if (!isPlainObject(expectedQuery)) return true
  const raw = String(url == null ? '' : url)
  const qIdx = raw.indexOf('?')
  if (qIdx < 0) return false
  const params = new URLSearchParams(raw.slice(qIdx + 1))
  return Object.keys(expectedQuery).every((key) => {
    const actual = params.get(key)
    return actual !== null && actual === String(expectedQuery[key])
  })
}

/** 最近 limit 条请求（尾部），URL 已打码，供诊断包 / request-missing 使用。 */
function recentRequests(entries: unknown, limit = 20): Array<{ url: string; method: string; status: number | null; ts: number | null }> {
  const list = (Array.isArray(entries) ? entries : []) as RequestRecord[]
  return list.slice(Math.max(0, list.length - limit)).map((entry) => ({
    url: redactUrl(entry.url),
    method: String(entry.method || 'GET').toUpperCase(),
    status: entry.status == null ? null : entry.status,
    ts: entry.ts == null ? null : entry.ts,
  }))
}

export {
  redactUrl,
  redactText,
  summarizeNetwork,
  parseUrlPattern,
  validateUrlPattern,
  compileUrlPattern,
  countMatchedRequests,
  recentRequests,
  headersSubsetMatch,
  querySubsetMatch,
}
