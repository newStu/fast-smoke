/**
 * 需求分组推导（产物按需求分文件夹方案 V2）：flow 源码位置 = 归属声明。
 * - scripts/flows/<需求slug>/<flow>.json → 归组 <slug>，产物落 smoke-out/<slug>/<flow>/；
 * - scripts/flows/<flow>.json（根目录）= 临时冒烟 → 归组 tmp，产物落 smoke-out/tmp/<flow>/；
 * - 其它位置（testbed / 库调用）→ 无组（null），产物维持 V1 布局 smoke-out/<flow>/。
 * 纯函数、零 I/O，node --test 直测；引擎（options.group）与 MCP（paths.cts 两段式名）共用本模块做推导，
 * 两入口结论必须一致——改规则只改这里。
 */

import { SAFE_FILE_NAME_RE } from './patterns.cjs'

/** 临时产物保留组名：flows 根目录的 flow（无归属）产物统一收这里 */
const TMP_GROUP = 'tmp'
/** 组名规则与 flow 名一致（安全文件名）；数组版供两段式名逐段校验 */
const GROUP_NAME_RE = SAFE_FILE_NAME_RE
/** flows 白名单目录（cwd 相对；与 MCP paths.cjs 的 FLOWS_DIR 同口径） */
const FLOWS_DIR_SEGMENTS = 'scripts/flows'

export type GroupOfFlowPath =
  | { ok: true; group: string | null } // group = slug | 'tmp'（flows 根目录） | null（flows 之外，不分组）
  | { ok: false; error: string }

/**
 * flow 源路径（cwd 相对，POSIX 或平台分隔符均可）→ 归组。
 * - `scripts/flows/<name>.json` → { group: 'tmp' }
 * - `scripts/flows/<g>/<name>.json` → { group: '<g>' }（g 不能叫 tmp——保留名，避免与临时产物混夹）
 * - 只支持一层需求子目录（更深嵌套报错）；flows 之外的路径 → { group: null }（引擎维持 V1 布局）
 */
function groupOfFlowPath(relPath: unknown): GroupOfFlowPath {
  if (typeof relPath !== 'string' || !relPath.trim()) return { ok: false, error: 'flow 路径必须是非空字符串' }
  const posix = relPath.split('\\').join('/')
  const prefix = FLOWS_DIR_SEGMENTS + '/'
  // 只认 cwd 相对路径开头（CLI / MCP 传入前都先 relative 到 cwd）；flows 之外的位置不分组
  if (!posix.startsWith(prefix)) return { ok: true, group: null }
  const rest = posix.slice(prefix.length)
  const segments = rest.split('/').filter((segment) => segment.length > 0)
  if (segments.length === 1) return { ok: true, group: TMP_GROUP }
  if (segments.length === 2) {
    const group = segments[0]
    if (group === TMP_GROUP) {
      return { ok: false, error: '需求目录不能叫 ' + TMP_GROUP + '（临时产物保留名，根目录 flow 自动归入）: ' + relPath }
    }
    if (!GROUP_NAME_RE.test(group)) {
      return { ok: false, error: '需求目录名只允许 [A-Za-z0-9._-] 且不以 . 开头: ' + group + '（' + relPath + '）' }
    }
    return { ok: true, group }
  }
  return { ok: false, error: 'flow 只支持一层需求子目录（scripts/flows/<需求>/<flow>.json）: ' + relPath }
}

/** 组名（引擎 options.group / 两段式名的组段）是否合法：安全文件名规则；tmp 是合法引擎值（CLI 推导临时组用）。 */
function isValidGroupName(group: unknown): group is string {
  return typeof group === 'string' && GROUP_NAME_RE.test(group)
}

export { TMP_GROUP, GROUP_NAME_RE, groupOfFlowPath, isValidGroupName }
