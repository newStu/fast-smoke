/**
 * MCP 工具层的本机报告页服务：MCP server 进程内按需起一个只绑 127.0.0.1 的静态文件服务，
 * 挂载 <cwd>/smoke-out/（报告 JSON / 自包含 HTML 报告 / 功能报告 / 截图 / 视频），
 * 把 smoke-out 内产物变成浏览器可点开的 http 地址（`/` 为目录索引页）。2026-12-21 BC9 迁 TS（行为零变化）。
 *
 * 安全边界（与 live 控制通道同口径的只读面）：
 * - 只绑 127.0.0.1，不绑外部网卡；
 * - Host 头校验（只接受 127.0.0.1 / localhost / [::1]，带可选端口）——防 DNS rebinding；
 * - 只接受 GET / HEAD（405 其余）；
 * - 路径 decode 后拒绝 `..` / 反斜杠 / NUL，resolve 结果必须落在 smoke-out 内；
 * - 响应 `Cache-Control: no-cache`（报告文件名固定、会被覆盖重生成，不能长缓存）+ nosniff。
 *
 * 零依赖：只用 node:http / node:fs / node:path。纯函数（contentTypeFor / isAllowedHost /
 * resolveStaticPath / parseRange / renderDirectoryIndex）node --test 直测。
 */

import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { aggregateDashboardData, renderDashboardHtml } from '../lib/dashboardHtml.cjs'
import { featureMapForProject } from '../lib/featureMeta.cjs'

const REPORT_HOST = '127.0.0.1'
const DEFAULT_OUT_DIR = 'smoke-out'
/** Host 头白名单：本机回环名（防 DNS rebinding，同 live 控制通道） */
const HOST_RE = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i

const MIME_TYPES: Readonly<Record<string, string>> = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jsonl': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.zip': 'application/zip',
})

function contentTypeFor(filePath: unknown): string {
  const ext = path.extname(String(filePath)).toLowerCase()
  return MIME_TYPES[ext] || 'application/octet-stream'
}

function isAllowedHost(hostHeader: unknown): boolean {
  return typeof hostHeader === 'string' && HOST_RE.test(hostHeader.trim())
}

type StaticPathResult =
  | { ok: true; abs: string; rel: string; isDir: boolean; stat: fs.Stats | null }
  | { ok: false; status: number; error: string }

/**
 * 请求 pathname（原始 URL 路径）→ { ok:true, abs, rel, isDir, stat } 或 { ok:false, status, error }。
 * rel 为 smoke-out 内的 POSIX 相对路径（root 自身为 ''）。
 */
function resolveStaticPath(rootAbs: string, rawPathname: string): StaticPathResult {
  let decoded: string
  try {
    decoded = decodeURIComponent(rawPathname)
  } catch (_err) {
    return { ok: false, status: 400, error: 'bad-path-encoding' }
  }
  if (decoded.includes('\0') || decoded.includes('\\')) {
    return { ok: false, status: 400, error: 'invalid-path' }
  }
  if (!decoded.startsWith('/')) {
    return { ok: false, status: 400, error: 'invalid-path' }
  }
  const segments = decoded.split('/').filter((segment) => segment.length > 0)
  if (segments.some((segment) => segment === '..' || segment === '.')) {
    return { ok: false, status: 403, error: 'path-traversal' }
  }
  const root = path.resolve(rootAbs)
  const abs = path.resolve(root, ...segments)
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    return { ok: false, status: 403, error: 'outside-root' }
  }
  const rel = segments.join('/')
  let stat: fs.Stats
  try {
    stat = fs.statSync(abs)
  } catch (_err) {
    // 根目录（smoke-out）还没建：首页按空目录呈现（项目还没跑过冒烟）
    if (rel === '') return { ok: true, abs, rel, isDir: true, stat: null }
    return { ok: false, status: 404, error: 'not-found' }
  }
  if (stat.isDirectory()) return { ok: true, abs, rel, isDir: true, stat }
  if (!stat.isFile()) return { ok: false, status: 404, error: 'not-found' }
  return { ok: true, abs, rel, isDir: false, stat }
}

type RangeResult = { start: number; end: number } | { invalid: true } | null

/** 单段 Range 头解析（bytes=a-b / bytes=a- / bytes=-n）；合法返回 {start,end}，否则 null 或 {invalid:true}。 */
function parseRange(header: unknown, size: number): RangeResult {
  if (typeof header !== 'string') return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match) return { invalid: true }
  if (match[1] === '' && match[2] === '') return { invalid: true }
  if (!Number.isInteger(size) || size <= 0) return { invalid: true }
  let start: number
  let end: number
  if (match[1] === '') {
    const suffix = Number(match[2])
    if (!Number.isFinite(suffix) || suffix <= 0) return { invalid: true }
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(match[1])
    end = match[2] === '' ? size - 1 : Number(match[2])
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || end < start) {
    return { invalid: true }
  }
  if (end >= size) end = size - 1
  return { start, end }
}

function escapeHtml(text: unknown): string {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** rel 路径（POSIX）→ 以 / 开头的编码 href。 */
function hrefFor(rel: unknown): string {
  const parts = String(rel).split('/').filter((part) => part.length > 0)
  return '/' + parts.map((part) => encodeURIComponent(part)).join('/')
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes)) return ''
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / 1024 / 1024).toFixed(1) + ' MB'
}

/** smoke-out 内相对路径 → URL 路径段编码（逐段，保留 /）。 */
function encodeRelPosix(rel: string): string {
  return rel.split('/').map((seg) => encodeURIComponent(seg)).join('/')
}

/**
 * 看板 entries（MCP 报告页首页 = 报告列表）：三分扫描——smoke-out 根目录散件（V0 平铺，存量只读）、
 * 一层 <flow>/ 子目录（V1 一页一夹，存量只读）与两层 <需求>/<flow>/ 子目录（V2 按需求分组）下的
 * smoke-report JSON；flow 名 V2 带组前缀 `<需求>/<flow>`；「报告↗」指向同文件夹 <base>.report.html。
 */
function collectDashboardEntries(rootAbs: string, projectName: string): any[] {
  const entries: any[] = []
  let names: string[] = []
  try { names = fs.readdirSync(rootAbs) } catch (_err) { return entries }
  // 功能归属（scripts/flows/ 根目录与需求子目录下的 *.feature.json）：列表按功能分组并链到功能级报告
  const projectRoot = path.dirname(rootAbs)
  const featureMap = featureMapForProject(projectRoot, {
    hrefFor: (feature, htmlFile) => {
      const abs = path.join(rootAbs, htmlFile.split('/').join(path.sep))
      return fs.existsSync(abs) ? encodeRelPosix(htmlFile) : null
    },
  })
  const addReport = (dirAbs: string, dirRel: string, name: string, flowName: string): void => {
    let stat: fs.Stats
    try { stat = fs.statSync(path.join(dirAbs, name)) } catch (_err) { return }
    if (!stat.isFile()) return
    let report: any
    try { report = JSON.parse(fs.readFileSync(path.join(dirAbs, name), 'utf8')) } catch (_err) { return }
    if (!report || report.kind !== 'smoke-report') return
    const base = name.slice(0, -'.json'.length)
    const reportFile = base + '.report.html'
    const reportRel = dirRel ? dirRel + '/' + reportFile : reportFile
    const reportHref = fs.existsSync(path.join(rootAbs, reportRel.split('/').join(path.sep)))
      ? encodeRelPosix(reportRel)
      : null
    const feature = featureMap.get(flowName) || null
    entries.push({ project: projectName, report, mtimeMs: stat.mtimeMs, flow: flowName, reportHref, ...(feature ? { feature } : {}) })
  }
  // V2 两层：<需求>/<flow>/<flow>.json；V1 一层：<flow>/<flow>.json；V0 根平铺
  for (const name of names.sort()) {
    const full = path.join(rootAbs, name)
    let stat: fs.Stats
    try { stat = fs.statSync(full) } catch (_err) { continue }
    if (stat.isDirectory()) {
      let inner: fs.Dirent[] = []
      try { inner = fs.readdirSync(full, { withFileTypes: true }) } catch (_err) { continue }
      for (const innerEntry of inner.sort((a, b) => a.name.localeCompare(b.name))) {
        if (innerEntry.isDirectory()) {
          // V2 需求目录：<组>/<flow>/<flow>.json
          let deepest: string[] = []
          try { deepest = fs.readdirSync(path.join(full, innerEntry.name)) } catch (_err) { continue }
          for (const f of deepest.sort()) {
            if (f.endsWith('.json')) addReport(path.join(full, innerEntry.name), name + '/' + innerEntry.name, f, name + '/' + innerEntry.name.replace(/\.json$/, ''))
          }
          continue
        }
        if (innerEntry.isFile() && innerEntry.name.endsWith('.json')) addReport(full, name, innerEntry.name, name) // V1 一页一夹
      }
      continue
    }
    if (name.endsWith('.json')) addReport(rootAbs, '', name, name.replace(/\.json$/, '')) // 存量旧平铺兼容
  }
  return entries
}

/** 功能级报告入口（<feature>/<feature>.feature.html；兼容旧根平铺 *.feature.html）→ extraHtml。 */
function buildFeatureSection(rootAbs: string): string {
  let names: string[] = []
  try { names = fs.readdirSync(rootAbs) } catch (_err) { return '' }
  const featureFiles: string[] = []
  for (const name of names.sort()) {
    const full = path.join(rootAbs, name)
    let stat: fs.Stats
    try { stat = fs.statSync(full) } catch (_err) { continue }
    if (stat.isDirectory()) {
      let inner: string[] = []
      try { inner = fs.readdirSync(full) } catch (_err) { continue }
      for (const f of inner) {
        if (f.endsWith('.feature.html')) featureFiles.push(name + '/' + f)
      }
    } else if (name.endsWith('.feature.html')) {
      featureFiles.push(name)
    }
  }
  if (!featureFiles.length) return ''
  const links = featureFiles
    .map((rel) => '<a href="/' + encodeRelPosix(rel) + '">' + escapeHtml(rel) + '</a>')
    .join(' · ')
  return '<section><h2>功能级报告 <span class="note">五板块功能报告</span></h2><p>' + links + '</p></section>'
}

/** MCP 报告页首页 HTML：看板版式（参考「冒烟报告看板与托管方案」P1 的 dashboardHtml），单项目。 */
function renderDashboardPage({ rootAbs, projectName }: { rootAbs: string; projectName: string }): string {
  const entries = collectDashboardEntries(rootAbs, projectName)
  const data = aggregateDashboardData(entries, { now: new Date().toISOString() })
  return renderDashboardHtml(data, {
    title: '冒烟数据看板 · ' + projectName,
    sub: '项目 ' + projectName + ' 的冒烟报告列表 · 来源 smoke-out/ · 本机只读（仅 127.0.0.1 可访问）· 点「报告↗」打开单场景报告',
    emptyHint: '暂无冒烟报告——用 smoke_run_flow({ flow, report: true }) 或 npm run smoke -- scripts/flows/<flow>.json --report 跑一条后刷新本页。',
    extraHtml: buildFeatureSection(rootAbs),
  })
}

interface DirectoryEntry {
  name: string
  relPath: string
  isDir: boolean
  size: number | null
  mtime: string
}

/** 目录索引页（纯函数）：entries [{ name, relPath, isDir, size, mtime }]（relPath 相对 smoke-out）。 */
function renderDirectoryIndex({ relDir, entries, projectName }: { relDir: string; entries: DirectoryEntry[]; projectName?: string }): string {
  const rows: string[] = []
  if (relDir) {
    const parent = relDir.split('/').slice(0, -1).join('/')
    const parentHref = parent ? hrefFor(parent) + '/' : '/'
    rows.push('<li class="dir"><a href="' + parentHref + '">../</a></li>')
  }
  const list: DirectoryEntry[] = Array.isArray(entries) ? entries : []
  for (const entry of list) {
    const name = entry.isDir ? entry.name + '/' : entry.name
    const href = hrefFor(entry.relPath) + (entry.isDir ? '/' : '')
    const meta = entry.isDir ? '目录' : formatSize(entry.size as number) + ' · ' + (entry.mtime || '')
    rows.push(
      '<li class="' + (entry.isDir ? 'dir' : 'file') + '">'
      + '<a href="' + escapeHtml(href) + '">' + escapeHtml(name) + '</a>'
      + '<span class="meta">' + escapeHtml(meta) + '</span></li>',
    )
  }
  if (!list.length) rows.push('<li><span class="meta">空目录</span></li>')
  const where = relDir ? DEFAULT_OUT_DIR + '/' + relDir + '/' : DEFAULT_OUT_DIR + '/'
  return '<!doctype html>\n<html lang="zh"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<title>fast-smoke 报告 · ' + escapeHtml(where) + '</title>'
    + '<style>body{font:14px/1.5 system-ui,sans-serif;margin:32px auto;max-width:920px;padding:0 16px;color:#1f2328;background:#fff}'
    + 'h1{font-size:18px;margin:0 0 4px}p.sub{color:#57606a;margin:0 0 20px}'
    + 'ul{list-style:none;padding:0;margin:0}li{display:flex;justify-content:space-between;gap:16px;padding:8px 10px;border-bottom:1px solid #eaeef2}'
    + 'li.dir a{font-weight:600}li a{color:#0969da;text-decoration:none}li a:hover{text-decoration:underline}'
    + '.meta{color:#57606a;font-size:12px;white-space:nowrap}@media(prefers-color-scheme:dark){body{background:#0d1117;color:#e6edf3}'
    + 'li{border-color:#21262d}a{color:#4493f8}.meta,p.sub{color:#8b949e}}</style></head><body>'
    + '<h1>fast-smoke 报告' + (projectName ? ' · ' + escapeHtml(projectName) : '') + '</h1>'
    + '<p class="sub">' + escapeHtml(where) + '（本机只读挂载，仅 127.0.0.1 可访问）</p>'
    + '<ul>' + rows.join('') + '</ul>'
    + '</body></html>\n'
}

function buildDirectoryEntries(rootAbs: string, dirAbs: string, relDir: string): DirectoryEntry[] {
  let dirents: fs.Dirent[] = []
  try {
    dirents = fs.readdirSync(dirAbs, { withFileTypes: true })
  } catch (_err) {
    return []
  }
  const entries: DirectoryEntry[] = []
  for (const dirent of dirents) {
    const abs = path.join(dirAbs, dirent.name)
    let stat: fs.Stats
    try { stat = fs.statSync(abs) } catch (_err) { continue }
    const isDir = stat.isDirectory()
    entries.push({
      name: dirent.name,
      relPath: relDir ? relDir + '/' + dirent.name : dirent.name,
      isDir,
      size: isDir ? null : stat.size,
      mtime: stat.mtime.toISOString().slice(0, 19).replace('T', ' '),
    })
  }
  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
    return a.name.localeCompare(b.name)
  })
  return entries
}

function createRequestHandler({ rootAbs, projectName }: { rootAbs: string; projectName: string }): (req: http.IncomingMessage, res: http.ServerResponse) => void {
  return (req: http.IncomingMessage, res: http.ServerResponse) => {
    try {
      const method = req.method || 'GET'
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', 'Allow': 'GET, HEAD' })
        res.end('Method Not Allowed\n')
        return
      }
      if (!isAllowedHost(req.headers.host)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end('Forbidden\n')
        return
      }
      // 原始 pathname（不用 new URL —— 它会把 `/../x` 归一化掉，穿越就探测不到了）
      const rawUrl = req.url || '/'
      const queryIdx = rawUrl.indexOf('?')
      const pathname = queryIdx >= 0 ? rawUrl.slice(0, queryIdx) : rawUrl
      const resolved = resolveStaticPath(rootAbs, pathname)
      if (!resolved.ok) {
        const status = resolved.status
        const message = status === 404 ? 'Not Found' : (status === 403 ? 'Forbidden' : 'Bad Request')
        res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end(message + '\n')
        return
      }
      const baseHeaders: Record<string, string> = { 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' }
      if (resolved.isDir) {
        // 根目录 = 报告列表（看板版式，先加载列表，点「报告↗」进单场景报告）；子目录保留目录索引（截图/视频等产物）
        let html: string | null = null
        if (resolved.rel === '') {
          try {
            html = renderDashboardPage({ rootAbs, projectName })
          } catch (_err) {
            html = null // 渲染异常兜底回普通目录列表
          }
        }
        if (html === null) {
          const entries = buildDirectoryEntries(rootAbs, resolved.abs, resolved.rel)
          html = renderDirectoryIndex({ relDir: resolved.rel, entries, projectName })
        }
        res.writeHead(200, { ...baseHeaders, 'Content-Type': 'text/html; charset=utf-8' })
        if (method === 'HEAD') res.end()
        else res.end(html)
        return
      }
      const stat = resolved.stat as fs.Stats
      const headers: Record<string, string> = {
        ...baseHeaders,
        'Content-Type': contentTypeFor(resolved.abs),
        'Accept-Ranges': 'bytes',
        'Content-Length': String(stat.size),
      }
      let status = 200
      let start = 0
      let end = stat.size - 1
      if (req.headers.range !== undefined && stat.size > 0) {
        const range = parseRange(req.headers.range, stat.size)
        if (!range || 'invalid' in range) {
          res.writeHead(416, { ...baseHeaders, 'Content-Range': 'bytes */' + stat.size })
          res.end()
          return
        }
        start = range.start
        end = range.end
        status = 206
        headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + stat.size
        headers['Content-Length'] = String(end - start + 1)
      }
      res.writeHead(status, headers)
      if (method === 'HEAD' || stat.size === 0) {
        res.end()
        return
      }
      const stream = fs.createReadStream(resolved.abs, { start, end })
      stream.on('error', () => { try { res.destroy() } catch (_err) { /* ignore */ } })
      stream.pipe(res)
    } catch (_err) {
      try {
        if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Internal Error\n')
      } catch (_err2) { /* ignore */ }
    }
  }
}

interface StartReportServerOptions {
  cwd?: string
  outDirRel?: string
  port?: number
  host?: string
}

/** 启动只绑回环的报告静态服务（port 0 = 随机空闲端口）。返回 { host, port, baseUrl, root, close() }。 */
function startReportServer({ cwd, outDirRel = DEFAULT_OUT_DIR, port = 0, host = REPORT_HOST }: StartReportServerOptions = {}): Promise<any> {
  const cwdAbs = path.resolve(cwd as string)
  const rootAbs = path.resolve(cwdAbs, outDirRel)
  const projectName = path.basename(cwdAbs)
  const handler = createRequestHandler({ rootAbs, projectName })
  const server = http.createServer(handler)
  return new Promise((resolve, reject) => {
    server.once('error', (err) => reject(err))
    server.listen(port, host, () => {
      server.removeAllListeners('error')
      const address = server.address()
      const actualPort = address && typeof address === 'object' ? address.port : port
      resolve({
        host,
        port: actualPort,
        baseUrl: 'http://' + host + ':' + actualPort + '/',
        root: rootAbs,
        close: () => new Promise<void>((done) => {
          try {
            if (typeof (server as any).closeAllConnections === 'function') (server as any).closeAllConnections()
          } catch (_err) { /* ignore */ }
          server.close(() => done())
        }),
      })
    })
  })
}

interface ReportStateOptions {
  cwd?: string
  outDirRel?: string
  port?: number
}

/**
 * MCP 工具层持有的报告服务状态（每个 server 实例一份）：
 * - ensure(): 首次调用时懒启动（幂等，并发安全）；失败缓存为 null（不阻断工具返回 fileUrl）；
 * - baseUrl(): 已启动返回 `http://127.0.0.1:<port>/`，否则 null；
 * - urlFor(rel): smoke-out 内相对 POSIX 路径 → 编码后的 http 地址（未启动为 null）；
 * - close(): 关停（server.shutdown 钩子调用）。
 */
function createReportState({ cwd, outDirRel = DEFAULT_OUT_DIR, port = 0 }: ReportStateOptions = {}): any {
  const rootAbs = path.resolve(path.resolve(cwd as string), outDirRel)
  let info: any = null
  let starting: Promise<any> | null = null
  let failed = false

  async function ensure(): Promise<{ baseUrl: string; port: number } | null> {
    if (info) return { baseUrl: info.baseUrl, port: info.port }
    if (failed) return null
    if (!starting) {
      starting = startReportServer({ cwd, outDirRel, port })
        .then((started: any) => {
          info = started
          return started
        })
        .catch(() => {
          failed = true
          return null
        })
    }
    const started = await starting
    return started ? { baseUrl: started.baseUrl, port: started.port } : null
  }

  function baseUrl(): string | null {
    return info ? info.baseUrl : null
  }

  function urlFor(relPath: unknown): string | null {
    if (!info) return null
    const parts = String(relPath).split('/').filter((part) => part.length > 0 && part !== '.')
    return info.baseUrl + parts.map((part) => encodeURIComponent(part)).join('/')
  }

  async function close(): Promise<void> {
    if (starting) {
      try { await starting } catch (_err) { /* ignore */ }
    }
    if (info) {
      try { await info.close() } catch (_err) { /* ignore */ }
    }
    info = null
    starting = null
  }

  return { ensure, baseUrl, urlFor, close, rootAbs, outDirRel }
}

export {
  REPORT_HOST,
  DEFAULT_OUT_DIR,
  MIME_TYPES,
  contentTypeFor,
  isAllowedHost,
  resolveStaticPath,
  parseRange,
  renderDirectoryIndex,
  startReportServer,
  createReportState,
}
export type { StaticPathResult, RangeResult, DirectoryEntry, StartReportServerOptions, ReportStateOptions }
