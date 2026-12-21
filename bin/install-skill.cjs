#!/usr/bin/env node
'use strict'
/**
 * smoke-flow skill 安装器（随 npm 包分发，2026-12-21）：
 *   smoke-skill [--root <dir>] [--force]
 *   postinstall 自动调用：node bin/install-skill.cjs --postinstall
 * 把包内 skills/smoke-flow/SKILL.md 装到 <root>/.claude/skills/smoke-flow/SKILL.md。
 * 已存在默认跳过（--force 覆盖）；postinstall 在包自身目录 / 全局安装 / SMOKE_RUNNER_NO_SKILL=1 时跳过。
 */

const fs = require('node:fs')
const path = require('node:path')

const SKILL_REL = path.join('.claude', 'skills', 'smoke-flow', 'SKILL.md')
// 包自身判定用 package.json 的 name 单源，改名时不用再改这里
const PKG_NAME = require('../package.json').name

function skillSource() {
  return path.join(__dirname, '..', 'skills', 'smoke-flow', 'SKILL.md')
}

function parseArgs(argv) {
  const parsed = { root: null, force: false, postinstall: false, help: false, error: null }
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

function installSkill(root, options = {}) {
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

function isPackageSelf(root) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
    return !!pkg && pkg.name === PKG_NAME && path.resolve(root) === path.resolve(path.join(__dirname, '..'))
  } catch (_err) {
    return false
  }
}

/** postinstall 目标项目根：INIT_CWD 优先；包自身 / 全局安装 / 在 node_modules 内 / 显式关闭时跳过（返回 null）。 */
function postinstallTarget(env = process.env) {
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

function main(argv) {
  const parsed = parseArgs(argv || [])
  if (parsed.help) { process.stdout.write(USAGE); return 0 }
  if (parsed.error) { process.stderr.write('[smoke-skill] ' + parsed.error + '\n' + USAGE); return 2 }
  let root = parsed.root ? path.resolve(parsed.root) : process.cwd()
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

module.exports = { SKILL_REL, skillSource, parseArgs, installSkill, postinstallTarget, main }
