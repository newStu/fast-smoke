/**
 * MCP 工具层 · 探针面（架构治理方案 F3）：smoke_probe 的 handler 实现。
 * 复用 probe 引擎（src/probe/runProbe.cts 只读探测 + 配方物化 + 三态错误分类），MCP 层只做
 * 入参校验与产物 / 索引回传，不改动探测引擎本身。AI 冷启动闭环：smoke_probe → 读 nodes[] 索引 →
 * 写 flow（use 序列）→ smoke_dry_run → smoke_run_flow。
 * 安全面：产物固定落 <cwd>/smoke-out/probe/（不暴露 outDir 入参，调用方无法越出 cwd）；
 * flow 只认 scripts/flows/ 白名单；headers 头名过 token 校验。
 */

import fs from 'node:fs'
import path from 'node:path'
import { McpToolError } from './protocol.cjs'
import { requireFlowParam, artifactAddress, pageBaseUrlOf } from './shared.cjs'
import { readHeadersObjectArg, readBoolArg } from './args.cjs'
import { HTTP_URL_RE } from '../lib/patterns.cjs'
import { wholeEnvRefName, loadEnvConfig, expandEnvRefs } from '../lib/envConfig.cjs'
import { runProbe } from '../probe/runProbe.cjs'
import type { McpToolArgs, McpCtx, McpReportState, McpArtifactAddress, McpRunStatus } from '../types/internal.cjs'
type ProbePatternLike = { id?: unknown; confidence?: unknown; recipes?: unknown; matches?: Array<{ selector?: unknown }> }

/** probe 加载超时上限（页面加载秒级；留足慢环境余量） */
const PROBE_MAX_TIMEOUT_MS = 120000

/** 解析 url 入参：http(s) 绝对 URL 或 env:<变量名>（按 cwd 环境配置解析，与远程线 --url 同语义）。 */
function resolveProbeUrl(cwd: string, value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new McpToolError('url 必须是 http(s) 绝对 URL 或 env:<变量名>')
  const text = value.trim()
  if (!HTTP_URL_RE.test(text) && !wholeEnvRefName(text)) {
    throw new McpToolError('url 必须是 http(s) 绝对 URL 或 env:<变量名>: ' + text)
  }
  if (!wholeEnvRefName(text)) return text
  const envConfig = loadEnvConfig({ cwd, env: process.env })
  if (!envConfig.ok) {
    throw new McpToolError('url 环境配置校验失败（' + text + '）：先修 smoke-env 配置再探')
  }
  const expanded = expandEnvRefs(text, envConfig.lookup)
  if (!expanded.ok || !HTTP_URL_RE.test(expanded.value)) {
    throw new McpToolError('url 的环境变量未定义或解析结果不是绝对 URL: ' + text +
      '（缺失: ' + (expanded.missing.join(', ') || '无') + '；已加载环境文件: ' + (envConfig.envFiles.join(', ') || '无') + '）')
  }
  return expanded.value
}

/** flow 起探：借已有 flow 的 baseUrl（顶层 baseUrl 字段）；只取连接信息，不执行步骤。 */
function resolveProbeUrlFromFlow(cwd: string, name: unknown): string {
  const flow = requireFlowParam(cwd, name)
  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(flow.abs, 'utf8'))
  } catch (err: unknown) {
    const e = err as { message?: string }
    throw new McpToolError('flow 不是合法 JSON: ' + flow.rel + '（' + (e && e.message ? e.message : String(err)) + '）')
  }
  const parsedFlow = (parsed ?? {}) as Record<string, unknown>
  const baseUrl = typeof parsedFlow.baseUrl === 'string' ? parsedFlow.baseUrl.trim() : ''
  if (!baseUrl) {
    throw new McpToolError('flow 没有 baseUrl，无法起探: ' + flow.rel + '（给 flow 顶层 baseUrl，或直接传 url 参数）')
  }
  return resolveProbeUrl(cwd, baseUrl)
}

/** patterns 摘要：不回传原始 DOM 证据（塞爆模型上下文），只回传模式 / 置信度 / 配方 / 匹配数与前几个选择器。 */
function summarizePatterns(patterns: unknown[]): Array<Record<string, unknown>> {
  return (Array.isArray(patterns) ? patterns : []).map((raw) => {
    const pattern = raw as ProbePatternLike
    return ({
    id: pattern.id,
    confidence: pattern.confidence,
    recipes: pattern.recipes,
    matchCount: Array.isArray(pattern.matches) ? pattern.matches.length : 0,
    selectors: (Array.isArray(pattern.matches) ? (pattern.matches as Array<{ selector?: unknown }>) : []).slice(0, 4).map((m) => m.selector),
    })
  })
}

/** 绝对路径 → cwd 内相对 POSIX（产物恒在 <cwd>/smoke-out/probe/ 下，越界不可能；防御性兜底）。 */
function toPosixRel(cwd: string, abs: string): string {
  const rel = path.relative(cwd, abs).split('\\').join('/')
  if (rel.startsWith('..')) throw new McpToolError('probe 产物越出 cwd（不应发生）: ' + abs)
  return rel
}

/**
 * smoke_probe handler：跑一次只读探测，返回精简结果与产物地址。
 * 探测失败按 errorKind 分诊：env（不可达 / 加载失败，对齐 exit 2 语义）/ usage（用法错误，exit 1）。
 */
async function probeNow(args: McpToolArgs, c: McpCtx, reportState?: McpReportState | null): Promise<Record<string, unknown>> {
  const cwd = c.cwd
  const hasUrl = args.url !== undefined && args.url !== null && args.url !== ''
  const hasFlow = args.flow !== undefined && args.flow !== null && args.flow !== ''
  if (hasUrl === hasFlow) {
    throw new McpToolError('url 与 flow 必须二选一给一个（flow 起探借它的 baseUrl）')
  }
  const url = hasUrl ? resolveProbeUrl(cwd, args.url) : resolveProbeUrlFromFlow(cwd, args.flow)

  // headers：{ 头名: 值 } → Record（复用公共头名校验；值按原样注入 context 级请求头）
  const extraHeaders: Record<string, string> = {}
  for (const header of readHeadersObjectArg(args.headers)) extraHeaders[header.name] = header.value

  let timeoutMs: number | undefined
  if (args.timeoutMs !== undefined) {
    if (typeof args.timeoutMs !== 'number' || !Number.isFinite(args.timeoutMs) || args.timeoutMs <= 0 || args.timeoutMs > PROBE_MAX_TIMEOUT_MS) {
      throw new McpToolError('timeoutMs 需要 1–' + PROBE_MAX_TIMEOUT_MS + ' 的毫秒数')
    }
    timeoutMs = args.timeoutMs
  }
  let settleMs: number | undefined
  if (args.settleMs !== undefined) {
    if (typeof args.settleMs !== 'number' || !Number.isFinite(args.settleMs) || args.settleMs < 0) {
      throw new McpToolError('settleMs 需要 ≥0 的毫秒数')
    }
    settleMs = args.settleMs
  }
  const skipPreflight = readBoolArg(args.skipPreflight, 'skipPreflight')

  // 产物固定落 <cwd>/smoke-out/probe/（outRoot 缺省语义；不暴露 outDir，杜绝越出 cwd）
  const result = await runProbe({
    url,
    cwd,
    extraHeaders: Object.keys(extraHeaders).length ? extraHeaders : undefined,
    skipPreflight,
    timeoutMs,
    settleMs,
  })
  if (!result.ok) {
    const kind = result.errorKind === 'usage' ? '用法错误' : '环境问题（对齐 exit 2）'
    throw new McpToolError('probe 失败（' + kind + '）: ' + (result.message || '未知原因'))
  }

  // 精简索引直接从产物回读（nodes 是 AI 组 flow 的唯一阅读面；probe.json 原始证据不回传）
  let nodes: Array<Record<string, unknown>> = []
  try {
    const artifact = JSON.parse(fs.readFileSync(result.probePath!, 'utf8'))
    nodes = Array.isArray(artifact.nodes) ? artifact.nodes : []
  } catch (_err) { /* 物化产物读不到时回空索引（patterns 摘要仍在） */ }

  return {
    ok: true,
    url: result.url,
    title: result.title,
    baseName: result.baseName,
    probePath: artifactAddress(cwd, toPosixRel(cwd, result.probePath!), reportState),
    stepsPath: artifactAddress(cwd, toPosixRel(cwd, result.stepsPath!), reportState),
    pageBaseUrl: pageBaseUrlOf(reportState),
    nodes,
    patterns: summarizePatterns(result.patterns || []),
    summaryLines: result.summaryLines || [],
    hint: '下一步：按 nodes[].name 组 {"use":"节点名"} 序列写 flow（参数占位看 datasets），先 smoke_dry_run 验选择器再 smoke_run_flow；步骤库已落 <stepsPath>。',
  }
}

export { probeNow }
