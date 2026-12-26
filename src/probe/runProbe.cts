/**
 * 场景探测 probe —— 编排（场景探测方案 F1）：起浏览器 → goto → 等 load + 网络静默 → 页内收集证据 →
 * Node 侧归类（patterns 纯函数）→ CSS 候选唯一性回查 → 产物落盘。
 *
 * 产物（只读区 smoke-out/probe/，无 flow 语义）：
 * - `<base>.probe.json`：kind 'smoke-probe'，模式 / 置信度 / 匹配明细 + 挂的配方 id（F2 物化后补 steps 库产物）；
 * - stdout 人读列表（CLI 直接看）。
 *
 * probe 是**旁路能力**：不进 runFlow、不改引擎与判定语义；失败分类沿用三态口径——环境问题
 * （不可达 / 页面加载失败）exit 2，用法错误 exit 1。
 */

import fs from 'node:fs'
import path from 'node:path'
import { chromium } from '../executors/playwright.cjs'
import { probeWithRetry } from '../lib/preflight.cjs'
import { collectDomEvidence, type ProbeEvidence } from './domEvidence.cjs'
import { classifyProbeEvidence, type ProbePattern } from './patterns.cjs'
import { probeArtifactBaseName } from './probeName.cjs'
import { materializeProbeRecipes } from '../recipes/materialize.cjs'

export interface RunProbeOptions {
  url: string
  cwd?: string
  /** 产物输出根目录（缺省 <cwd>/smoke-out；产物固定在其下 probe/ 子目录） */
  outDir?: string
  /** 跳过可达性预检（测试逃生口 SMOKE_PROBE_SKIP_PREFLIGHT 同款语义） */
  skipPreflight?: boolean
  /** goto 超时毫秒（缺省 30000） */
  timeoutMs?: number
  /** 页面加载后额外静默等待毫秒（缺省 500；SPA 晚挂控件给一点余量） */
  settleMs?: number
  /** 注入 context 级请求头（登录态场景） */
  extraHeaders?: Record<string, string>
  /** 测试注入：覆盖浏览器实例来源（不传则自起 headless Edge） */
  browser?: any
  /** 测试注入：预检实现替换（CLI 用真预检） */
  probeReachableFn?: (url: string) => Promise<{ ok: boolean, hint?: string }>
}

export interface ProbeRunResult {
  ok: boolean
  /** 'env' = 环境问题（不可达 / 加载失败，exit 2）；'usage' = 用法错误（exit 1） */
  errorKind?: 'env' | 'usage'
  message?: string
  probePath?: string
  baseName?: string
  /** 物化节点库路径（<base>.steps.json，flow --steps 直接引用） */
  stepsPath?: string
  url?: string
  title?: string
  patterns?: ProbePattern[]
  /** 各模式命中数汇总（stdout 人读行） */
  summaryLines?: string[]
}

/** CSS 候选唯一性页内回查：一次 evaluate 数全部候选的 querySelectorAll 数（text= 语义不在页内验，Node 侧按同文计数）。 */
function collectCssCandidates(patterns: ProbePattern[]): string[] {
  const seen = new Set<string>()
  for (const pattern of patterns) {
    for (const match of pattern.matches) {
      if (match.kind !== 'text' && match.kind !== 'nth') seen.add(match.selector)
    }
  }
  return Array.from(seen)
}

async function countCssMatches(page: any, selectors: string[]): Promise<Record<string, number>> {
  if (!selectors.length) return {}
  const counts = await page.evaluate((list: string[]) => {
    const out: Record<string, number> = {}
    for (const selector of list) {
      try {
        out[selector] = document.querySelectorAll(selector).length
      } catch (_err) {
        out[selector] = -1
      }
    }
    return out
  }, selectors)
  return counts
}

async function runProbe(options: RunProbeOptions): Promise<ProbeRunResult> {
  const cwd = options.cwd || process.cwd()
  const outRoot = options.outDir ? path.resolve(cwd, options.outDir) : path.join(cwd, 'smoke-out')
  const nameCheck = probeArtifactBaseName(options.url)
  if (!nameCheck.ok) return { ok: false, errorKind: 'usage', message: nameCheck.error }
  const baseName = nameCheck.name

  // 可达性预检（远程线同款；测试逃生口跳过）
  if (!options.skipPreflight) {
    const check = options.probeReachableFn
      ? await options.probeReachableFn(options.url)
      : await probeWithRetry((url, init) => fetch(url, init), options.url, {})
    if (!check.ok) {
      return { ok: false, errorKind: 'env', message: 'probe 预检未通过（页面不可达）: ' + (check.hint || options.url) }
    }
  }

  const timeoutMs = options.timeoutMs === undefined ? 30000 : Number(options.timeoutMs)
  const settleMs = options.settleMs === undefined ? 500 : Number(options.settleMs)
  let browser: any = options.browser || null
  let ownsBrowser = !options.browser
  let page: any = null
  try {
    if (!browser) {
      browser = await chromium.launch({
        channel: process.env.SMOKE_RUNNER_CHANNEL || 'msedge',
        headless: true,
      })
    }
    const contextOptions: any = { viewport: { width: 1440, height: 900 } }
    if (options.extraHeaders && Object.keys(options.extraHeaders).length) {
      contextOptions.extraHTTPHeaders = options.extraHeaders
    }
    const context = await browser.newContext(contextOptions)
    page = await context.newPage()
    try {
      await page.goto(options.url, { waitUntil: 'load', timeout: timeoutMs })
    } catch (err: any) {
      try { await context.close() } catch (_err) { /* ignore */ }
      return { ok: false, errorKind: 'env', message: 'probe 页面加载失败: ' + (err && err.message ? err.message : String(err)) }
    }
    // 网络静默尽力等待（SPA 晚挂接口）；不失败探测——超时按已加载内容继续
    try { await page.waitForLoadState('networkidle', { timeout: 5000 }) } catch (_err) { /* ignore */ }
    if (settleMs > 0) await page.waitForTimeout(settleMs)

    const evidence: ProbeEvidence = await page.evaluate(collectDomEvidence)
    const patterns = classifyProbeEvidence(evidence)
    // CSS 候选唯一性回查（页内 querySelectorAll 计数），回填后重归类一次拿到带唯一性验证的最终选择器
    const cssCounts = await countCssMatches(page, collectCssCandidates(patterns))
    const finalPatterns = classifyProbeEvidence(evidence, cssCounts)
    try { await context.close() } catch (_err) { /* ignore */ }

    const probeDir = path.join(outRoot, 'probe')
    fs.mkdirSync(probeDir, { recursive: true })
    // F2 物化：配方骨架 × 探测证据 → 节点库（真实 selector 已代入）+ 节点索引（进 probe.json，AI 只读索引）
    const materialized = materializeProbeRecipes(finalPatterns)
    const stepsPath = path.join(probeDir, baseName + '.steps.json')
    fs.writeFileSync(stepsPath, JSON.stringify(materialized.library, null, 2) + '\n', 'utf8')
    const probePath = path.join(probeDir, baseName + '.probe.json')
    const artifact = {
      kind: 'smoke-probe',
      version: 1,
      url: evidence.url,
      title: evidence.title,
      probedAt: new Date().toISOString(),
      patterns: finalPatterns,
      stepsLibrary: baseName + '.steps.json',
      nodes: materialized.nodes,
    }
    fs.writeFileSync(probePath, JSON.stringify(artifact, null, 2) + '\n', 'utf8')

    const summaryLines = finalPatterns.map((pattern) => {
      const countNote = pattern.matches.length
        ? '（' + pattern.matches.length + ' 处匹配' + (pattern.matches.length >= 8 ? '+' : '') + '）'
        : ''
      return pattern.confidence + '  ' + pattern.id + countNote + '  配方: ' + pattern.recipes.join(', ')
    })
    return {
      ok: true,
      probePath,
      stepsPath,
      baseName,
      url: evidence.url,
      title: evidence.title,
      patterns: finalPatterns,
      summaryLines,
    }
  } catch (err: any) {
    return { ok: false, errorKind: 'env', message: 'probe 运行失败: ' + (err && err.message ? err.message : String(err)) }
  } finally {
    if (page) { try { await page.close() } catch (_err) { /* ignore */ } }
    if (ownsBrowser && browser) { try { await browser.close() } catch (_err) { /* ignore */ } }
  }
}

export { runProbe }
