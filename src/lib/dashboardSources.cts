/**
 * 看板源文件路径与身份：CLI 聚合 / MCP 本地页共用，路径始终从实体文件得来。
 * V0 平铺、V1 一层、V2 group/flow 两层；报告名覆盖不改变场景身份。
 */
import fs from 'node:fs'
import path from 'node:path'
import { SAFE_FILE_NAME_RE } from './patterns.cjs'
import type { FeatureInfo } from './featureMeta.cjs'
import type { ReportLike } from './reportHtml.cjs'

export interface DashboardSource {
  flow: string
  rel: string
  reportRel: string | null
  report: ReportLike
  mtimeMs: number
  layout: 'flat' | 'nested'
}

/** 只处理真实的相对路径；URL 的每段恰好编码一次，保留目录分隔符。 */
export function encodeReportRel(rel: string): string {
  return rel.split('/').map(part => encodeURIComponent(part)).join('/')
}

/** 与 Agent Service 的删除 ID 契约一致。非安全历史路径仍可读，但不提供删除入口。 */
export function isManageableFlowId(id: string): boolean {
  const parts = id.split('/')
  return id.length <= 200 && parts.length <= 2 && parts.every(part =>
    SAFE_FILE_NAME_RE.test(part) && !part.endsWith('.') && !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(part.split('.')[0]))
}

/** 不遍历链接（包括 Windows junction）；实体目标应在真实报告根的对应相对路径下。 */
export function safeReportFile(root: string, rel: string): fs.Stats | null {
  const parts = rel.split('/')
  if (parts.some(part => !part || part === '.' || part === '..' || /[\\\0]/.test(part))) return null
  try {
    const physicalRoot = fs.realpathSync(root)
    const abs = path.resolve(physicalRoot, ...parts)
    const within = path.relative(physicalRoot, abs)
    if (within !== parts.join(path.sep)) return null
    if (fs.realpathSync(abs) !== abs) return null
    const st = fs.lstatSync(abs)
    return st.isFile() ? st : null
  } catch (_err) { return null }
}

function list(dir: string): fs.Dirent[] {
  try { return fs.readdirSync(dir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name)) } catch (_err) { return [] }
}

export function collectDashboardSources(root: string): DashboardSource[] {
  const sources: DashboardSource[] = []
  function add(dir: string, file: string, flow: string): void {
    const rel = dir ? dir + '/' + file : file
    const stat = safeReportFile(root, rel)
    if (!stat) return
    let raw: unknown
    try { raw = JSON.parse(fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8')) } catch (_err) { return }
    if (!raw || typeof raw !== 'object' || (raw as ReportLike).kind !== 'smoke-report') return
    const htmlRel = rel.slice(0, -'.json'.length) + '.report.html'
    sources.push({
      flow, rel, report: raw as ReportLike, mtimeMs: stat.mtimeMs,
      reportRel: safeReportFile(root, htmlRel) ? htmlRel : null,
      layout: dir ? 'nested' : 'flat',
    })
  }
  for (const top of list(root)) {
    if (top.isFile() && top.name.endsWith('.json')) {
      add('', top.name, top.name.slice(0, -'.json'.length))
    } else if (top.isDirectory()) {
      for (const child of list(path.join(root, top.name))) {
        if (child.isFile() && child.name.endsWith('.json')) add(top.name, child.name, top.name)
        else if (child.isDirectory()) {
          const dir = top.name + '/' + child.name
          for (const file of list(path.join(root, top.name, child.name))) {
            if (file.isFile() && file.name.endsWith('.json')) add(dir, file.name, dir)
          }
        }
      }
    }
  }
  return sources
}

/** V2 功能报告只接受该功能组的实体路径，V1 优先现行单层，再回落历史根平铺。 */
export function findFeatureReportRel(root: string, feature: FeatureInfo, htmlFile: string): string | null {
  const candidates = feature.group ? [htmlFile] : [feature.name + '/' + htmlFile, htmlFile]
  return candidates.find(rel => !!safeReportFile(root, rel)) ?? null
}

/**
 * V0 原来汇聚进 <base>/；与同名 V1/新布局实体冲突时保留平铺位置。
 * 拷贝与生成 href 必须使用同一规则，不能覆盖同名历史报告。
 */
export function convergedReportRel(root: string, rel: string): string {
  if (rel.includes('/')) return rel
  const match = /^(.+?)\.(json|report\.html|feature\.html)$/.exec(rel)
  if (!match) return rel
  const base = match[1]
  const nested = base + '/' + rel
  if (safeReportFile(root, nested) || safeReportFile(root, base + '/' + base + '.json')) return rel
  return nested
}
