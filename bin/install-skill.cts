#!/usr/bin/env node
/**
 * smoke-flow skill 安装器（随 npm 包分发，2026-12-21）。2026-12-21 BC10 迁 TS（行为零变化）。
 *   smoke-skill [--root <dir>] [--force]
 *   postinstall 自动调用：node bin/install-skill.cjs --postinstall
 * 把包内 skills/smoke-flow/SKILL.md 装到 <root>/.claude/skills/smoke-flow/SKILL.md。
 * 已存在默认跳过（--force 覆盖）；postinstall 在包自身目录 / 全局安装 / SMOKE_RUNNER_NO_SKILL=1 时跳过。
 */

import fs from 'node:fs'
import path from 'node:path'

const SKILL_REL = path.join('.claude', 'skills', 'smoke-flow', 'SKILL.md')
// 包自身判定用 package.json 的 name 单源，改名时不用再改这里；
// 兼容 bin/（源码仓）与 dist/bin/（安装后）两种运行位置——dist 下没有 package.json
const PKG_NAME: string = (() => {
  try {
    return require('../package.json').name
  } catch (_err) {
    return require('../../package.json').name
  }
})()

function skillSource(): string {
  // B 档构建链：本文件可能从 dist/bin/ 运行（安装后），也可能从 bin/ 运行（源码仓）——skills/ 恒在包根
  const root = fs.existsSync(path.join(__dirname, '..', 'skills'))
    ? path.join(__dirname, '..')
    : path.join(__dirname, '..', '..')
  return path.join(root, 'skills', 'smoke-flow', 'SKILL.md')
}

interface SkillArgs {
  root: string | null
  force: boolean
  postinstall: boolean
  help: boolean
  error: string | null
}

function parseArgs(argv: string[]): SkillArgs {
  const parsed: SkillArgs = { root: null, force: false, postinstall: false, help: false, error: null }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') { parsed.help = true; continue }
    if (arg === '--force') { parsed.force = true; continue }
    if (arg === '--postinstall') { parsed.postinstall = true; continue }
    if (arg === '--root' || arg.startsWith('--root=')) {
      parsed.root = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i]
      if (!parsed.root) parsed.error = '--root 需要一个目录'
      continue
    }
    parsed.error = '未知参数: ' + arg
  }
  return parsed
}

function installSkill(root: string | null | undefined, options: { force?: boolean } = {}): { ok: boolean; installed: boolean; skipped: boolean; path: string; error?: string } {
  const targetRoot = path.resolve(root || process.cwd())
  const src = skillSource()
  const dst = path.join(targetRoot, SKILL_REL)
  if (!fs.existsSync(src)) {
    return { ok: false, installed: false, skipped: true, path: dst, error: '包内缺少 skills/smoke-flow/SKILL.md' }
  }
  if (fs.existsSync(dst) && !options.force) {
    return { ok: true, installed: false, skipped: true, path: dst }
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true })
  fs.copyFileSync(src, dst)
  return { ok: true, installed: true, skipped: false, path: dst }
}

function isPackageSelf(root: string): boolean {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
    // 包根判定同样兼容 bin/ 与 dist/bin/ 两种运行位置
    const pkgRoot = fs.existsSync(path.join(__dirname, '..', 'skills'))
      ? path.join(__dirname, '..')
      : path.join(__dirname, '..', '..')
    return !!pkg && pkg.name === PKG_NAME && path.resolve(root) === path.resolve(pkgRoot)
  } catch (_err) {
    return false
  }
}

/** postinstall 目标项目根：INIT_CWD 优先；包自身 / 全局安装 / 在 node_modules 内 / 显式关闭时跳过（返回 null）。 */
function postinstallTarget(env: Record<string, string | undefined> = process.env): string | null {
  if (env.SMOKE_RUNNER_NO_SKILL === '1') return null
  if (env.npm_config_global === 'true') return null
  const root = env.INIT_CWD || env.PWD || ''
  if (!root) return null
  const resolved = path.resolve(root)
  if (resolved.split(path.sep).includes('node_modules')) return null
  if (isPackageSelf(resolved)) return null
  return resolved
}

const USAGE = '用法: smoke-skill [--root <dir>] [--force]\n'
  + '  把 smoke-flow SKILL.md 安装到 <root>/.claude/skills/smoke-flow/SKILL.md（已存在默认跳过，--force 覆盖）\n'
  + '  postinstall 自动运行；SMOKE_RUNNER_NO_SKILL=1 可关闭自动安装\n'

function main(argv: string[]): number {
  const parsed = parseArgs(argv || [])
  if (parsed.help) { process.stdout.write(USAGE); return 0 }
  if (parsed.error) { process.stderr.write('[smoke-skill] ' + parsed.error + '\n' + USAGE); return 2 }
  let root: string | null = parsed.root ? path.resolve(parsed.root) : process.cwd()
  if (parsed.postinstall) {
    root = postinstallTarget()
    if (!root) return 0
  }
  const res = installSkill(root, { force: parsed.force })
  if (!res.ok) {
    process.stderr.write('[smoke-skill] ' + res.error + '\n')
    return 1
  }
  if (res.installed) {
    process.stdout.write('[smoke-skill] 已安装 smoke-flow skill → ' + SKILL_REL.split(path.sep).join('/') + '\n')
  } else if (!parsed.postinstall) {
    process.stdout.write('[smoke-skill] 已存在，跳过：' + SKILL_REL.split(path.sep).join('/') + '（更新用 --force）\n')
  }
  return 0
}

if (require.main === module) process.exitCode = main(process.argv.slice(2))

export { SKILL_REL, skillSource, parseArgs, installSkill, postinstallTarget, main }
export type { SkillArgs }
