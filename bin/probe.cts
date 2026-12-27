#!/usr/bin/env node
/**
 * 场景探测 CLI（场景探测方案 F1）：headless 起浏览器扫一个 URL，产出可测场景清单。
 *   npx smoke-probe --url <url> [--out <dir>] [--skip-preflight] [--timeout <ms>] [--settle <ms>] [--header "K: V"]
 * 产物：<out>/probe/<host>-<slug>.probe.json（场景清单；F2 物化后另有同名 .steps.json 节点库）。
 * 退出码：0 成功 / 2 环境问题（不可达 / 页面加载失败）/ 1 用法错误。
 */

import { errorMessageOf } from '../src/errors.cjs'
import fs from 'node:fs'
import path from 'node:path'
import { runProbe } from '../src/probe/runProbe.cjs'
import { parseHeaderPair } from '../src/lib/headers.cjs'

const USAGE = [
  '用法: node bin/probe.cjs --url <url> [--out <目录>] [--skip-preflight] [--timeout <ms>] [--settle <ms>] [--header "K: V"] [--probe-expand] [--probe-setup <json>]',
  '  --url <url>            要探测的页面地址（带协议的绝对 URL）',
  '  --out <目录>           产物输出根目录（缺省 ./smoke-out；产物固定在其下 probe/ 子目录）',
  '  --skip-preflight       跳过可达性预检（页面确定在线时用）',
  '  --timeout <ms>         页面加载超时（缺省 30000）',
  '  --settle <ms>          load 后额外静默等待（缺省 500；SPA 晚挂控件给余量）',
  '  --header "K: V"        注入 context 级请求头（可多次；登录态场景）',
  '  --probe-expand         安全探索模式：轻量点击非破坏性 Tab / 折叠面板，合并展开态证据',
  '  --probe-setup <json>   前置步骤文件（含 steps 或 setup 数组的 JSON），探测前先执行（如打开弹窗）',
  '  --help                 显示本帮助',
  '',
  '产物：<out>/probe/<host>-<slug>.probe.json —— 每条模式带置信度（high/medium/low）、匹配选择器与挂的配方 id；',
  '探测结论是建议不是事实，选择器最终以 flow --dry-run 验证为准（probe 只读、不点击不导航）。',
].join('\n')

function parseArgs(argv: string[]): any {
  const parsed: any = {
    url: null,
    out: null,
    skipPreflight: false,
    timeoutMs: undefined,
    settleMs: undefined,
    headers: [] as Array<{ name: string, value: string }>,
    expand: false,
    setupFile: null as string | null,
    help: false,
  }
  const args = argv.slice()
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--help' || arg === '-h') { parsed.help = true; continue }
    if (arg === '--skip-preflight') { parsed.skipPreflight = true; continue }
    if (arg === '--probe-expand') { parsed.expand = true; continue }
    const withValue = (name: string): string | undefined => {
      if (arg === name || arg.startsWith(name + '=')) {
        return arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]
      }
      return undefined
    }
    let value = withValue('--url')
    if (value !== undefined) { parsed.url = value; continue }
    value = withValue('--out')
    if (value !== undefined) { parsed.out = value; continue }
    value = withValue('--timeout')
    if (value !== undefined) {
      const ms = Number(value)
      if (!value || !Number.isFinite(ms) || ms <= 0) return { error: '--timeout 需要 >0 的毫秒数' }
      parsed.timeoutMs = ms
      continue
    }
    value = withValue('--settle')
    if (value !== undefined) {
      const ms = Number(value)
      if (!value || !Number.isFinite(ms) || ms < 0) return { error: '--settle 需要 ≥0 的毫秒数' }
      parsed.settleMs = ms
      continue
    }
    value = withValue('--header')
    if (value !== undefined) {
      if (!value) return { error: '--header 需要 "名字: 值" 形式' }
      const pair = parseHeaderPair(value)
      if (!pair.ok) return { error: pair.error }
      parsed.headers.push(pair.header)
      continue
    }
    value = withValue('--probe-setup')
    if (value !== undefined) {
      if (!value) return { error: '--probe-setup 需要 JSON 文件路径' }
      parsed.setupFile = value
      continue
    }
    if (arg.startsWith('-')) return { error: '未知参数: ' + arg }
    return { error: '多余的位置参数: ' + arg + '（页面地址用 --url 传）' }
  }
  if (parsed.help) return parsed
  if (!parsed.url) return { error: '缺少 --url <url>' }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(parsed.url)) return { error: '--url 必须是带协议的绝对 URL: ' + parsed.url }
  return parsed
}

async function main(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv)
  if (parsed.error) {
    process.stderr.write('[smoke-probe] ' + parsed.error + '\n')
    return 1
  }
  if (parsed.help) {
    process.stdout.write(USAGE + '\n')
    return 0
  }
  // SMOKE_PROBE_SKIP_PREFLIGHT=1 测试逃生口（与 runFlow 的 skip-preflight 同语义；CLI --skip-preflight 同样生效）
  const skipPreflight = parsed.skipPreflight || process.env.SMOKE_PROBE_SKIP_PREFLIGHT === '1'
  const extraHeaders: Record<string, string> = {}
  for (const header of parsed.headers as Array<{ name: string, value: string }>) extraHeaders[header.name] = header.value
  let setupSteps: any[] | undefined
  if (parsed.setupFile) {
    const abs = path.isAbsolute(parsed.setupFile) ? parsed.setupFile : path.resolve(process.cwd(), parsed.setupFile)
    try {
      const raw = JSON.parse(fs.readFileSync(abs, 'utf8'))
      setupSteps = Array.isArray(raw) ? raw : (Array.isArray(raw.steps) ? raw.steps : (Array.isArray(raw.setup) ? raw.setup : undefined))
      if (!setupSteps || !setupSteps.length) {
        process.stderr.write('[smoke-probe] --probe-setup 文件缺少非空 steps 数组: ' + parsed.setupFile + '\n')
        return 1
      }
    } catch (err: unknown) {
      process.stderr.write('[smoke-probe] 读取 --probe-setup 失败: ' + errorMessageOf(err) + '\n')
      return 1
    }
  }
  const result = await runProbe({
    url: parsed.url,
    cwd: process.cwd(),
    outDir: parsed.out || undefined,
    skipPreflight,
    timeoutMs: parsed.timeoutMs,
    settleMs: parsed.settleMs,
    extraHeaders: Object.keys(extraHeaders).length ? extraHeaders : undefined,
    expand: parsed.expand === true,
    setupSteps,
  })
  if (!result.ok) {
    process.stderr.write('[smoke-probe] ' + (result.message || 'probe 失败') + '\n')
    return result.errorKind === 'env' ? 2 : 1
  }
  process.stdout.write('[smoke-probe] ' + result.url + '「' + (result.title || '') + '」\n')
  for (const line of result.summaryLines || []) process.stdout.write('  ' + line + '\n')
  const rel = path.relative(process.cwd(), result.probePath || '').split(path.sep).join('/')
  const stepsRel = path.relative(process.cwd(), result.stepsPath || '').split(path.sep).join('/')
  process.stdout.write('[smoke-probe] 场景清单: ' + rel + '\n')
  process.stdout.write('[smoke-probe] 节点库: ' + stepsRel + '（flow 写 use 序列组合，--steps 显式引用）\n')
  process.stdout.write('[smoke-probe] 下一步：读 probe.json 的 nodes 索引挑节点 → 写 flow → --dry-run 验选择器 → batch（AI 链路见 smoke-case skill）\n')
  return 0
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code }).catch((err: any) => {
    process.stderr.write('[smoke-probe] 未捕获错误: ' + (err && err.stack ? err.stack : String(err)) + '\n')
    process.exitCode = 1
  })
}

export { parseArgs, main }
