/**
 * frame 作用域解析的纯函数（V3 R1「iframe / 多 frame 支持」，node --test 直测）。
 * frame 值语义（契约 docs/contracts.md）：`main` = 主 frame；frame name 精确匹配；
 * frame URL 子串或 `/pattern/flags` 正则匹配；iframe 元素选择器需要 Playwright page
 * （page.$$ → contentFrame），留在 executor 胶水层，这里只做描述符匹配。
 */

import { parseUrlPattern } from './network.cjs'

/** frame 描述符：{ frame, name, url }（executor 从 page.frames() 收集）。 */
export interface FrameDescriptor {
  frame?: any
  name?: string
  url?: string
}

function normalizeFrameDescriptors(frames: unknown): FrameDescriptor[] {
  const list = Array.isArray(frames) ? frames : []
  return list.map((item: any) => ({
    frame: item && item.frame,
    name: String((item && item.name) || ''),
    url: String((item && item.url) || ''),
  }))
}

/**
 * 按 frame 值语义匹配描述符：name 精确 → URL 子串 / `/re/flags` 正则。
 * 未命中返回 null（调用方兜底按 iframe 元素选择器解析）。
 */
function matchFrameDescriptor(spec: unknown, frames: unknown): FrameDescriptor | null {
  const raw = String(spec == null ? '' : spec)
  if (!raw.trim()) return null
  const descriptors = normalizeFrameDescriptors(frames)
  for (const item of descriptors) {
    if (item.name && item.name === raw) return item
  }
  const parsed = parseUrlPattern(raw)
  if (parsed.type === 'regex') {
    let regex: RegExp
    try {
      regex = new RegExp(parsed.source, parsed.flags.replace(/[gy]/g, ''))
    } catch (_err) {
      return null
    }
    for (const item of descriptors) {
      regex.lastIndex = 0
      if (regex.test(item.url || '')) return item
    }
  } else if (parsed.type === 'substring') {
    for (const item of descriptors) {
      if ((item.url || '').includes(raw)) return item
    }
  }
  return null
}

/** 错误消息用的 frame 列表（URL 已由调用方打码）。 */
function describeFrameList(frames: unknown): string {
  const descriptors = normalizeFrameDescriptors(frames)
  if (!descriptors.length) return '(无 frame)'
  return descriptors
    .map((item) => item.name ? item.name + ' ' + (item.url || '(no url)') : (item.url || '(no url)'))
    .join(' | ')
}

/** 按 frame URL 过滤捕获的请求条目（request op 的 frame 过滤；精确相等）。 */
function filterRequestsByFrameUrl<T extends { frameUrl?: string | null }>(entries: unknown, frameUrl: string | null | undefined): T[] {
  const list = Array.isArray(entries) ? entries as T[] : []
  if (!frameUrl) return list
  return list.filter((entry) => entry && entry.frameUrl === frameUrl)
}

export {
  normalizeFrameDescriptors,
  matchFrameDescriptor,
  describeFrameList,
  filterRequestsByFrameUrl,
}
