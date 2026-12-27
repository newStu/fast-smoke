#!/usr/bin/env node
/**
 * 冒烟数据看板聚合 CLI。2026-12-21 BC10 迁 TS（行为零变化）：
 *   node node_modules/fast-smoke/bin/dashboard.cjs [--roots <项目根...>] [--out <dir>]
 * 不带 --roots：cwd 下有 smoke-out/ 时聚合 cwd 一个项目；否则需用 --roots 给项目根清单。
 * 逐项目读 <root>/smoke-out/ 下报告 JSON（kind: smoke-report v1；V2 需求两层 / V1 一页一夹 / V0 平铺兼容），聚合出
 * <out>/dashboard.html（版式由 src/lib/dashboardHtml.cjs 渲染，按项目分组）。
 * 聚合时把各项目 smoke-out/ 的报告产物按相对结构汇聚拷入 <out>/reports/<项目>/：
 *   <flow>.json / <flow>.report.html / *.feature.html + 同夹 png·webm 等
 *   （跳过 trace.zip / .live.jsonl 等排查件；每次重建 reports/，删源后不会残留）。
 * 看板「报告↗」链接指向汇聚路径 reports/<项目>/<...>/…report.html。
 * 退出码：0 成功（含零报告空态）/ 1 项目根不存在或 cwd 无 smoke-out / 2 用法错误。
 */

import fs from 'node:fs'
import path from 'node:path'
import { aggregateDashboardData, renderDashboardHtml, type DashboardEntry } from '../src/lib/dashboardHtml.cjs'
import { featureMapForProject } from '../src/lib/featureMeta.cjs'
import { collectDashboardSources, convergedReportRel, encodeReportRel, findFeatureReportRel, isManageableFlowId } from '../src/lib/dashboardSources.cjs'

function parseArgs(argv: string[]): any {
  const parsed: any = { roots: null, out: null, help: false }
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

/** 报告产物目录里只搬运看板/报告要用的媒体件（不再单用；深目录递归由 copyPageFolder 统一处理）。 */
const ARTIFACT_DIR_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.webm', '.mp4'])

/**
 * 汇聚：各项目 smoke-out 的报告产物 → <out>/reports/<项目>/（保留 smoke-out 内相对结构）。
 * V2 布局：<需求>/<flow>/ 内收 report JSON / .report.html / media，<需求>/<需求slug>.feature.html；
 * V1：<flow>/ 一页一夹；V0：根平铺散件（存量只读）。目录整体按同规则递归（V2 需求目录套 flow 目录）；
 * trace.zip / .live.jsonl 等排查件不搬；traffic/ 等深层目录只搬媒体件。
 * reports/ 每次重建（删源后 rebuild 不残留旧报告）；项目名作顶层分段防重名。
 */
function copyPageFolder(srcDir: string, destDir: string): number {
  let count = 0
  let entries: fs.Dirent[]
  try { entries = fs.readdirSync(srcDir, { withFileTypes: true }) } catch (_err) { return 0 }
  for (const item of entries) {
    const src = path.join(srcDir, item.name)
    const dest = path.join(destDir, item.name)
    if (item.isDirectory()) {
      // 子目录（V2 flow 目录 / traffic/ 等）递归：报告件按规则收，深层非报告件只搬媒体
      count += copyPageFolder(src, dest)
      continue
    }
    if (!item.isFile()) continue
    if (ARTIFACT_DIR_EXTS.has(path.extname(item.name).toLowerCase())) {
      fs.mkdirSync(destDir, { recursive: true })
      fs.copyFileSync(src, dest)
      count += 1
      continue
    }
    if (item.name.endsWith('.report.html') || item.name.endsWith('.feature.html')) {
      fs.mkdirSync(destDir, { recursive: true })
      fs.copyFileSync(src, dest)
      count += 1
      continue
    }
    if (item.name.endsWith('.json')) {
      let report: any
      try { report = JSON.parse(fs.readFileSync(src, 'utf8')) } catch (_err) { continue }
      if (!report || report.kind !== 'smoke-report') continue
      fs.mkdirSync(destDir, { recursive: true })
      fs.copyFileSync(src, dest)
      count += 1
    }
  }
  return count
}

/** 允许输出目录尚不存在，解析其最近存在的父目录后再补未创建的路径。 */
function physicalPath(input: string): string {
  const suffix: string[] = []
  let cursor = path.resolve(input)
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor)
    if (parent === cursor) throw new Error('无法确认输出路径：' + input)
    suffix.unshift(path.basename(cursor))
    cursor = parent
  }
  return path.join(fs.realpathSync(cursor), ...suffix)
}

function containsPath(parent: string, child: string): boolean {
  const rel = path.relative(parent, child)
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep))
}

function validateOutput(roots: string[], outDir: string): void {
  const out = physicalPath(outDir)
  const reports = path.join(out, 'reports')
  const reportsRoot = path.resolve(outDir, 'reports')
  try {
    if (fs.lstatSync(reportsRoot).isSymbolicLink() || physicalPath(reportsRoot) !== reports) {
      throw new Error('拒绝链接形式的汇聚 reports 目录')
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  const projects = new Set<string>()
  for (const root of roots) {
    const project = path.basename(path.resolve(root))
    const key = process.platform === 'win32' ? project.toLowerCase() : project
    if (projects.has(key)) throw new Error('多个项目同名，拒绝汇聚覆盖：' + project)
    projects.add(key)
    const source = physicalPath(path.join(root, 'smoke-out'))
    if (containsPath(source, out) || containsPath(reports, source) || containsPath(source, reports)) {
      throw new Error('看板输出不能覆盖或位于报告源 smoke-out 内：' + source)
    }
  }
}

function convergeArtifacts(roots: string[], outDir: string): number {
  validateOutput(roots, outDir)
  const reportsRoot = path.join(outDir, 'reports')
  fs.rmSync(reportsRoot, { recursive: true, force: true })
  fs.mkdirSync(reportsRoot, { recursive: true })
  let copied = 0
  for (const root of roots) {
    const absRoot = path.resolve(root)
    const project = path.basename(absRoot)
    const smokeOut = path.join(absRoot, 'smoke-out')
    let items: fs.Dirent[]
    try { items = fs.readdirSync(smokeOut, { withFileTypes: true }) } catch (_err) { continue }
    for (const item of items) {
      const src = path.join(smokeOut, item.name)
      if (item.isDirectory()) {
        // 新布局页面文件夹：整页（报告 JSON / HTML / 媒体）汇聚到 reports/<项目>/<文件夹>/
        copied += copyPageFolder(src, path.join(reportsRoot, project, item.name))
        continue
      }
      if (!item.isFile()) continue
      // 旧平铺兼容（存量散件）
      const m = /^(.+?)\.(json|report\.html|feature\.html)$/.exec(item.name)
      if (!m) continue
      if (m[2] === 'json') {
        let report: any
        try { report = JSON.parse(fs.readFileSync(src, 'utf8')) } catch (_err) { continue }
        if (!report || report.kind !== 'smoke-report') continue
      }
      const rel = convergedReportRel(smokeOut, item.name)
      const dest = path.join(reportsRoot, project, ...rel.split('/'))
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.copyFileSync(src, dest)
      copied += 1
    }
  }
  return copied
}

/** 始终从原始实体相对路径生成 href，先映射汇聚布局，再逐段编码。 */
function convergedHref(project: string, smokeOut: string, rel: string): string {
  return encodeReportRel('reports/' + project + '/' + convergedReportRel(smokeOut, rel))
}

/** 扫一个项目根的 smoke-out 报告，保留实体报告 ID 与实际汇聚路径。 */
function collectEntries(root: string): DashboardEntry[] {
  const projectRoot = path.resolve(root)
  const project = path.basename(projectRoot)
  const smokeOut = path.join(projectRoot, 'smoke-out')
  const featureMap = featureMapForProject(projectRoot, {
    hrefFor: (feature, htmlFile) => {
      const rel = findFeatureReportRel(smokeOut, feature, htmlFile)
      return rel ? convergedHref(project, smokeOut, rel) : null
    },
  })
  const sources = collectDashboardSources(smokeOut)
  return sources.map(source => {
    const feature = featureMap.get(source.flow)
    // V0/V1 同名布局同时存在：旧单段删除请求不能区分二者，明确只读。
    const ambiguous = sources.some(other => other.flow === source.flow && other.layout !== source.layout)
    return {
      project, report: source.report, mtimeMs: source.mtimeMs, flow: source.flow,
      reportHref: source.reportRel ? convergedHref(project, smokeOut, source.reportRel) : null,
      manageable: isManageableFlowId(source.flow) && !ambiguous,
      ...(feature ? {feature} : {}),
    }
  })
}

function main(argv: string[]): number {
  const parsed = parseArgs(argv)
  if (parsed.error) {
    process.stderr.write('[smoke-dashboard] ' + parsed.error + '\n')
    return 2
  }
  if (parsed.help) {
    process.stdout.write('用法: node bin/dashboard.cjs [--roots <项目根...>] [--out <dir>]\n' +
      '  --roots <dir...>  项目根清单（缺省聚合 cwd——cwd 下需有 smoke-out/）\n' +
      '  --out <dir>       看板输出目录（缺省 fast-smoke 包目录下 report-out；建议显式指定）\n' +
      '逐项目读 smoke-out/*.json 报告聚合出 dashboard.html（按项目分组）。\n')
    return 0
  }
  const cwd = process.cwd()
  // 缺省输出目录在包根 report-out/（兼容 bin/ 与 dist/bin/ 两种运行位置）
  const pkgRoot = fs.existsSync(path.join(__dirname, '..', 'package.json'))
    ? path.join(__dirname, '..')
    : path.join(__dirname, '..', '..')
  const outDir = path.resolve(parsed.out || path.join(pkgRoot, 'report-out'))
  let roots: string[]
  if (parsed.roots) {
    roots = parsed.roots.map((r: string) => path.resolve(cwd, r))
  } else if (fs.existsSync(path.join(cwd, 'smoke-out'))) {
    roots = [path.resolve(cwd)] // 单项目运行：只聚合当前项目
  } else {
    process.stderr.write('[smoke-dashboard] 当前目录没有 smoke-out/：请先跑冒烟，或用 --roots <项目根...> 指定要聚合的项目\n')
    return 1
  }
  const missing = roots.filter((r) => !fs.existsSync(r))
  if (missing.length === roots.length) {
    process.stderr.write('[smoke-dashboard] 项目根都不存在：' + missing.join(', ') + '\n')
    return 1
  }

  try { validateOutput(roots, outDir) } catch (err) {
    process.stderr.write('[smoke-dashboard] ' + String(err instanceof Error ? err.message : err) + '\n')
    return 1
  }
  const entries: DashboardEntry[] = []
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

export { parseArgs, main, collectEntries, convergeArtifacts }
