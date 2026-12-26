#!/usr/bin/env node
/**
 * 功能级冒烟报告聚合器（P6）。2026-12-21 BC10 迁 TS（行为零变化）；V5 F1 聚合核下沉
 * src/lib/featureAggregate.cjs（run 收尾自动聚合共用同一份），本 CLI 保持「全齐严格」语义：
 *   node node_modules/fast-smoke/bin/feature.cjs <feature.json> [--out <dir>]
 * cwd = 项目根；<feature.json> = scripts/flows/<slug>/<slug>.feature.json（V2 需求子目录）
 * 或 scripts/flows/<name>.feature.json（V1 兼容）。
 * 逐功能点读报告（V2 <outDir>/<g>/<file>/<file>.json → V1/V0 回退只读；缺则列出并退出 1）
 * → 补产各点详情 HTML → 产功能报告 <outDir>/<slug>/<slug>.feature.html（V2；V1 兼容 <outDir>/<功能名>/）。
 * 退出码：0 成功 / 1 清单或报告缺失 / 2 用法错误。
 */

import path from 'node:path'
import { aggregateFeature } from '../src/lib/featureAggregate.cjs'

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
      '先逐 flow 跑冒烟（可带 --report --video），再跑本聚合器出功能报告；\n' +
      '带 --report 跑清单内 flow 时 run 收尾会自动更新功能报告，本命令用于手动全量聚合与交付校验（缺任一点报告即退出 1）。\n')
    return 0
  }
  const cwd = process.cwd()
  const res = aggregateFeature({ cwd, manifestPath: parsed.manifest, outDir: parsed.out || undefined })
  if (!res.ok) {
    process.stderr.write('[smoke-feature] ' + res.error + '\n')
    return res.exitCode
  }
  process.stderr.write('[smoke-feature] ' + res.featureName + ' 功能报告 → ' +
    path.relative(cwd, res.target).split(path.sep).join('/') + '（功能点 ' + res.aggregated.length + '）\n')
  return 0
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2))
}

export { parseArgs, main }
