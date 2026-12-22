/**
 * MCP 工具层路径安全纯函数（cwd 白名单）。2026-12-21 BC9 迁 TS（行为零变化）。
 * - server 起在项目根 cwd，每项目一实例：flow 只认 <cwd>/scripts/flows/ 白名单清单；
 * - 所有路径参数解析后必须落在 cwd 内（拒绝 ../ 与绝对路径穿越）；
 * - 纯函数、零 I/O，node --test 直测。
 */

import path from 'node:path'
import { SAFE_FILE_NAME_RE } from '../lib/patterns.cjs'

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

/** flow 名 → <cwd>/scripts/flows/<name>.json（白名单目录内，名字过安全文件名规则）。 */
function resolveFlowFile(cwd: string, name: unknown): ResolvedPath {
  if (!isSafeFlowName(name)) {
    return { ok: false, error: 'flow 名只允许 [A-Za-z0-9._-] 且不以 . 开头: ' + String(name) }
  }
  return resolveWithinCwd(cwd, FLOWS_DIR + '/' + name + '.json')
}

/** flow 名 → smoke-out 产物路径（kind: '.json' 报告 / '.live.jsonl' 事件流）。 */
function flowOutFile(cwd: string, name: unknown, suffix: string): ResolvedPath {
  if (!isSafeFlowName(name)) {
    return { ok: false, error: 'flow 名只允许 [A-Za-z0-9._-] 且不以 . 开头: ' + String(name) }
  }
  return resolveWithinCwd(cwd, OUT_DIR + '/' + name + suffix)
}

export {
  FLOWS_DIR,
  OUT_DIR,
  FLOW_NAME_RE,
  toPosix,
  isSafeFlowName,
  resolveWithinCwd,
  resolveFlowFile,
  flowOutFile,
}
