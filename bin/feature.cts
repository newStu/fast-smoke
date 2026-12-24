#!/usr/bin/env node
/**
 * 功能级冒烟报告聚合器（P6）。2026-12-21 BC10 迁 TS（行为零变化）：
 *   node node_modules/fast-smoke/bin/feature.cjs <feature.json> [--out <dir>]
 * cwd = 项目根；<feature.json> = scripts/flows/<slug>/<slug>.feature.json（V2 需求子目录）
 * 或 scripts/flows/<name>.feature.json（V1 兼容）。
 * 逐功能点读报告（V2 <outDir>/<g>/<file>/<file>.json → V1/V0 回退只读；缺则列出并退出 1）
 * → 补产各点详情 HTML → 产功能报告 <outDir>/<slug>/<slug>.feature.html（V2；V1 兼容 <outDir>/<功能名>/）。
 * 退出码：0 成功 / 1 清单或报告缺失 / 2 用法错误。
 */

import fs from 'node:fs'
import path from 'node:path'
import { renderFeatureReportHtml } from '../src/lib/featureHtml.cjs'
import { writeRunReportHtml } from '../src/lib/reportFile.cjs'
import { groupOfFlowPath } from '../src/lib/flowGroup.cjs'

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
      '  <feature.json>  功能清单（kind: smoke-feature）：需求子目录 scripts/flows/<slug>/<slug>.feature.json（V2）或 flows 根目录 <name>.feature.json（V1 兼容）\n' +
      '  --out <dir>     报告目录（缺省 <cwd>/smoke-out；报告按需求分文件夹：<dir>/<slug>/<slug>.feature.html）\n' +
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

  // V2 需求分组：清单在 flows 需求子目录里 → 报告 / 详情都在 <outDir>/<slug>/ 内（详情与功能报告同层）；
  // V1 兼容清单（flows 根目录）维持 <outDir>/ 平层 + ../ 上跳链接。
  const manifestRel = path.relative(cwd, path.resolve(cwd, parsed.manifest)).split(path.sep).join('/')
  const groupOf = groupOfFlowPath(manifestRel)
  if (!groupOf.ok) {
    process.stderr.write('[smoke-feature] ' + groupOf.error + '\n')
    return 1
  }
  const group = groupOf.group && groupOf.group !== 'tmp' ? groupOf.group : null
  const featureName = feature.name || 'feature'

  const entries: any[] = []
  const missing: string[] = []
  for (const point of feature.points) {
    const file = point && point.file
    if (!file || typeof file !== 'string') {
      process.stderr.write('[smoke-feature] points 里有缺 file 的条目\n')
      return 1
    }
    // 报告回查链：V2 <outDir>/<g>/<file>/<file>.json；V1 <outDir>/<file>/<file>.json；V2 临时 <outDir>/tmp/<file>/（根清单 + 新跑根 flow 的组合）；V0 <outDir>/<file>.json（存量只读）
    const featureDir = group ? path.join(outDir, group) : path.join(outDir, featureName)
    const flowDirCandidates = group
      ? [path.join(outDir, group, file), path.join(outDir, file)]
      : [path.join(outDir, file), path.join(outDir, 'tmp', file)]
    let flowDir: string | null = null
    let reportPath: string | null = null
    for (const candidate of flowDirCandidates) {
      const candidateReport = path.join(candidate, file + '.json')
      try {
        if (fs.statSync(candidateReport).isFile()) {
          flowDir = candidate
          reportPath = candidateReport
          break
        }
      } catch (_err) { /* 不存在继续 */ }
    }
    // 功能报告所在目录 → flow 详情目录的相对前缀（V2 同层 ''；V1 上跳一层 '../'；根清单 + tmp 产物 '../tmp/'）
    const detailPrefix = flowDir ? path.relative(featureDir, flowDir).split(path.sep).join('/') : null
    if (!reportPath || !flowDir || !detailPrefix) {
      missing.push(file)
      continue
    }
    let report: any
    try {
      report = JSON.parse(fs.readFileSync(reportPath, 'utf8'))
    } catch (_err) {
      missing.push(file)
      continue
    }
    // 补产 / 刷新单场景详情（P5b 版式），「查看详情」链接指向它（经 detailPrefix 相对定位）
    let detailHref: string | null = null
    try {
      fs.mkdirSync(flowDir, { recursive: true })
      writeRunReportHtml(report, { cwd, outDir: flowDir })
      detailHref = (detailPrefix ? detailPrefix + '/' : '') + file + '.report.html'
    } catch (_err) { /* 详情生成失败不阻断聚合，链接置空 */ }
    // 功能行缩略图：final.png 优先，缺失回退 screenshots 里的第一张
    let shotRel: string | null = (report.screenshots && report.screenshots.find((r: string) => r.endsWith('final.png'))) || (report.screenshots || [])[0] || null
    if (!shotRel || !fs.existsSync(path.join(cwd, shotRel))) {
      shotRel = null
    }
    const videoAbs = report.video ? path.join(cwd, report.video) : null
    const videoSrc = videoAbs && fs.existsSync(videoAbs) ? (detailPrefix ? detailPrefix + '/' : '') + 'video.webm' : null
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
  // V2 需求清单 → <outDir>/<slug>/<slug>.feature.html；V1 兼容 → <outDir>/<功能名>/<功能名>.feature.html
  const featureBase = group || featureName
  const featureDir = group ? path.join(outDir, group) : path.join(outDir, featureName)
  fs.mkdirSync(featureDir, { recursive: true })
  const target = path.join(featureDir, featureBase + '.feature.html')
  fs.writeFileSync(target, html, 'utf8')
  process.stderr.write('[smoke-feature] ' + featureName + ' 功能报告 → ' +
    path.relative(cwd, target).split(path.sep).join('/') + '（功能点 ' + entries.length + '）\n')
  return 0
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2))
}

export { parseArgs, main }
