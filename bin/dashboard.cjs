#!/usr/bin/env node
'use strict'
/**
 * 冒烟数据看板聚合 CLI（冒烟报告看板方案 P1）：
 *   node tools/smoke-runner/bin/dashboard.cjs [--roots <项目根...>] [--out <dir>]
 * 缺省 roots = 仓库内已知三项目（tools/learning-hub / agent-console / mycompany）；
 * 不带 --roots 且 cwd 有 smoke-out/ 时只聚合 cwd 一个项目（单项目运行）。
 * 逐项目读 <root>/smoke-out/*.json（kind: smoke-report v1），聚合出
 * <out>/dashboard.html（版式由 src/lib/dashboardHtml.cjs 渲染，按项目分组）。
 * 聚合时把各项目 smoke-out/ 的报告产物汇聚拷入 <out>/reports/<项目>/<flow>/：
 *   <flow>.json / <flow>.report.html / <flow>.feature.html + <flow>/ 下 png·webm 等
 *   （跳过 trace.zip / .live.jsonl 等排查件；每次重建 reports/，删源后不会残留）。
 * 看板「报告↗」链接指向汇聚路径 reports/<项目>/<flow>/<flow>.report.html（P2）。
 * 退出码：0 成功（含零报告空态）/ 1 roots 全不存在 / 2 用法错误。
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

/** 报告产物目录里只搬运看板/报告要用的媒体件（trace.zip、live.jsonl 等排查件不搬）。 */
const ARTIFACT_DIR_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.webm', '.mp4'])

function copyDirArtifacts(srcDir, destDir) {
  let count = 0
  let names
  try { names = fs.readdirSync(srcDir, { withFileTypes: true }) } catch (_err) { return 0 }
  for (const item of names) {
    const src = path.join(srcDir, item.name)
    const dest = path.join(destDir, item.name)
    if (item.isDirectory()) {
      count += copyDirArtifacts(src, dest)
    } else if (item.isFile() && ARTIFACT_DIR_EXTS.has(path.extname(item.name).toLowerCase())) {
      fs.mkdirSync(destDir, { recursive: true })
      fs.copyFileSync(src, dest)
      count += 1
    }
  }
  return count
}

/**
 * 汇聚：各项目 smoke-out 的报告产物 → <out>/reports/<项目>/<flow>/。
 * reports/ 每次重建（删源后 rebuild 不残留旧报告）；项目名作顶层分段防重名
 * （learning-hub 与 mycompany 都有 locale-en）。
 */
function convergeArtifacts(roots, outDir) {
  const reportsRoot = path.join(outDir, 'reports')
  fs.rmSync(reportsRoot, { recursive: true, force: true })
  fs.mkdirSync(reportsRoot, { recursive: true })
  let copied = 0
  for (const root of roots) {
    const absRoot = path.resolve(root)
    const project = path.basename(absRoot)
    const smokeOut = path.join(absRoot, 'smoke-out')
    let items
    try { items = fs.readdirSync(smokeOut, { withFileTypes: true }) } catch (_err) { continue }
    for (const item of items) {
      const src = path.join(smokeOut, item.name)
      if (item.isDirectory()) {
        // <flow>/ 产物目录（final.png / fail-step*.png / video.webm …）
        copied += copyDirArtifacts(src, path.join(reportsRoot, project, item.name))
        continue
      }
      if (!item.isFile()) continue
      const m = /^(.+?)\.(json|report\.html|feature\.html)$/.exec(item.name)
      if (!m) continue
      const base = m[1]
      if (m[2] === 'json') {
        // 只收 smoke-report 报告 JSON，其余 json 忽略
        let report
        try { report = JSON.parse(fs.readFileSync(src, 'utf8')) } catch (_err) { continue }
        if (!report || report.kind !== 'smoke-report') continue
      }
      const destDir = path.join(reportsRoot, project, base)
      fs.mkdirSync(destDir, { recursive: true })
      fs.copyFileSync(src, path.join(destDir, item.name))
      copied += 1
    }
  }
  return copied
}

/** 汇聚路径（报告根相对 POSIX）：reports/<项目>/<flow>/<文件>。 */
function convergedHref(project, flow, file) {
  return ['reports', project, flow, file].map((seg) => encodeURIComponent(seg)).join('/')
}

/** 扫一个项目根的 smoke-out 报告（kind: smoke-report），返回条目数组。 */
function collectEntries(root) {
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
    const flow = file.replace(/\.json$/, '')
    // 详情链接（P2）：汇聚后有 .report.html 才给，指向汇聚路径（与看板同源静态托管）
    let reportHref = null
    if (fs.existsSync(path.join(smokeOut, flow + '.report.html'))) {
      reportHref = convergedHref(project, flow, flow + '.report.html')
    }
    entries.push({ project, report, mtimeMs: stat.mtimeMs, flow, reportHref })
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
  for (const root of roots) entries.push(...collectEntries(root))
  const data = aggregateDashboardData(entries, { now: new Date().toISOString() })
  const html = renderDashboardHtml(data, {
    emptyHint: '暂无报告——先在任一项目跑 npm run smoke（可带 --report），再重跑本聚合。',
  })
  fs.mkdirSync(outDir, { recursive: true })
  const target = path.join(outDir, 'dashboard.html')
  fs.writeFileSync(target, html, 'utf8')
  // 机器可读聚合数据（P4 AI 总结读取；也便于脚本消费）
  fs.writeFileSync(path.join(outDir, 'dashboard.json'), JSON.stringify(data, null, 2) + '\n', 'utf8')
  // P2：报告产物汇聚（P3 删除 API 删源后重跑本聚合，汇聚目录随之同步）
  const copied = convergeArtifacts(roots, outDir)
  const projectsSeen = new Set(entries.map((e) => e.project))
  process.stderr.write('[smoke-dashboard] ' + projectsSeen.size + ' 项目 ' + entries.length + ' 份报告 → ' +
    path.relative(cwd, target).split(path.sep).join('/') + '（汇聚产物 ' + copied + ' 个）\n')
  return 0
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2))
}

module.exports = { parseArgs, main, collectEntries, convergeArtifacts, DEFAULT_PROJECTS }
