/**
 * MCP 工具层路径安全纯函数（cwd 白名单）。2026-12-21 BC9 迁 TS（行为零变化）。
 * - server 起在项目根 cwd，每项目一实例：flow 只认 <cwd>/scripts/flows/ 白名单清单；
 * - V2 需求分组：flow 名支持 <name>（flows 根目录 = 临时，产物落 smoke-out/tmp/<name>/）
 *   与 <组名>/<name> 两段式（产物落 smoke-out/<组名>/<name>/）；组名规则同 flow 名；
 * - 所有路径参数解析后必须落在 cwd 内（拒绝 ../ 与绝对路径穿越）；
 * - 纯函数、零 I/O，node --test 直测。组推导规则单源在 lib/flowGroup.cjs。
 */

import path from 'node:path'
import { SAFE_FILE_NAME_RE } from '../lib/patterns.cjs'
import { TMP_GROUP, groupOfFlowPath } from '../lib/flowGroup.cjs'

const FLOWS_DIR = 'scripts/flows'
const OUT_DIR = 'smoke-out'
/** flow / feature 清单文件名（与 flowSchema「安全文件名」同规则：首字符字母数字） */
const FLOW_NAME_RE = SAFE_FILE_NAME_RE

function toPosix(p: string): string {
  return p.split(path.sep).join('/')
}

/** flow / feature 清单名（不带扩展名）是否安全：文件名级白名单，天然杜绝分隔符与穿越。 */
function isSafeFlowName(name: unknown): boolean {
  return typeof name === 'string' && FLOW_NAME_RE.test(name)
}

export type ResolvedPath = { ok: true; abs: string; rel: string } | { ok: false; error: string }

/**
 * 解析 cwd 内相对路径。拒绝：非字符串 / 空、绝对路径、任何 .. 段；
 * 双保险：resolve 结果必须仍落在 cwd 内（symlink 等意外形态兜底）。
 * 返回 { ok:true, abs, rel }（rel 为 POSIX 相对路径）或 { ok:false, error }。
 */
function resolveWithinCwd(cwd: string, relPath: unknown): ResolvedPath {
  if (typeof relPath !== 'string' || !relPath.trim()) {
    return { ok: false, error: '路径参数必须是 cwd 内的相对路径' }
  }
  if (path.isAbsolute(relPath)) {
    return { ok: false, error: '拒绝绝对路径: ' + relPath }
  }
  if (relPath.split(/[\\/]/).includes('..')) {
    return { ok: false, error: '拒绝路径穿越（..）: ' + relPath }
  }
  const cwdAbs = path.resolve(cwd)
  const abs = path.resolve(cwdAbs, relPath)
  if (abs !== cwdAbs && !abs.startsWith(cwdAbs + path.sep)) {
    return { ok: false, error: '路径越出 cwd: ' + relPath }
  }
  return { ok: true, abs, rel: toPosix(path.relative(cwdAbs, abs)) }
}

export type ParsedFlowName =
  | { ok: true; group: string; name: string } // group = 需求 slug 或 tmp（单段名 = 临时）
  | { ok: false; error: string }

/**
 * MCP flow 名解析（V2 两段式）：<name>（单段 = flows 根目录临时 flow，组 tmp）或
 * <组名>/<name>（组名不能叫 tmp——保留名）。返回段级结论，路径解析与产物定位共用。
 */
function parseFlowName(name: unknown): ParsedFlowName {
  if (typeof name !== 'string' || !name.trim()) {
    return { ok: false, error: 'flow 名只允许 <name> 或 <组名>/<name>: ' + String(name) }
  }
  const segments = name.split('/')
  if (segments.length === 1) {
    if (!isSafeFlowName(name)) {
      return { ok: false, error: 'flow 名只允许 [A-Za-z0-9._-] 且不以 . 开头: ' + name }
    }
    return { ok: true, group: TMP_GROUP, name }
  }
  if (segments.length === 2) {
    const [group, flow] = segments
    if (group === TMP_GROUP) {
      return { ok: false, error: '组名不能叫 ' + TMP_GROUP + '（临时产物保留名；flows 根目录的单段名 flow 自动归入 tmp）: ' + name }
    }
    if (!isSafeFlowName(group) || !isSafeFlowName(flow)) {
      return { ok: false, error: '两段式 flow 名的每段都只允许 [A-Za-z0-9._-] 且不以 . 开头: ' + name }
    }
    return { ok: true, group, name: flow }
  }
  return { ok: false, error: 'flow 名只支持 <name>（临时）或 <组名>/<name> 两段式: ' + name }
}

/** flow 名 → <cwd>/scripts/flows/[<g>/]<name>.json（白名单目录内，段名过安全文件名规则）。 */
function resolveFlowFile(cwd: string, name: unknown): ResolvedPath {
  const parsed = parseFlowName(name)
  if (!parsed.ok) return parsed
  const rel = parsed.group === TMP_GROUP
    ? FLOWS_DIR + '/' + parsed.name + '.json'
    : FLOWS_DIR + '/' + parsed.group + '/' + parsed.name + '.json'
  return resolveWithinCwd(cwd, rel)
}

/**
 * flow 名 → smoke-out 产物路径（V2 按需求分文件夹）：
 * <outDir>/<组名|tmp>/<flow>/<base><suffix>。旧布局产物由调用方按 legacy 链回查（V1 / V0 只读）。
 */
function flowOutFile(cwd: string, name: unknown, suffix: string): ResolvedPath {
  const parsed = parseFlowName(name)
  if (!parsed.ok) return parsed
  return resolveWithinCwd(cwd, OUT_DIR + '/' + parsed.group + '/' + parsed.name + '/' + parsed.name + suffix)
}

/** flow 文件夹内产物路径（reportName 改基名）：<outDir>/<组名|tmp>/<flow>/<base><suffix>。 */
function flowArtifactFile(cwd: string, flow: unknown, base: unknown, suffix: string): ResolvedPath {
  const parsed = parseFlowName(flow)
  if (!parsed.ok) return parsed
  if (!isSafeFlowName(base)) {
    return { ok: false, error: '报告基名只允许 [A-Za-z0-9._-] 且不以 . 开头: ' + String(base) }
  }
  return resolveWithinCwd(cwd, OUT_DIR + '/' + parsed.group + '/' + parsed.name + '/' + base + suffix)
}

/** flow 名的规范形态：带组名时 `<组名>/<flow名>`，临时 flow 为单段名（tracked run 注册表键 / 展示名）。 */
function canonicalFlowName(name: unknown): string | null {
  const parsed = parseFlowName(name)
  return parsed.ok ? (parsed.group === TMP_GROUP ? parsed.name : parsed.group + '/' + parsed.name) : null
}

/**
 * flow 源文件 cwd 相对路径 → 规范 flow 名（CLI / MCP 从 flow.rel 反推归属）：
 * scripts/flows/<g>/<n>.json → `<g>/<n>`；scripts/flows/<n>.json → `<n>`；flows 之外 → `<n>`（V1 布局）。
 */
function canonicalFlowNameFromRel(relPosix: string): string {
  const base = path.basename(relPosix).replace(/\.json$/, '')
  const grouped = groupOfFlowPath(relPosix)
  return grouped.ok && grouped.group && grouped.group !== TMP_GROUP ? grouped.group + '/' + base : base
}

export {
  FLOWS_DIR,
  OUT_DIR,
  FLOW_NAME_RE,
  TMP_GROUP,
  toPosix,
  isSafeFlowName,
  resolveWithinCwd,
  parseFlowName,
  resolveFlowFile,
  flowOutFile,
  flowArtifactFile,
  canonicalFlowName,
  canonicalFlowNameFromRel,
}
