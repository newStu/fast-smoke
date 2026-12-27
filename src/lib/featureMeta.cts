/**
 * 功能清单元数据（features）：读 <项目根>/scripts/flows/*.feature.json（V1，flows 根目录）
 * 与 <项目根>/scripts/flows/<需求slug>/*.feature.json（V2，需求子目录；kind: smoke-feature），
 * 把功能点 flow 映射到所属功能名，供报告列表按功能分组 / 链到功能级报告详情。
 * V2 清单的功能点键为两段式 `<组名>/<flow名>`（与报告列表的 flow 名同形）。
 * 纯读盘小件；dashboard CLI 与 MCP 报告页服务共用。
 */

import fs from 'node:fs'
import path from 'node:path'

export interface FeatureInfo {
  name: string // 功能名（清单 name 字段，报告标题用）
  slug: string // 清单文件基名（V2 = 需求目录名）
  group: string | null // V2 需求组名（= slug）；V1 根目录清单为 null
  flows: string[] // 功能点键：V2 `<组名>/<flow>`；V1 `<flow>`
}

export interface FlowFeatureInfo {
  name: string
  id?: string
  href: string | null
}

/** 递归读 flows 目录（根 + 一层需求子目录）下的 *.feature.json 清单（坏清单跳过）。 */
function scanFeatureManifests(projectRoot: string): FeatureInfo[] {
  const dir = path.join(projectRoot, 'scripts', 'flows')
  const out: FeatureInfo[] = []
  const scanLevel = (levelDir: string, group: string | null): void => {
    let files: string[] = []
    try {
      files = fs.readdirSync(levelDir).filter((file) => file.endsWith('.feature.json')).sort()
    } catch (_err) { return }
    for (const file of files) {
      let data: any
      try { data = JSON.parse(fs.readFileSync(path.join(levelDir, file), 'utf8')) } catch (_err) { continue }
      if (!data || data.kind !== 'smoke-feature' || typeof data.name !== 'string' || !data.name.trim()) continue
      if (!Array.isArray(data.points)) continue
      const slug = file.slice(0, -'.feature.json'.length)
      const prefix = group ? group + '/' : ''
      const flows = data.points
        .map((point: any) => (point && typeof point.file === 'string' ? point.file.trim() : ''))
        .filter(Boolean)
        .map((file: string) => (file.includes('/') ? file : prefix + file))
      if (!flows.length) continue
      out.push({ name: data.name.trim(), slug, group, flows })
    }
  }
  scanLevel(dir, null)
  let entries: fs.Dirent[] = []
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch (_err) { return out }
  for (const entry of entries) {
    if (entry.isDirectory()) scanLevel(path.join(dir, entry.name), entry.name)
  }
  return out
}

/** V2 功能报告文件（<outDir>/<slug>/<slug>.feature.html）；V1 兼容按功能名（<outDir>/<name>/<name>.feature.html）。 */
function featureHtmlFileOf(feature: FeatureInfo): string {
  return feature.group ? feature.group + '/' + feature.slug + '.feature.html' : feature.name + '.feature.html'
}

/**
 * 功能点键 → 所属功能（同 flow 多个清单时先出现者胜）。
 * opts.hrefFor(feature, htmlFile) 提供功能报告链接（htmlFile 为 smoke-out 内相对 POSIX 路径；
 * 未生成报告时可返回 null）。
 */
function featureMapForProject(
  projectRoot: string,
  opts: { hrefFor?: (feature: FeatureInfo, htmlFile: string) => string | null } = {},
): Map<string, FlowFeatureInfo> {
  const map = new Map<string, FlowFeatureInfo>()
  for (const feature of scanFeatureManifests(projectRoot)) {
    const htmlFile = featureHtmlFileOf(feature)
    const href = opts.hrefFor ? opts.hrefFor(feature, htmlFile) : null
    for (const flow of feature.flows) {
      if (!map.has(flow)) map.set(flow, { name: feature.name, id: feature.group ? feature.group + '/' + feature.slug : feature.slug, href })
    }
  }
  return map
}

export { scanFeatureManifests, featureMapForProject, featureHtmlFileOf }
