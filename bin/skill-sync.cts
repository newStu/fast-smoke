#!/usr/bin/env node
/**
 * npm run skill:sync —— skill 契约改动后的一键同步：build → npm pack → 遍历项目根
 * 逐个 npm install 本版 tgz（--no-save，不改项目 package.json）+ install-skill --target claude --force 重装已装副本。
 * 缺省项目根 = 本仓库所在 workspace 根 + tools/ 下已装 smoke-flow skill 副本的兄弟项目，--roots 可覆盖。
 * 项目钉子版本与本版不一致时只 stderr 提示、不强改项目 package.json（改钉子是项目自己的提交）。
 * 纯函数（根清单 / 钉子解析）在 src/lib/skillSync.cts，本文件只做进程编排与输出。
 */

import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { defaultSyncRoots, resolveSyncRoots, fastSmokePin, tgzFileName, verifyInstalledFastSmoke } from '../src/lib/skillSync.cjs'

const IS_WIN = process.platform === 'win32'
const USAGE = '用法: npm run skill:sync [-- --roots <目录>[,<目录>...]]（可多次 --roots；相对路径按 cwd 解析；缺省 = workspace 兄弟项目）\n'

/** 路径含空格时加引号（shell:true 下 node 会直接拼接参数）。 */
function shellQuote(value: string): string {
  return /\s/.test(value) ? '"' + value.replace(/"/g, '\\"') + '"' : value
}

interface CmdResult { status: number; stdout: string; stderr: string }

function runCapture(cmd: string, args: string[], cwd: string): CmdResult {
  const line = cmd + ' ' + args.map(shellQuote).join(' ')
  const res = spawnSync(line, { cwd, encoding: 'utf8', shell: IS_WIN })
  return { status: res.status ?? 1, stdout: res.stdout || '', stderr: res.stderr || '' }
}

function parseArgs(argv: string[]): { rootsRaw: string[]; help: boolean; error: string | null } {
  const out = { rootsRaw: [] as string[], help: false, error: null as string | null }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') { out.help = true; continue }
    if (arg === '--roots' || arg.startsWith('--roots=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i]
      if (!value) { out.error = '--roots 需要至少一个目录'; continue }
      out.rootsRaw.push(value)
      continue
    }
    out.error = '未知参数: ' + arg
  }
  return out
}

interface RootOutcome {
  root: string
  label: string
  tgz: 'ok' | 'skipped' | 'failed' | 'stale'
  skill: 'ok' | 'failed'
  note: string
}

function main(argv: string[]): number {
  const parsed = parseArgs(argv || [])
  if (parsed.help) { process.stdout.write(USAGE); return 0 }
  if (parsed.error) { process.stderr.write('[skill-sync] ' + parsed.error + '\n' + USAGE); return 2 }
  // 兼容 bin/（源码仓直跑）与 dist/bin/（npm run skill:sync）两种运行位置——skills/ 恒在包根
  const repoRoot = fs.existsSync(path.join(__dirname, '..', 'skills'))
    ? path.join(__dirname, '..')
    : path.join(__dirname, '..', '..')
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
  const roots = resolveSyncRoots(repoRoot, parsed.rootsRaw)

  // ① build：dist 陈旧会让 install-skill / 后续 npm test 都对不上源码，失败直接终止
  process.stdout.write('[skill-sync] 1/3 npm run build\n')
  const build = runCapture(IS_WIN ? 'npm.cmd' : 'npm', ['run', 'build'], repoRoot)
  if (build.status !== 0) {
    process.stderr.write(build.stderr + build.stdout)
    process.stderr.write('[skill-sync] build 失败，终止同步\n')
    return 1
  }

  // ② npm pack 本版 tgz（--json 从 stdout 拿实际文件名）
  process.stdout.write('[skill-sync] 2/3 npm pack\n')
  const packed = runCapture(IS_WIN ? 'npm.cmd' : 'npm', ['pack', '--json'], repoRoot)
  let tgzName: string | null = null
  try {
    const info = JSON.parse(packed.stdout)
    tgzName = Array.isArray(info) && info[0] && info[0].filename ? info[0].filename : null
  } catch (_err) { /* 落到下方空检查 */ }
  if (!tgzName) {
    process.stderr.write(packed.stderr + packed.stdout)
    process.stderr.write('[skill-sync] npm pack 未产出 tgz，终止同步\n')
    return 1
  }
  const tgzPath = path.join(repoRoot, tgzName)
  if (!fs.existsSync(tgzPath)) {
    process.stderr.write('[skill-sync] tgz 不存在: ' + tgzPath + '\n')
    return 1
  }
  process.stdout.write('[skill-sync] 打出 ' + tgzName + '\n')

  // ③ 逐项目根：装 tgz（有 package.json 才装）+ --force 重装 skill 副本（有无 package.json 都做）
  process.stdout.write('[skill-sync] 3/3 同步 ' + roots.length + ' 个项目根\n')
  const outcomes: RootOutcome[] = []
  const installSkillBin = path.join(repoRoot, 'dist', 'bin', 'install-skill.cjs')
  let failed = false
  for (const root of roots) {
    // 根目录不存在（如独立 clone 的仓库没有兄弟项目）直接跳过，不让 install-skill 往空路径里创建目录
    if (!fs.existsSync(root)) {
      process.stderr.write('[skill-sync] 项目根不存在，跳过: ' + root + '\n')
      continue
    }
    const label = path.relative(defaultSyncRoots(repoRoot).workspaceRoot, root).split(path.sep).join('/') || '.'
    const outcome: RootOutcome = { root, label, tgz: 'skipped', skill: 'ok', note: '' }
    const pkgJsonPath = path.join(root, 'package.json')
    let pinRaw: string | null = null
    let pinVersion: string | null = null
    if (fs.existsSync(pkgJsonPath)) {
      try {
        const pin = fastSmokePin(JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')))
        pinRaw = pin.raw
        pinVersion = pin.version
      } catch (_err) { /* 读不了 package.json 按无钉子处理 */ }
      let install = runCapture(IS_WIN ? 'npm.cmd' : 'npm', ['install', '--no-save', shellQuote(tgzPath)], root)
      if (install.status !== 0 && /ERESOLVE/.test(install.stderr)) {
        // 项目自身的 peer 冲突（如 rolldown-vite 别名）不该挡 tgz 同步：--legacy-peer-deps 只影响这一次安装
        install = runCapture(IS_WIN ? 'npm.cmd' : 'npm', ['install', '--no-save', '--legacy-peer-deps', shellQuote(tgzPath)], root)
        if (install.status === 0) outcome.note = (outcome.note ? outcome.note + '；' : '') + 'peer 冲突，--legacy-peer-deps 兜底装上'
      }
      if (install.status !== 0) {
        outcome.tgz = 'failed'
        outcome.note = (outcome.note ? outcome.note + '；' : '') + 'npm install 失败'
        failed = true
        process.stderr.write('[skill-sync] ' + label + ' npm install 失败:\n' + (install.stderr + install.stdout).slice(-2000) + '\n')
      } else {
        // 同版本跳过防护（修复单 2026-12-25）：npm 按 name@version 去重可能静默不重装 tgz（内容更新、版本没 bump），
        // 退出码 0 是假成功——安装后校验实装版本与包内 skill 内容，不符则卸载重装一次再校验，仍不符记 stale 失败
        const skillSourceText = fs.readFileSync(path.join(repoRoot, 'skills', 'smoke-flow', 'SKILL.md'), 'utf8')
        const expected = { version: pkg.version, skillText: skillSourceText }
        let verified = verifyInstalledFastSmoke(root, expected)
        if (!verified.ok) {
          outcome.note = (outcome.note ? outcome.note + '；' : '') + '实装校验不符（' + verified.reason + (verified.detail ? '：' + verified.detail : '') + '），强制重装'
          const uninstall = runCapture(IS_WIN ? 'npm.cmd' : 'npm', ['uninstall', '--no-save', 'fast-smoke'], root)
          const reinstall = uninstall.status === 0
            ? runCapture(IS_WIN ? 'npm.cmd' : 'npm', ['install', '--no-save', shellQuote(tgzPath)], root)
            : uninstall
          verified = reinstall.status === 0
            ? verifyInstalledFastSmoke(root, expected)
            : { ok: false, reason: 'not-installed', detail: '重装 install 失败' }
          if (!verified.ok) {
            outcome.tgz = 'stale'
            failed = true
            outcome.note = (outcome.note ? outcome.note + '；' : '') + '强制重装后仍不符（' + verified.reason + (verified.detail ? '：' + verified.detail : '') + '）'
            process.stderr.write('[skill-sync] ' + label + ' node_modules/fast-smoke 与本版 tgz 不一致（重装后仍不符），请人工检查\n')
          } else {
            outcome.note = (outcome.note ? outcome.note + '；' : '') + '强制重装后校验通过'
          }
        }
        if (outcome.tgz !== 'stale') outcome.tgz = 'ok'
      }
      if (pinVersion && pinVersion !== pkg.version) {
        outcome.note = (outcome.note ? outcome.note + '；' : '') + '钉子 ' + pinRaw + ' 落后本版 ' + pkg.version + '（改钉子是项目自己的提交，未代改）'
      } else if (pinRaw && !pinVersion) {
        outcome.note = (outcome.note ? outcome.note + '；' : '') + '钉子 ' + pinRaw + '（非 file: tgz，未核对版本）'
      }
    } else {
      outcome.note = '无 package.json，只同步 skill 副本'
    }
    const skill = spawnSync(process.execPath, [installSkillBin, '--root', root, '--target', 'claude', '--force'], { encoding: 'utf8' })
    if (skill.status !== 0) {
      outcome.skill = 'failed'
      failed = true
      process.stderr.write('[skill-sync] ' + label + ' install-skill 失败:\n' + (skill.stderr || '') + '\n')
    }
    outcomes.push(outcome)
  }

  const pad = (value: string, width: number): string => (value.length >= width ? value : value + ' '.repeat(width - value.length))
  process.stdout.write('\n[skill-sync] 同步结果（本版 ' + pkg.version + '，tgz ' + tgzName + '）\n')
  process.stdout.write('  ' + pad('项目根', 24) + pad('tgz安装', 10) + pad('skill副本', 10) + '备注\n')
  for (const o of outcomes) {
    process.stdout.write('  ' + pad(o.label, 24) + pad(o.tgz, 10) + pad(o.skill, 10) + o.note + '\n')
  }
  return failed ? 1 : 0
}

if (require.main === module) process.exitCode = main(process.argv.slice(2))
