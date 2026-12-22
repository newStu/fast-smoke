/**
 * 功能清单元数据（features）：读 <项目根>/scripts/flows/*.feature.json（kind: smoke-feature），
 * 把功能点 flow 映射到所属功能名，供报告列表按功能分组 / 链到功能级报告详情。
 * 纯读盘小件；dashboard CLI 与 MCP 报告页服务共用。
 */

import fs from 'node:fs'
import path from 'node:path'

export interface FeatureInfo {
  name: string
  flows: string[]
}

export interface FlowFeatureInfo {
  name: string
  href: string | null
}

/** 读 <projectRoot>/scripts/flows/*.feature.json → [{ name, flows }]（按文件名排序，坏清单跳过）。 */
function scanFeatureManifests(projectRoot: string): FeatureInfo[] {
  const dir = path.join(projectRoot, 'scripts', 'flows')
  let files: string[] = []
  try {
    files = fs.readdirSync(dir).filter((file) => file.endsWith('.feature.json')).sort()
  } catch (_err) { return [] }
  const out: FeatureInfo[] = []
  for (const file of files) {
    let data: any
    try { data = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) } catch (_err) { continue }
    if (!data || data.kind !== 'smoke-feature' || typeof data.name !== 'string' || !data.name.trim()) continue
    if (!Array.isArray(data.points)) continue
    const flows = data.points
      .map((point: any) => (point && typeof point.file === 'string' ? point.file.trim() : ''))
      .filter(Boolean)
    if (!flows.length) continue
    out.push({ name: data.name.trim(), flows })
  }
  return out
}

/**
 * flow 名 → 所属功能（同 flow 多个清单时先出现者胜）。
 * opts.hrefFor(featureName, featureHtmlFile) 提供功能报告链接（未生成报告时可返回 null）。
 */
function featureMapForProject(
  projectRoot: string,
  opts: { hrefFor?: (featureName: string, featureHtml: string) => string | null } = {},
): Map<string, FlowFeatureInfo> {
  const map = new Map<string, FlowFeatureInfo>()
  for (const feature of scanFeatureManifests(projectRoot)) {
    const htmlFile = feature.name + '.feature.html'
    const href = opts.hrefFor ? opts.hrefFor(feature.name, htmlFile) : null
    for (const flow of feature.flows) {
      if (!map.has(flow)) map.set(flow, { name: feature.name, href })
    }
  }
  return map
}

export { scanFeatureManifests, featureMapForProject }
