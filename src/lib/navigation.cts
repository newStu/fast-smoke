/**
 * goto 目标解析（纯函数，node --test 直测）。2026-12-21 BC2 迁 TS（行为零变化）。
 * 优先级：flow.baseUrl > adapter.launch 返回的 baseUrl > adapter.baseUrl（方案「流程文件格式」：
 * flow.baseUrl 可选，覆盖适配器默认入口）；绝对 URL 原样使用；相对 url / path 拼到 base 后。
 */

function isAbsoluteUrl(value: unknown): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(String(value || ''))
}

function joinUrl(base: unknown, relative: unknown): string | null {
  const root = String(base || '').replace(/\/+$/, '')
  const rel = String(relative || '')
  if (!root) return null
  return root + (rel.startsWith('/') ? rel : '/' + rel)
}

interface GotoBases {
  flowBaseUrl?: string
  launchBaseUrl?: string
  adapterBaseUrl?: string
}

function resolveGotoUrl(op: { url?: string; path?: string } | null | undefined, bases: GotoBases = {}): string | null {
  const base = bases.flowBaseUrl || bases.launchBaseUrl || bases.adapterBaseUrl || ''
  if (op && op.url !== undefined) {
    if (isAbsoluteUrl(op.url)) return op.url
    return base ? joinUrl(base, op.url) : null
  }
  if (op && op.path !== undefined) {
    return base ? joinUrl(base, op.path) : null
  }
  return null
}

export { isAbsoluteUrl, joinUrl, resolveGotoUrl }
