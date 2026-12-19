#!/usr/bin/env node
'use strict'
/**
 * 冒烟数据看板聚合 CLI（冒烟报告看板方案 P1）：
 *   node tools/smoke-runner/bin/dashboard.cjs [--roots <项目根...>] [--out <dir>]
 * 缺省 roots = 仓库内已知三项目（tools/learning-hub / agent-console / mycompany）；
 * 不带 --roots 且 cwd 有 smoke-out/ 时只聚合 cwd 一个项目（单项目运行）。
 * 逐项目读 <root>/smoke-out/*.json（kind: smoke-report v1），聚合出
 * <out>/dashboard.html（版式由 src/lib/dashboardHtml.cjs 渲染，按项目分组）。
 * 退出码：0 成功（含零报告空态）/ 1 roots 全不存在 / 2 用法错误。
 * P2 起聚合时顺带把报告产物汇聚拷入 <out>/reports/<项目>/（见实现记录）。
 */

const fs = require('node:fs')
const path = require('node:path')
const { aggregateDashboardData, renderDashboardHtml } = require('../src/lib/dashboardHtml.cjs')

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')
const DEFAULT_PROJECTS = ['learning-hub', 'agent-console', 'mycompany']

function parseArgs(argv) {
  const parsed = { roots: null, out: null, help: false }
  const args = argv.slice()
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--help' || arg === '-h') { parsed.help = true; continue }
    if (arg.startsWith('--out=')) { parsed.out = arg.slice(6); continue }
    if (arg === '--out') { parsed.out = args[++i]; continue }
    if (arg === '--roots') {
      parsed.roots = []
      // --roots 吃掉后面所有非 -- 开头的参数（多项目一次给全）
      while (i + 1 < args.length && !args[i + 1].startsWith('--')) parsed.roots.push(args[++i])
      if (!parsed.roots.length) return { error: '--roots 后面至少给一个项目根' }
      continue
    }
    if (arg.startsWith('-')) return { error: '未知参数: ' + arg }
    return { error: '多余的位置参数: ' + arg + '（项目根请用 --roots 传）' }
  }
  return parsed
}

/** 扫一个项目根的 smoke-out 报告（kind: smoke-report），返回条目数组。 */
function collectEntries(root, outDir) {
  const project = path.basename(path.resolve(root))
  const smokeOut = path.join(path.resolve(root), 'smoke-out')
  const entries = []
  let files
  try {
    files = fs.readdirSync(smokeOut)
  } catch (_err) {
    return entries // 无 smoke-out = 该项目没跑过，聚合零条
  }
  for (const file of files) {
    if (!file.endsWith('.json')) continue
    const full = path.join(smokeOut, file)
    let stat
    try { stat = fs.statSync(full) } catch (_err) { continue }
    if (!stat.isFile()) continue
    let report
    try { report = JSON.parse(fs.readFileSync(full, 'utf8')) } catch (_err) { continue }
    if (!report || report.kind !== 'smoke-report') continue
    // 详情链接（P1：指向项目 smoke-out 里的 .report.html，存在才给；P2 改指汇聚路径）
    let reportHref = null
    const detail = path.join(smokeOut, file.replace(/\.json$/, '.report.html'))
    if (fs.existsSync(detail)) reportHref = path.relative(outDir, detail).split(path.sep).join('/')
    entries.push({ project, report, mtimeMs: stat.mtimeMs, flow: file.replace(/\.json$/, ''), reportHref })
  }
  return entries
}

function main(argv) {
  const parsed = parseArgs(argv)
  if (parsed.error) {
    process.stderr.write('[smoke-dashboard] ' + parsed.error + '\n')
    return 2
  }
  if (parsed.help) {
    process.stdout.write('用法: node bin/dashboard.cjs [--roots <项目根...>] [--out <dir>]\n' +
      '  --roots <dir...>  项目根清单（缺省仓库内三项目；cwd 有 smoke-out 且未给 --roots 时只聚合 cwd）\n' +
      '  --out <dir>       看板输出目录（缺省 <repo>/tools/smoke-runner/report-out）\n' +
      '逐项目读 smoke-out/*.json 报告聚合出 dashboard.html（按项目分组）。\n')
    return 0
  }
  const cwd = process.cwd()
  const outDir = path.resolve(parsed.out || path.join(__dirname, '..', 'report-out'))
  let roots
  if (parsed.roots) {
    roots = parsed.roots.map((r) => path.resolve(cwd, r))
  } else if (fs.existsSync(path.join(cwd, 'smoke-out'))) {
    roots = [path.resolve(cwd)] // 单项目运行：只聚合同级项目
  } else {
    roots = DEFAULT_PROJECTS.map((name) => path.join(REPO_ROOT, 'tools', name))
  }
  const missing = roots.filter((r) => !fs.existsSync(r))
  if (missing.length === roots.length) {
    process.stderr.write('[smoke-dashboard] 项目根都不存在：' + missing.join(', ') + '\n')
    return 1
  }

  const entries = []
  for (const root of roots) entries.push(...collectEntries(root, outDir))
  const data = aggregateDashboardData(entries, { now: new Date().toISOString() })
  const html = renderDashboardHtml(data, {
    emptyHint: '暂无报告——先在任一项目跑 npm run smoke（可带 --report），再重跑本聚合。',
  })
  fs.mkdirSync(outDir, { recursive: true })
  const target = path.join(outDir, 'dashboard.html')
  fs.writeFileSync(target, html, 'utf8')
  const projectsSeen = new Set(entries.map((e) => e.project))
  process.stderr.write('[smoke-dashboard] ' + projectsSeen.size + ' 项目 ' + entries.length + ' 份报告 → ' +
    path.relative(cwd, target).split(path.sep).join('/') + '\n')
  return 0
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2))
}

module.exports = { parseArgs, main, collectEntries, DEFAULT_PROJECTS }
