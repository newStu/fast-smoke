/**
 * 功能级冒烟报告聚合核（V5 F1 自 bin/feature.cts 下沉）。CLI 聚合器与 run 收尾自动聚合共用：
 *   aggregateFeature({ cwd, manifestPath, outDir?, allowMissing?, reportOverrides? })
 *     → { ok: true, featureName, group, target, aggregated, missing } | { ok: false, error, exitCode, missing? }
 *   autoFeatureReportForRun({ cwd, flowPath, group, reportPath })
 *     → run 收尾自动聚合入口：flow 属于 V2 功能清单（scripts/flows/<slug>/<slug>.feature.json 且 points 引用）
 *       才触发，宽容缺失（allowMissing）；不触发时静默（无 message），失败只回告警文案、不改 run 退出码。
 * 语义分工（V5 拍板）：手动聚合（CLI / MCP）保持全齐严格语义（缺报告 → ok:false）；
 * 自动聚合宽容缺失——聚合已跑的点，缺失记入 missing 由 HTML「尚未跑」行呈现。
 * stderr 文案不在本模块输出：CLI / run 各自按返回结果打自己的前缀（[smoke-feature] / [smoke-run]）。
 */

import fs from 'node:fs'
import path from 'node:path'
import { renderFeatureReportHtml } from './featureHtml.cjs'
import { writeRunReportHtml } from './reportFile.cjs'
import { groupOfFlowPath } from './flowGroup.cjs'

export interface AggregateFeatureOptions {
  cwd: string
  /** 清单路径（相对 cwd 或绝对）。 */
  manifestPath: string
  /** 报告输出根（缺省 <cwd>/smoke-out）。 */
  outDir?: string
  /** true = 功能点缺报告时跳过并记入 missing，不报错（自动聚合用）；缺省 false（严格，全齐才出）。 */
  allowMissing?: boolean
  /** file → 报告 JSON 绝对路径覆盖（run 收尾传入刚跑完那份，兼容 --report-name 改了缺省基名）。 */
  reportOverrides?: Record<string, string>
}

export type AggregateFeatureResult =
  | { ok: true; featureName: string; group: string | null; target: string; aggregated: string[]; missing: string[] }
  | { ok: false; error: string; exitCode: 1; missing?: string[] }

export function aggregateFeature(opts: AggregateFeatureOptions): AggregateFeatureResult {
  const cwd = opts.cwd
  const outDir = path.resolve(cwd, opts.outDir || 'smoke-out')
  const manifestAbs = path.resolve(cwd, opts.manifestPath)
  let feature: any
  try {
    feature = JSON.parse(fs.readFileSync(manifestAbs, 'utf8'))
  } catch (err: any) {
    return { ok: false, exitCode: 1, error: '读取功能清单失败: ' + (err && err.message ? err.message : String(err)) }
  }
  if (!feature || feature.kind !== 'smoke-feature' || !Array.isArray(feature.points) || !feature.points.length) {
    return { ok: false, exitCode: 1, error: '功能清单必须是 { kind: "smoke-feature", name, points: [...] } 且 points 非空' }
  }

  // V2 需求分组：清单在 flows 需求子目录里 → 报告 / 详情都在 <outDir>/<slug>/ 内（详情与功能报告同层）；
  // V1 兼容清单（flows 根目录）维持 <outDir>/ 平层 + ../ 上跳链接。
  const manifestRel = path.relative(cwd, manifestAbs).split(path.sep).join('/')
  const groupOf = groupOfFlowPath(manifestRel)
  if (!groupOf.ok) {
    return { ok: false, exitCode: 1, error: groupOf.error }
  }
  const group = groupOf.group && groupOf.group !== 'tmp' ? groupOf.group : null
  const featureName = feature.name || 'feature'

  const entries: any[] = []
  const aggregated: string[] = []
  const missing: string[] = []
  for (const point of feature.points) {
    const file = point && point.file
    if (!file || typeof file !== 'string') {
      return { ok: false, exitCode: 1, error: 'points 里有缺 file 的条目' }
    }
    // 报告回查链：override（run 收尾传入刚跑完那份，值即报告 JSON 绝对路径）→ V2 <outDir>/<g>/<file>/<file>.json；
    // V1 <outDir>/<file>/<file>.json；V2 临时 <outDir>/tmp/<file>/（根清单 + 新跑根 flow 的组合）；V0 存量只读不回查
    const featureDir = group ? path.join(outDir, group) : path.join(outDir, featureName)
    const overrideReport = opts.reportOverrides && opts.reportOverrides[file]
    let flowDir: string | null = null
    let reportPath: string | null = null
    if (overrideReport) {
      try {
        if (fs.statSync(overrideReport).isFile()) {
          flowDir = path.dirname(overrideReport)
          reportPath = overrideReport
        }
      } catch (_err) { /* override 不存在回退缺省候选链 */ }
    }
    if (!reportPath) {
      const flowDirCandidates = group
        ? [path.join(outDir, group, file), path.join(outDir, file)]
        : [path.join(outDir, file), path.join(outDir, 'tmp', file)]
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
    aggregated.push(file)
  }
  if (missing.length && !opts.allowMissing) {
    return {
      ok: false,
      exitCode: 1,
      error: '以下功能点还没有冒烟报告（先跑对应 flow 再聚合）：' + missing.join(', '),
      missing,
    }
  }

  const html = renderFeatureReportHtml(feature, entries, { generatedAt: new Date().toISOString(), missing })
  // V2 需求清单 → <outDir>/<slug>/<slug>.feature.html；V1 兼容 → <outDir>/<功能名>/<功能名>.feature.html
  const featureBase = group || featureName
  const featureDir = group ? path.join(outDir, group) : path.join(outDir, featureName)
  fs.mkdirSync(featureDir, { recursive: true })
  const target = path.join(featureDir, featureBase + '.feature.html')
  fs.writeFileSync(target, html, 'utf8')
  return { ok: true, featureName, group, target, aggregated, missing }
}

export interface AutoFeatureReportOptions {
  cwd: string
  /** 本 flow 绝对路径（flow 名 = 去 .json 的 basename，与清单 points[].file 对齐）。 */
  flowPath: string
  /** runFlow 的分组（groupOfFlowPath 结果）；null / 'tmp' 都不触发。 */
  group: string | null
  /** 本次 run 报告 JSON 绝对路径（result.reportPath）。 */
  reportPath: string
}

export type AutoFeatureReportResult =
  | { triggered: false; message: null }
  | { triggered: true; message: string; ok: true; target: string; aggregated: string[]; missing: string[] }
  | { triggered: true; message: string; ok: false }

/**
 * run 收尾自动聚合（V5 F2）：batch + --report 跑完一条属于功能清单的 flow 后重产功能报告。
 * 触发条件：非 tmp 需求组 + <slug>.feature.json 存在且 points 引用本 flow；其余情况静默不触发。
 */
export function autoFeatureReportForRun(opts: AutoFeatureReportOptions): AutoFeatureReportResult {
  const { cwd, flowPath, group, reportPath } = opts
  if (!group || group === 'tmp') return { triggered: false, message: null }
  const flowName = path.basename(flowPath).replace(/\.json$/i, '')
  const manifestRel = ['scripts', 'flows', group, group + '.feature.json'].join('/')
  let feature: any
  try {
    feature = JSON.parse(fs.readFileSync(path.join(cwd, manifestRel), 'utf8'))
  } catch (_err) {
    // 清单不存在 = 本 flow 不属于任何功能 → 静默；存在但读不动按聚合失败告警
    if (!fs.existsSync(path.join(cwd, manifestRel))) return { triggered: false, message: null }
    return {
      triggered: true,
      ok: false,
      message: '功能报告自动聚合失败（不影响本次冒烟结论）: 读取功能清单失败 (' + manifestRel + ')',
    }
  }
  const referenced = Array.isArray(feature && feature.points) &&
    feature.points.some((p: any) => p && p.file === flowName)
  if (!referenced) return { triggered: false, message: null }
  const res = aggregateFeature({
    cwd,
    manifestPath: manifestRel,
    allowMissing: true,
    reportOverrides: { [flowName]: reportPath },
  })
  if (!res.ok) {
    return { triggered: true, ok: false, message: '功能报告自动聚合失败（不影响本次冒烟结论）: ' + res.error }
  }
  const rel = path.relative(cwd, res.target).split(path.sep).join('/')
  let message = '功能报告 → ' + rel + '（功能点 ' + res.aggregated.length
  if (res.missing.length) message += '，缺 ' + res.missing.length + '：' + res.missing.join(', ')
  message += '）'
  return { triggered: true, ok: true, message, target: res.target, aggregated: res.aggregated, missing: res.missing }
}
