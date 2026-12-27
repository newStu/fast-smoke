/**
 * 单场景 HTML 运行报告的落盘胶水（P5b 定义、P6 上收共用）。2026-12-21 BC3 迁 TS（行为零变化）。
 * 读报告 screenshots 引用的产物 → base64 data URI → renderRunReportHtml → 写 <outDir>/<base>.report.html
 * （outDir = 报告目录；2026-12-24 按页面分文件夹后为 <根>/<flow>/，同目录即同 flow 多报告）。
 * engine.runFlow（--report）与 bin/feature.cjs（功能聚合补产详情）共用这一份。
 * 失败由调用方决定语义（engine 吞掉不影响结论；feature.cjs 照常收集），本模块只抛错。
 *
 * 多报告同页（2026-12-22）：扫描 outDir（flow 文件夹）内同一 flow 的其它 smoke-report JSON（多环境 / 多次运行），
 * 一并渲染进详情页（场景表格一页一行，点行切换步骤明细）；当前报告始终在列并默认选中。
 */

import fs from 'node:fs'
import path from 'node:path'
import { renderRunReportHtml, type ReportLike } from './reportHtml.cjs'

/** 同一 flow 详情页最多汇总多少份报告（防多环境/多次运行把单文件撑爆）。 */
const MAX_FLOW_REPORTS = 12

export interface WriteRunReportHtmlOptions {
  cwd: string
  outDir: string
  tableHref?: string | null
  targetName?: string
}

function loadImagesFor(report: ReportLike, cwd: string): Record<string, string> {
  const images: Record<string, string> = {}
  for (const rel of report.screenshots || []) {
    try {
      const abs = path.join(cwd, rel)
      if (fs.existsSync(abs)) images[rel] = 'data:image/png;base64,' + fs.readFileSync(abs).toString('base64')
    } catch (_err) { /* 单图读取失败跳过 */ }
  }
  return images
}

function videoSrcFor(report: ReportLike, { cwd, outDir }: WriteRunReportHtmlOptions): string | null {
  if (!report.video) return null
  const abs = path.join(cwd, report.video)
  if (!fs.existsSync(abs)) return null
  return path.relative(outDir, abs).split(path.sep).join('/')
}

/** 收集同 flow 报告（当前报告 + outDir 内同 flow 的其它 smoke-report JSON，按 mtime 旧→新）。 */
function collectFlowReports(report: ReportLike, { outDir }: WriteRunReportHtmlOptions): ReportLike[] {
  const flow = typeof report.flow === 'string' ? report.flow : ''
  const currentBase = report.reportName || report.flow || 'smoke'
  const items: Array<{ report: ReportLike; mtimeMs: number }> = []
  if (flow) {
    let names: string[] = []
    try { names = fs.readdirSync(outDir) } catch (_err) { names = [] }
    for (const name of names) {
      if (!name.endsWith('.json')) continue
      const base = name.slice(0, -'.json'.length)
      if (base === currentBase) continue
      let mtimeMs = 0
      let parsed: ReportLike | null
      try {
        const full = path.join(outDir, name)
        const stat = fs.statSync(full)
        if (!stat.isFile()) continue
        mtimeMs = stat.mtimeMs
        parsed = JSON.parse(fs.readFileSync(full, 'utf8'))
      } catch (_err) { continue }
      if (!parsed || parsed.kind !== 'smoke-report') continue
      if (parsed.flow !== flow) continue
      items.push({ report: parsed, mtimeMs })
    }
  }
  items.sort((a, b) => a.mtimeMs - b.mtimeMs)
  if (items.length > MAX_FLOW_REPORTS - 1) items.splice(0, items.length - (MAX_FLOW_REPORTS - 1))
  items.push({ report, mtimeMs: Number.POSITIVE_INFINITY })
  return items.map((item) => item.report)
}

/**
 * 生成 / 覆盖单场景自包含 HTML 报告。
 * report.video 是相对 cwd 的路径；详情页里视频链接取相对 outDir（`<flowName>/video.webm`）。
 * 返回写入路径。
 */
function writeRunReportHtml(report: ReportLike, opts: WriteRunReportHtmlOptions): string {
  const bundles = collectFlowReports(report, opts).map((item) => ({
    report: item,
    images: loadImagesFor(item, opts.cwd),
    videoSrc: videoSrcFor(item, opts),
  }))
  const html = renderRunReportHtml(report, {
    reports: bundles,
    generatedAt: new Date().toISOString(),
    // 双产物互链（导出模板方案 V2）：full 页带「数据表」跳转
    tableHref: opts.tableHref ?? null,
  })
  // V3 R6：--report-name 覆盖报告文件基名（同 flow 多环境独立报告）；缺省沿用 flow 名
  // V2：targetName 覆盖完整文件名（姊妹完整报告 .report.full.html 用）
  const target = path.join(opts.outDir, opts.targetName || (report.reportName || report.flow || 'smoke') + '.report.html')
  fs.writeFileSync(target, html, 'utf8')
  return target
}

export { writeRunReportHtml, collectFlowReports, MAX_FLOW_REPORTS }
