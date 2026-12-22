/**
 * 请求头注入与登录态参数的纯函数（V3 R8），node --test 直测。
 * - parseHeaderPair / parseHeaderArgs：CLI `--header "名字: 值"` 解析（可多次，同名后值覆盖先值）；
 * - headersToObject：数组 → Playwright extraHTTPHeaders 用的 { name: value }；
 * - redactHeadersForReport：报告只记头名，值一律 `***`（日志 / 事件 / 控制通道同样不出现明文）；
 * - resolveStorageStateArg：`--storage-state` 支持 `env:<变量名>` 从环境变量读取 JSON 内容。
 */

export interface HeaderEntry {
  name: string
  value: string
}

export type HeaderParseResult =
  | { ok: true; header: HeaderEntry }
  | { ok: false; error: string }

/** 头名：token 字符（RFC 7230 tchar），不允许空白 / 冒号。 */
const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const STORAGE_STATE_ENV_PREFIX = 'env:'

/** 解析单条 --header "名字: 值"（第一个冒号分隔，值可含冒号；值允许为空吗？不允许——空值请用 --header 名字:""）。 */
function parseHeaderPair(raw: unknown): HeaderParseResult {
  const text = String(raw == null ? '' : raw)
  const colon = text.indexOf(':')
  if (colon < 0) return { ok: false, error: '--header 需要 "名字: 值" 形式（如 --header "Authorization: Bearer xxx"）' }
  const name = text.slice(0, colon).trim()
  const value = text.slice(colon + 1).trim()
  if (!name || !HEADER_NAME_RE.test(name)) {
    return { ok: false, error: '--header 的头名非法（只含 token 字符，不含空白 / 冒号）: ' + JSON.stringify(name) }
  }
  if (!value) return { ok: false, error: '--header "' + name + '" 的值不能为空（写 名字: 值）' }
  return { ok: true, header: { name, value } }
}

/** 解析多条原始 --header 值：S 级结果（ok + headers + 错误清单）。同名头（大小写不敏感）后值覆盖先值。 */
function parseHeaderArgs(rawList: unknown): { ok: boolean; headers: HeaderEntry[]; error?: string } {
  const list = Array.isArray(rawList) ? rawList : []
  const byLower = new Map<string, HeaderEntry>()
  for (const raw of list) {
    const parsed = parseHeaderPair(raw)
    if (!parsed.ok) return { ok: false, headers: [], error: parsed.error }
    byLower.set(parsed.header.name.toLowerCase(), parsed.header)
  }
  return { ok: true, headers: Array.from(byLower.values()) }
}

/** 数组 → Playwright extraHTTPHeaders 对象（保留最后一次给出的名字拼写）。 */
function headersToObject(headers: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  for (const header of Array.isArray(headers) ? headers : []) {
    if (!header || typeof header.name !== 'string' || !header.name) continue
    out[header.name] = String(header.value == null ? '' : header.value)
  }
  return out
}

/** 命令行回显 / 日志用：把一条 `"Name: value"` 的行内参数脱敏为 `"Name: ***"`。 */
function maskHeaderArgument(raw: unknown): string {
  const text = String(raw == null ? '' : raw)
  const colon = text.indexOf(':')
  return colon >= 0 ? text.slice(0, colon) + ': ***' : '***'
}

/** 报告 / 日志用：只保留头名，值一律 `***`（空数组返回 []）。 */
function redactHeadersForReport(headers: unknown): Array<{ name: string; value: string }> {
  const list = Array.isArray(headers) ? headers : []
  return list
    .filter((header: any) => header && typeof header.name === 'string' && header.name.trim())
    .map((header: any) => ({ name: String(header.name), value: '***' }))
}

export interface ResolvedStorageState {
  ok: boolean
  /** 来源类型：file = 路径文件；env = 环境变量里的 JSON 内容（只在内存里交给 Playwright，不落盘） */
  kind?: 'file' | 'env'
  /** file 时为路径；env 时为环境变量名 */
  ref?: string
  /** env 时为 JSON 字符串内容（解析后直接传对象给 context）；file 时为 null */
  content?: string | null
  /** 报告 authSource 记法（V3 R6/R8）：`storage-state: <path>` / `storage-state: env:<NAME>` */
  authSource?: string
  error?: string
}

/**
 * 解析 --storage-state 的值：
 * - `env:<NAME>`：从 env 读取 JSON 字符串；未设置 / 空 → 明确报错（未传环境变量）；
 * - 其它：按文件路径原样返回（存在性由适配器 launch 校验，保留旧行为）。
 */
function resolveStorageStateArg(raw: unknown, env: Record<string, string | undefined> = {}): ResolvedStorageState | null {
  if (raw === undefined || raw === null || raw === '') return null
  const text = String(raw)
  if (text.startsWith(STORAGE_STATE_ENV_PREFIX)) {
    const name = text.slice(STORAGE_STATE_ENV_PREFIX.length).trim()
    if (!name) return { ok: false, error: '--storage-state env:<变量名> 缺少环境变量名' }
    const content = env[name]
    if (content === undefined || content === '') {
      return { ok: false, error: '--storage-state 引用的环境变量 ' + name + ' 未设置或为空（先 export ' + name + '=\'<storageState JSON>\'）' }
    }
    return { ok: true, kind: 'env', ref: name, content, authSource: 'storage-state: env:' + name }
  }
  return { ok: true, kind: 'file', ref: text, content: null, authSource: 'storage-state: ' + text }
}

export {
  HEADER_NAME_RE,
  STORAGE_STATE_ENV_PREFIX,
  parseHeaderPair,
  parseHeaderArgs,
  headersToObject,
  maskHeaderArgument,
  redactHeadersForReport,
  resolveStorageStateArg,
}
