#!/usr/bin/env node
/**
 * 存量 flow 迁移脚本（产物按需求分文件夹方案 V2）。
 *   node node_modules/fast-smoke/bin/flows-migrate.cjs [--apply]
 * cwd = 项目根。按 scripts/flows/ 根目录的 *.feature.json 清单迁移：
 *   - 清单本身 → scripts/flows/<slug>/<slug>.feature.json（slug = 清单文件基名）；
 *   - points[].file 引用的 flow → scripts/flows/<slug>/<file>.json；
 *   - 根目录未被任何清单引用的 flow 不挪（保持临时语义，产物落 smoke-out/tmp/），结尾列出。
 * 缺省 dry-run 只打印计划；--apply 才真挪（目标已存在则跳过并报警，算失败退出 1）。
 * 退出码：0 成功（含零清单无可迁移）/ 1 部分或全部迁移失败 / 2 用法错误。
 */

import fs from 'node:fs'
import path from 'node:path'
import { SAFE_FILE_NAME_RE } from '../src/lib/patterns.cjs'

function parseArgs(argv: string[]): any {
  const parsed: any = { apply: false, help: false }
  for (const arg of argv.slice()) {
    if (arg === '--help' || arg === '-h') { parsed.help = true; continue }
    if (arg === '--apply') { parsed.apply = true; continue }
    if (arg.startsWith('-')) return { error: '未知参数: ' + arg }
    return { error: '多余的位置参数: ' + arg + '（迁移对象 = cwd 下 scripts/flows/，不用传路径）' }
  }
  return parsed
}

type Move = { from: string; to: string }
type Plan = { slug: string; moves: Move[]; skipped: Array<{ from: string; reason: string }> }

/** 扫 flows 根目录清单 → 每清单的迁移计划（不动盘）。 */
function planMigration(cwd: string): { plans: Plan[]; tempFlows: string[]; error: string | null } {
  const flowsDir = path.join(cwd, 'scripts', 'flows')
  let rootJson: string[] = []
  try {
    rootJson = fs.readdirSync(flowsDir).filter((name) => name.endsWith('.json')).sort()
  } catch (_err) {
    return { plans: [], tempFlows: [], error: '项目还没有 scripts/flows/ 目录' }
  }
  const manifests = rootJson.filter((name) => name.endsWith('.feature.json'))
  const movedNames = new Set<string>()
  const plans: Plan[] = []
  for (const manifest of manifests) {
    const slug = manifest.slice(0, -'.feature.json'.length)
    if (slug === 'tmp' || !SAFE_FILE_NAME_RE.test(slug)) {
      plans.push({
        slug,
        moves: [],
        skipped: [{
          from: 'scripts/flows/' + manifest,
          reason: slug === 'tmp'
            ? '清单基名不能叫 tmp（临时产物保留名），请先改名'
            : '清单基名不是安全目录名（[A-Za-z0-9._-] 且不以 . 开头），请先改名',
        }],
      })
      continue
    }
    let data: any
    try {
      data = JSON.parse(fs.readFileSync(path.join(flowsDir, manifest), 'utf8'))
    } catch (_err) {
      plans.push({ slug, moves: [], skipped: [{ from: 'scripts/flows/' + manifest, reason: '清单不是合法 JSON，跳过' }] })
      continue
    }
    const moves: Move[] = [{ from: 'scripts/flows/' + manifest, to: 'scripts/flows/' + slug + '/' + slug + '.feature.json' }]
    const skipped: Array<{ from: string; reason: string }> = []
    const points: any[] = Array.isArray(data && data.points) ? data.points : []
    for (const point of points) {
      const file = point && typeof point.file === 'string' ? point.file.trim() : ''
      if (!file || file.includes('/')) continue // 缺 file / 已是两段式（按组名引用）不挪
      const from = 'scripts/flows/' + file + '.json'
      if (!fs.existsSync(path.join(cwd, from.split('/').join(path.sep)))) {
        skipped.push({ from, reason: 'flow 不存在（可能已迁移或在别的需求目录）' })
        continue
      }
      moves.push({ from, to: 'scripts/flows/' + slug + '/' + file + '.json' })
    }
    for (const move of moves) movedNames.add(move.from.slice('scripts/flows/'.length))
    plans.push({ slug, moves, skipped })
  }
  const tempFlows = rootJson
    .filter((name) => !name.endsWith('.feature.json') && !movedNames.has(name))
    .map((name) => 'scripts/flows/' + name)
  return { plans, tempFlows, error: null }
}

function main(argv: string[], cwdOverride?: string): number {
  const parsed = parseArgs(argv)
  if (parsed.error) {
    process.stderr.write('[smoke-migrate] ' + parsed.error + '\n')
    return 2
  }
  if (parsed.help) {
    process.stdout.write('用法: node bin/flows-migrate.cjs [--apply]\n' +
      '  缺省 dry-run 只打印迁移计划；--apply 才真挪文件。\n' +
      '按 scripts/flows/ 根目录的 *.feature.json 清单把功能清单与被引用 flow 挪进需求子目录\n' +
      'scripts/flows/<slug>/（V2 按需求分文件夹）；未被引用的根目录 flow 保持临时语义不挪。\n')
    return 0
  }
  const cwd = cwdOverride || process.cwd()
  const { plans, tempFlows, error } = planMigration(cwd)
  if (error) {
    process.stderr.write('[smoke-migrate] ' + error + '\n')
    return 1
  }
  if (!plans.length) {
    process.stdout.write('[smoke-migrate] flows 根目录没有 *.feature.json 清单，无可迁移；\n' +
      (tempFlows.length ? '根目录现有 ' + tempFlows.length + ' 条 flow 全部保持临时语义（产物落 smoke-out/tmp/）。\n' : '') +
      '要按需求归组先写 <slug>.feature.json 功能清单再跑本脚本。\n')
    return 0
  }

  process.stdout.write('[smoke-migrate] 迁移计划' + (parsed.apply ? '（--apply 执行）' : '（dry-run；加 --apply 执行）') + ':\n')
  let failures = 0
  for (const plan of plans) {
    process.stdout.write('  需求 ' + plan.slug + '/\n')
    for (const move of plan.moves) process.stdout.write('    [move] ' + move.from + ' → ' + move.to + '\n')
    for (const skip of plan.skipped) process.stdout.write('    [skip] ' + skip.from + '（' + skip.reason + '）\n')
  }
  if (tempFlows.length) {
    process.stdout.write('  [keep] 以下根目录 flow 未被任何清单引用，保持临时语义（产物落 smoke-out/tmp/）:\n')
    for (const name of tempFlows) process.stdout.write('    ' + name + '\n')
  }
  if (!parsed.apply) {
    process.stdout.write('[smoke-migrate] dry-run 结束，未改盘。确认无误后加 --apply 执行。\n')
    return 0
  }

  for (const plan of plans) {
    const groupDir = path.join(cwd, 'scripts', 'flows', plan.slug)
    for (const move of plan.moves) {
      const fromAbs = path.join(cwd, move.from.split('/').join(path.sep))
      const toAbs = path.join(cwd, move.to.split('/').join(path.sep))
      if (fs.existsSync(toAbs)) {
        process.stderr.write('[smoke-migrate] 目标已存在，跳过: ' + move.to + '\n')
        failures += 1
        continue
      }
      try {
        fs.mkdirSync(groupDir, { recursive: true })
        fs.renameSync(fromAbs, toAbs)
      } catch (err: any) {
        process.stderr.write('[smoke-migrate] 挪动失败: ' + move.from + ' → ' + move.to + '（' + (err && err.message ? err.message : String(err)) + '）\n')
        failures += 1
      }
    }
  }
  const moved = plans.reduce((sum, plan) => sum + plan.moves.length, 0) - failures
  process.stdout.write('[smoke-migrate] 完成：挪动 ' + moved + ' 个文件' + (failures ? '，失败 ' + failures + ' 个' : '') +
    '；临时 flow（smoke-out/tmp/ 产物）' + tempFlows.length + ' 条不动。\n')
  return failures ? 1 : 0
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2))
}

export { parseArgs, planMigration, main }
