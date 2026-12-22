#!/usr/bin/env node
/**
 * 功能级冒烟报告聚合器（P6）。2026-12-21 BC10 迁 TS（行为零变化）：
 *   node node_modules/fast-smoke/bin/feature.cjs <feature.json> [--out <dir>]
 * cwd = 项目根；<feature.json> = scripts/flows/<name>.feature.json。
 * 逐功能点读 <outDir>/<file>.json 报告（缺则列出并退出 1）→ 补产各点 <file>.report.html 详情 →
 * 产功能报告 <outDir>/<name>.feature.html（五板块版式）。
 * 退出码：0 成功 / 1 清单或报告缺失 / 2 用法错误。
 */

import fs from 'node:fs'
import path from 'node:path'
import { renderFeatureReportHtml } from '../src/lib/featureHtml.cjs'
import { writeRunReportHtml } from '../src/lib/reportFile.cjs'

function parseArgs(argv: string[]): any {
  const parsed: any = { manifest: null, out: null, help: false }
  const args = argv.slice()
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--help' || arg === '-h') { parsed.help = true; continue }
    if (arg.startsWith('--out=')) { parsed.out = arg.slice(6); continue }
    if (arg === '--out') { parsed.out = args[++i]; continue }
    if (arg.startsWith('-')) return { error: '未知参数: ' + arg }
    if (parsed.manifest) return { error: '多余的参数: ' + arg }
    parsed.manifest = arg
  }
  if (parsed.help) return parsed
  if (!parsed.manifest) return { error: '缺少 <feature.json>' }
  return parsed
}

function main(argv: string[]): number {
  const parsed = parseArgs(argv)
  if (parsed.error) {
    process.stderr.write('[smoke-feature] ' + parsed.error + '\n')
    return 2
  }
  if (parsed.help) {
    process.stdout.write('用法: node bin/feature.cjs <feature.json> [--out <dir>]\n' +
      '  <feature.json>  功能清单（kind: smoke-feature；points[].file = flow 名）\n' +
      '  --out <dir>     报告目录（缺省 <cwd>/smoke-out）\n' +
      '先逐 flow 跑冒烟（可带 --report --video），再跑本聚合器出功能报告。\n')
    return 0
  }
  const cwd = process.cwd()
  const outDir = path.resolve(cwd, parsed.out || 'smoke-out')
  let feature: any
  try {
    feature = JSON.parse(fs.readFileSync(path.resolve(cwd, parsed.manifest), 'utf8'))
  } catch (err: any) {
    process.stderr.write('[smoke-feature] 读取功能清单失败: ' + (err && err.message ? err.message : String(err)) + '\n')
    return 1
  }
  if (!feature || feature.kind !== 'smoke-feature' || !Array.isArray(feature.points) || !feature.points.length) {
    process.stderr.write('[smoke-feature] 功能清单必须是 { kind: "smoke-feature", name, points: [...] } 且 points 非空\n')
    return 1
  }

  const entries: any[] = []
  const missing: string[] = []
  for (const point of feature.points) {
    const file = point && point.file
    if (!file || typeof file !== 'string') {
      process.stderr.write('[smoke-feature] points 里有缺 file 的条目\n')
      return 1
    }
    const reportPath = path.join(outDir, file + '.json')
    let report: any = null
    try {
      report = JSON.parse(fs.readFileSync(reportPath, 'utf8'))
    } catch (_err) {
      missing.push(file)
      continue
    }
    // 补产 / 刷新单场景详情（P5b 版式），「查看详情」链接指向它
    let detailHref: string | null = null
    try {
      writeRunReportHtml(report, { cwd, outDir })
      detailHref = file + '.report.html'
    } catch (_err) { /* 详情生成失败不阻断聚合，链接置空 */ }
    // 功能行缩略图：final.png 优先，缺失回退 screenshots 里的第一张
    let shotRel: string | null = (report.screenshots && report.screenshots.find((r: string) => r.endsWith('final.png'))) || (report.screenshots || [])[0] || null
    if (!shotRel || !fs.existsSync(path.join(cwd, shotRel))) {
      shotRel = null
    }
    const videoAbs = report.video ? path.join(cwd, report.video) : null
    const videoSrc = videoAbs && fs.existsSync(videoAbs) ? path.posix.join(file, 'video.webm') : null
    entries.push({
      file,
      title: point.title || '',
      desc: point.desc || '',
      report,
      shotRel,
      videoSrc,
      detailHref,
      ...(point.fix !== undefined ? { fix: point.fix } : {}),
      ...(point.pending !== undefined ? { pending: point.pending } : {}),
      images: shotRel ? { [shotRel]: 'data:image/png;base64,' + fs.readFileSync(path.join(cwd, shotRel)).toString('base64') } : {},
    })
  }
  if (missing.length) {
    process.stderr.write('[smoke-feature] 以下功能点还没有冒烟报告（先跑对应 flow 再聚合）：' + missing.join(', ') + '\n')
    return 1
  }

  const html = renderFeatureReportHtml(feature, entries, { generatedAt: new Date().toISOString() })
  const target = path.join(outDir, (feature.name || 'feature') + '.feature.html')
  fs.writeFileSync(target, html, 'utf8')
  process.stderr.write('[smoke-feature] ' + (feature.name || 'feature') + ' 功能报告 → ' +
    path.relative(cwd, target).split(path.sep).join('/') + '（功能点 ' + entries.length + '）\n')
  return 0
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2))
}

export { parseArgs, main }
