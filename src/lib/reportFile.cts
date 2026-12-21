/**
 * 单场景 HTML 运行报告的落盘胶水（P5b 定义、P6 上收共用）。2026-12-21 BC3 迁 TS（行为零变化）。
 * 读报告 screenshots 引用的产物 → base64 data URI → renderRunReportHtml → 写 <outDir>/<flow>.report.html。
 * engine.runFlow（--report）与 bin/feature.cjs（功能聚合补产详情）共用这一份。
 * 失败由调用方决定语义（engine 吞掉不影响结论；feature.cjs 照常收集），本模块只抛错。
 */

import fs from 'node:fs'
import path from 'node:path'
import { renderRunReportHtml } from './reportHtml.cjs'

export interface WriteRunReportHtmlOptions {
  cwd: string
  outDir: string
}

/**
 * 生成 / 覆盖单场景自包含 HTML 报告。
 * report.video 是相对 cwd 的路径；详情页里视频链接取相对 outDir（`<flowName>/video.webm`）。
 * 返回写入路径。
 */
function writeRunReportHtml(report: any, { cwd, outDir }: WriteRunReportHtmlOptions): string {
  const images: Record<string, string> = {}
  for (const rel of report.screenshots || []) {
    try {
      const abs = path.join(cwd, rel)
      if (fs.existsSync(abs)) images[rel] = 'data:image/png;base64,' + fs.readFileSync(abs).toString('base64')
    } catch (_err) { /* 单图读取失败跳过 */ }
  }
  const videoAbs = report.video ? path.join(cwd, report.video) : null
  const videoSrc = videoAbs && fs.existsSync(videoAbs)
    ? path.posix.join(report.flow || '', 'video.webm')
    : null
  const html = renderRunReportHtml(report, { images, videoSrc, generatedAt: new Date().toISOString() })
  const target = path.join(outDir, (report.flow || 'smoke') + '.report.html')
  fs.writeFileSync(target, html, 'utf8')
  return target
}

export { writeRunReportHtml }
