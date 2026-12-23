/**
 * skill:sync 纯函数层（node --test 直测）。CLI 薄壳在 bin/skill-sync.cjs，本文件零副作用、零子进程。
 * 项目根发现口径：fast-smoke 仓库所在 workspace 根（<workspace>/.claude 副本）+ 兄弟项目
 * （<workspace>/tools/<名> 下已装 smoke-flow skill 副本的目录，按目录名排序）；
 * 钉子解析只读项目 package.json 文本，不写回——改钉子是项目自己的提交。
 */

import fs from 'node:fs'
import path from 'node:path'

/** 递归判断目录下是否已有已安装的 smoke-flow skill 副本。 */
function hasSkillCopy(dir: string): boolean {
  return fs.existsSync(path.join(dir, '.claude', 'skills', 'smoke-flow', 'SKILL.md'))
}

/** 缺省同步的兄弟项目：<workspace>/tools 下已装 smoke-flow 副本的目录（排序稳定；目录不存在时为空）。 */
function discoverSiblingProjects(workspaceRoot: string): string[] {
  const toolsDir = path.join(workspaceRoot, 'tools')
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(toolsDir, { withFileTypes: true })
  } catch (_err) {
    return []
  }
  return entries
    .filter((d) => d.isDirectory() && d.name !== 'fast-smoke')
    .map((d) => path.join(toolsDir, d.name))
    .filter((dir) => hasSkillCopy(dir))
    .sort((a, b) => a.localeCompare(b))
}

interface SyncRoots {
  workspaceRoot: string
  roots: string[]
}

function defaultSyncRoots(repoRoot: string): SyncRoots {
  // 本仓库落在 <workspace>/tools/fast-smoke，workspace 根要上跳两层
  const workspaceRoot = path.resolve(repoRoot, '..', '..')
  return {
    workspaceRoot,
    roots: [workspaceRoot, ...discoverSiblingProjects(workspaceRoot)],
  }
}

/** --roots 解析：可多次给出、每值可逗号分隔，相对路径按 cwd 解析；全空回退缺省兄弟项目。 */
function resolveSyncRoots(repoRoot: string, raw: string[] = [], cwd: string = process.cwd()): string[] {
  const parts: string[] = []
  for (const item of raw) {
    for (const piece of String(item || '').split(',')) {
      const value = piece.trim()
      if (value) parts.push(value)
    }
  }
  if (!parts.length) return defaultSyncRoots(repoRoot).roots
  return parts.map((p) => path.resolve(cwd, p))
}

/** 项目 package.json 里 fast-smoke 的依赖钉子；absent = 没声明（如纯 workspace 根）。 */
interface FastSmokePin {
  state: 'absent' | 'file-tgz' | 'spec'
  raw: string | null
  /** file: tgz 钉子解析出的版本号；spec / absent 为 null */
  version: string | null
}

function fastSmokePin(pkgJson: any): FastSmokePin {
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const value = pkgJson && pkgJson[section] && pkgJson[section]['fast-smoke']
    if (typeof value === 'string' && value) {
      const m = /^file:.*fast-smoke-(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\.tgz$/.exec(value)
      return m ? { state: 'file-tgz', raw: value, version: m[1] } : { state: 'spec', raw: value, version: null }
    }
  }
  return { state: 'absent', raw: null, version: null }
}

/** 本版要 pack 出的 tgz 文件名（npm pack 缺省落包根，名字即 <name>-<version>.tgz）。 */
function tgzFileName(pkg: { name: string; version: string }): string {
  return pkg.name + '-' + pkg.version + '.tgz'
}

export { discoverSiblingProjects, defaultSyncRoots, resolveSyncRoots, fastSmokePin, tgzFileName }
export type { SyncRoots, FastSmokePin }
