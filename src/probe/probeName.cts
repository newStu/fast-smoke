/**
 * 场景探测 probe —— 产物命名（场景探测方案 F1，纯函数 node --test 直测）。
 * 产物名 `<host>-<slug>`：host 取 URL 主机名（带端口时 `host_port`），slug 取路径末段（空 / 根路径取 'index'）；
 * 全程过 SAFE_FILE_NAME_RE 才允许写盘（产物落 smoke-out/probe/，无 flow 语义、不进 flow 产物文件夹）。
 */

import { SAFE_FILE_NAME_RE } from '../lib/patterns.cjs'

function probeArtifactBaseName(rawUrl: unknown): { ok: true; name: string } | { ok: false; error: string } {
  let url: URL
  try {
    url = new URL(String(rawUrl == null ? '' : rawUrl))
  } catch (_err) {
    return { ok: false, error: 'probe 需要合法 URL: ' + String(rawUrl == null ? '' : rawUrl) }
  }
  const host = (url.hostname || 'localhost').toLowerCase().replace(/[^A-Za-z0-9.-]/g, '_')
  const portPart = url.port ? '_' + url.port : ''
  // 路径先解码（浏览器 pathname 是 percent 编码），再取末段；解码失败按原文继续
  let decodedPathname = url.pathname
  try { decodedPathname = decodeURIComponent(url.pathname) } catch (_err) { /* 保留编码原文 */ }
  const segments = decodedPathname.split('/').filter((s) => s && s !== 'index.html' && s !== 'index.htm')
  const rawSlug = segments.length ? segments[segments.length - 1] : 'index'
  // slug 去扩展名 + 非法字符转 _
  const slug = rawSlug.replace(/\.[A-Za-z0-9]+$/, '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 60) || 'index'
  const name = host + portPart + '-' + (slug === '.' ? 'index' : slug)
  if (!SAFE_FILE_NAME_RE.test(name)) return { ok: false, error: 'probe 产物名不合法（安全文件名规则）: ' + name }
  return { ok: true, name }
}

export { probeArtifactBaseName }
