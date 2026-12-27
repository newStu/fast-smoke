/** Transactional hand-off publishing. Never delete an unknown or locally edited output. */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createZip, type ZipEntry } from './zip.cjs'

const SECRET_FILE_NAMES = new Set(['.env', '.env.local', 'smoke-env.local.json'])
const CONTENT_TOKEN_RE = /Bearer [A-Za-z0-9._-]{20,}/i
const CONTENT_SCAN_LIMIT = 2 * 1024 * 1024
const safeValue = (value: string): boolean => /^(?:(?:Bearer|Basic)\s+)?(?:env:[A-Za-z_][A-Za-z0-9_]*|\$\{[A-Za-z_][A-Za-z0-9_]*\})$/i.test(value)
const sensitiveField = /^(?:password|passwd|pwd|username|userName|account|phone|email|secret|client[_-]?secret|token|access[_-]?token|refresh[_-]?token|api[_-]?key|authorization|proxy-authorization|cookie|set-cookie|storageState)$/i
type JsonMap = Record<string, unknown>

function object(value: unknown): value is JsonMap {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function structuredHits(value: unknown, location: string, hits: string[]): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => structuredHits(item, location + '[' + index + ']', hits))
    return
  }
  if (!object(value)) return
  const target = typeof value.target === 'string' ? value.target : ''
  if ((value.op === 'input' || value.op === 'type') && /pass|pwd|token|secret|user(?:name)?|account|email|phone/i.test(target)
      && typeof value.value === 'string' && value.value !== '' && !safeValue(value.value)) {
    hits.push(location + '（敏感输入含固定值，请改用节点参数）')
  }
  for (const [key, item] of Object.entries(value)) {
    if (sensitiveField.test(key) && typeof item === 'string' && item !== '' && !safeValue(item)) {
      hits.push(location + '（敏感字段 ' + key + ' 含固定值）')
    }
    if (typeof item === 'string' && /^(?:https?):\/\//i.test(item)) {
      try {
        const url = new URL(item)
        if (url.username || url.password || Array.from(url.searchParams.keys()).some((name) => sensitiveField.test(name))) {
          hits.push(location + '（URL 含账号或敏感查询参数）')
        }
      } catch { /* URL patterns are not necessarily literal URLs. */ }
    }
    if (typeof item === 'object' && item !== null) structuredHits(item, location + '.' + key, hits)
  }
}

function walkEntries(dir: string, prefix = '', allowed?: Set<string>): ZipEntry[] {
  const result: ZipEntry[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    const rel = prefix + entry.name
    if (entry.isDirectory()) {
      const children = walkEntries(full, rel + '/', allowed)
      if (allowed && !children.length) throw new Error('存在额外目录，请换 --name 或 --out')
      result.push(...children)
    }
    else if (entry.isFile() && !entry.isSymbolicLink()) {
      if (allowed && !allowed.has(rel)) throw new Error('存在额外本地文件，请换 --name 或 --out')
      const stat = fs.lstatSync(full)
      if (!stat.isFile() || stat.size > CONTENT_SCAN_LIMIT) throw new Error('无法完整扫描文件: ' + rel)
      result.push({ name: rel, data: fs.readFileSync(full) })
    } else throw new Error('不允许链接或非普通文件: ' + rel)
  }
  return result.sort((a, b) => a.name.localeCompare(b.name))
}

/** Scan only staged files; never access envFiles or storageState source paths. */
function securityScan(dir: string): string[] {
  const hits: string[] = []
  let entries: ZipEntry[]
  try { entries = walkEntries(dir) } catch { return ['待打包文件无法完整读取或超出扫描上限（拒绝导出）'] }
  for (const { name, data } of entries) {
    const base = path.basename(name).toLowerCase()
    if (SECRET_FILE_NAMES.has(base)) hits.push(name + '（真实凭据文件名）')
    else if (base !== '.env.example' && base.startsWith('.env')) hits.push(name + '（.env 变体，仅 .env.example 允许）')
    else if (base.includes('storagestate')) hits.push(name + '（登录态 storageState 文件）')
    else if (base.includes('secret')) hits.push(name + '（secret 命名文件）')
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(data)
      if (CONTENT_TOKEN_RE.test(text)) hits.push(name + '（疑似明文 Bearer token）')
      if (base.endsWith('.json') && base !== 'manifest.json') structuredHits(JSON.parse(text), name, hits)
    } catch {
      hits.push(name + '（文件不是有效的可扫描文本/JSON）')
    }
  }
  return hits
}

function fingerprint(entries: ZipEntry[]): Record<string, string> {
  return Object.fromEntries(entries.filter((entry) => entry.name !== 'manifest.json')
    .map(({ name, data }) => [name, createHash('sha256').update(data).digest('hex')]))
}
function exists(p: string): boolean {
  try { fs.lstatSync(p); return true } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw err
  }
}

/** Legacy kits have no fingerprints: do not assume they can be replaced safely. */
function assertOwned(dir: string, zip: string, name: string): void {
  if (!exists(dir)) {
    if (exists(zip)) throw new Error('同名 ZIP 未找到可验证的交接包目录，请换 --name 或 --out')
    return
  }
  if (!fs.lstatSync(dir).isDirectory()) throw new Error('同名输出不是普通目录，请换 --name 或 --out')
  const manifestPath = path.join(dir, 'manifest.json')
  if (!exists(manifestPath)) throw new Error('同名目录未生成交接包，请换 --name 或 --out')
  const stat = fs.lstatSync(manifestPath)
  if (!stat.isFile() || stat.size > CONTENT_SCAN_LIMIT) throw new Error('交接包标记文件异常，请换 --name 或 --out')
  const manifest: unknown = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  if (!object(manifest) || manifest.kind !== 'smoke-kit' || manifest.generator !== 'smoke-kit'
      || manifest.name !== name || !object(manifest.fileHashes)) {
    throw new Error('同名目录无法确认属本工具（可能是旧版包），请换 --name 或 --out')
  }
  // Never read unlisted local files such as the recipient's private .env.
  const entries = walkEntries(dir, '', new Set([...Object.keys(manifest.fileHashes), 'manifest.json']))
  const files = fingerprint(entries)
  if (Object.keys(files).length !== Object.keys(manifest.fileHashes).length
      || Object.entries(files).some(([file, sha]) => (manifest.fileHashes as JsonMap)[file] !== sha)) {
    throw new Error('同名目录不是可确认未修改的交接包（可能有手改或本地账号），请换 --name 或 --out')
  }
  if (exists(zip)) {
    const expected = createZip(entries)
    const zipStat = fs.lstatSync(zip)
    if (!zipStat.isFile() || zipStat.size !== expected.length || !fs.readFileSync(zip).equals(expected)) {
      throw new Error('同名 ZIP 与已验证目录不匹配，请换 --name 或 --out')
    }
  }
}

/** Stage/validate first; preserve the last good pair if any rename fails.
 * Each rename is atomic on the same volume; the two outputs are not a single filesystem transaction. */
function publishKit(outRoot: string, name: string, stage: string, noZip: boolean): string | undefined {
  const dir = path.join(outRoot, name)
  const zip = path.join(outRoot, name + '.zip')
  const lock = path.join(outRoot, '.' + name + '.lock')
  fs.mkdirSync(lock) // same-name concurrent exporters fail rather than overwrite
  const backupDir = path.join(lock, 'previous')
  const backupZip = path.join(lock, 'previous.zip')
  const nextZip = path.join(lock, 'next.zip')
  let movedDir = false, movedZip = false, installedDir = false, installedZip = false
  let retainBackup = false
  try {
    assertOwned(dir, zip, name)
    if (!noZip) fs.writeFileSync(nextZip, createZip(walkEntries(stage)), { flag: 'wx' })
    if (exists(dir)) { fs.renameSync(dir, backupDir); movedDir = true }
    if (exists(zip)) { fs.renameSync(zip, backupZip); movedZip = true }
    fs.renameSync(stage, dir)
    installedDir = true
    if (!noZip) { fs.renameSync(nextZip, zip); installedZip = true }
    return noZip ? undefined : zip
  } catch (err) {
    try {
      if (installedZip) fs.renameSync(zip, nextZip)
      if (installedDir) fs.renameSync(dir, stage)
      if (movedZip) fs.renameSync(backupZip, zip)
      if (movedDir) fs.renameSync(backupDir, dir)
    } catch {
      retainBackup = true
      throw new Error('交接包替换失败，恢复文件保留在 ' + lock)
    }
    throw err
  } finally {
    if (!retainBackup) fs.rmSync(lock, { recursive: true, force: true })
  }
}

export { securityScan, walkEntries, fingerprint, publishKit }
