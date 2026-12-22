#!/usr/bin/env node
/**
 * fast-smoke 接入脚手架（对外分发用，2026-12-20 加自动探测与参数）。2026-12-21 BC10 迁 TS（行为零变化）：
 *   npx smoke-init [--root <dir>] [--entry <file>]
 * 在目标项目 cwd 里一键铺最小可用接入面（全部幂等，已存在的文件跳过不覆盖）：
 *   scripts/smoke-adapter.cjs   静态站适配器样板（自动填好 ROOT / ENTRY）
 *   scripts/flows/smoke-app.json  探测到你的应用时：通用起步 flow（页面能打开 + 截图）
 *   scripts/smoke-demo/ + scripts/flows/demo.json  没探测到静态应用时：演示页 + 演示 flow（先跑绿验证工具链）
 *   package.json scripts.smoke  npm run smoke -- scripts/flows/<name>.json
 *   .gitignore += smoke-out/
 *   AI 操作规范（smoke-flow skill）：随包分发；按项目足迹自动检测落点（.claude/ → 完整 skill；
 *   AGENTS.md / .cursor/ / .github/copilot-instructions.md / GEMINI.md → 指针区块；都没有默认 .claude/）
 *
 * 探测规则（未给 --root 时）：依次找 dist / build / out / public / www / 项目根 下的 index.html，取第一个存在的。
 * 找不到 → 退回演示页模式（不耽误跑通工具链，之后可用 --root 重来或手改适配器 ROOT）。
 * 用完脚手架文件都在，demo 可删。
 */

import fs from 'node:fs'
import path from 'node:path'
import { installSkill } from './install-skill.cjs'

const CANDIDATE_DIRS = ['dist', 'build', 'out', 'public', 'www', '.']
const ENTRY_CANDIDATES = ['index.html', 'home.html', 'main.html']
const DEFAULT_ADAPTER_NAME = 'smoke-app'

function parseArgs(argv: string[]): { root: string | null; entry: string | null; forceSkill: boolean; help: boolean; error: string | null } {
  const parsed = { root: null as string | null, entry: null as string | null, forceSkill: false, help: false, error: null as string | null }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') { parsed.help = true; continue }
    if (arg === '--force-skill') { parsed.forceSkill = true; continue }
    if (arg === '--root' || arg.startsWith('--root=')) {
      parsed.root = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i]
      if (!parsed.root) parsed.error = '--root 需要一个目录'
      continue
    }
    if (arg === '--entry' || arg.startsWith('--entry=')) {
      parsed.entry = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i]
      if (!parsed.entry) parsed.error = '--entry 需要一个入口文件（如 index.html）'
      continue
    }
    parsed.error = '未知参数: ' + arg
  }
  return parsed
}

const USAGE = '用法: npx smoke-init [--root <dir>] [--entry <file>] [--force-skill]\n'
  + '  --root <dir>    你的静态页面目录（相对项目根；缺省自动探测 dist/build/out/public/www/项目根 里的 index.html）\n'
  + '  --entry <file>  入口文件（相对 --root，缺省 index.html）\n'
  + '  --force-skill   覆盖已存在的 skill 文件（默认已存在跳过；其它客户端自动写指针区块）\n'

/** 探测应用静态目录：返回 { rel: 相对 cwd 的目录（'.' 表示项目根）, entry } 或 null。 */
function detectApp(cwd: string): { rel: string; entry: string } | null {
  for (const dir of CANDIDATE_DIRS) {
    const abs = path.resolve(cwd, dir)
    for (const entry of ENTRY_CANDIDATES) {
      if (fs.existsSync(path.join(abs, entry)) && fs.statSync(path.join(abs, entry)).isFile()) {
        return { rel: dir, entry }
      }
    }
  }
  return null
}

/** 生成适配器文件内容：ROOT 表达式按 rootRel（相对项目根，'.' = 项目根）算好，不用手改。 */
function buildAdapter(rootRel: string, entry?: string | null): string {
  const rootExpr = rootRel === '.'
    ? "path.join(__dirname, '..')"
    : `path.join(__dirname, '..', ${JSON.stringify(rootRel.replace(/\\/g, '/'))})`
  const entryPath = '/' + String(entry || 'index.html').replace(/^\/+/, '')
  return `'use strict'
/**
 * 项目冒烟适配器（fast-smoke 接入样板，静态站线）：
 * 临时 http 服务托管静态目录 + headless Edge 打开入口页，返回 { page, close, baseUrl }。
 * fast-smoke 公共核零项目知识：项目知识全在这一个文件里。
 *
 * ROOT / ENTRY 已由 smoke-init 按你的项目填好（重新探测可再跑 npx smoke-init --root <dir> --entry <file>，
 * 已存在的适配器不会被覆盖——要换目录改下面两行即可）。
 * Electron / 需要起 dev server / 要登录态的应用按 README「适配器契约」改写 launch。
 */

const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { defineAdapter } = require('fast-smoke/dist/src/executor.cjs')
const { chromium } = require('fast-smoke/dist/src/executors/playwright.cjs')

const ROOT = ${rootExpr} // 托管目录：${rootRel === '.' ? '项目根' : rootRel}
const ENTRY = ${JSON.stringify(entryPath)}
const DEFAULT_VIEWPORT = { width: 1280, height: 720 }
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.wasm': 'application/wasm',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.map': 'application/json',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.mp4': 'video/mp4', '.webm': 'video/webm',
}

function handler(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1')
  const relPath = url.pathname === '/' ? ENTRY : decodeURIComponent(url.pathname)
  const file = path.join(ROOT, relPath)
  const inside = path.resolve(file) === path.resolve(ROOT) || path.resolve(file).startsWith(path.resolve(ROOT) + path.sep)
  if (!inside || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('not found: ' + relPath)
    return
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' })
  res.end(fs.readFileSync(file))
}

module.exports = defineAdapter({
  name: '${DEFAULT_ADAPTER_NAME}',

  async preflight() {
    const ok = fs.existsSync(path.join(ROOT, ENTRY))
    return [{ check: '入口页存在（' + path.join(ROOT, ENTRY) + '）', ok, hint: ok ? '' : '改适配器顶部的 ROOT / ENTRY，或 npx smoke-init --root <dir>' }]
  },

  async launch(opts = {}) {
    const flow = opts.flow || {}
    const viewport = flow.viewport && flow.viewport.width > 0 && flow.viewport.height > 0
      ? { width: flow.viewport.width, height: flow.viewport.height }
      : DEFAULT_VIEWPORT
    const server = http.createServer(handler)
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    const port = server.address().port
    let browser = null
    try {
      browser = await chromium.launch({
        channel: process.env.SMOKE_RUNNER_CHANNEL || 'msedge',
        headless: true,
      })
      const context = await browser.newContext({ viewport })
      const page = await context.newPage()
      const base = 'http://127.0.0.1:' + port
      await page.goto(base + ENTRY, { waitUntil: 'load', timeout: 15000 })
      let closed = false
      const close = async () => {
        if (closed) return
        closed = true
        try { await context.close() } catch (_err) { /* ignore */ }
        try { await browser.close() } catch (_err) { /* ignore */ }
        await new Promise((resolve) => server.close(() => resolve()))
      }
      return { page, close, baseUrl: base }
    } catch (err) {
      try { if (browser) await browser.close() } catch (_err) { /* ignore */ }
      await new Promise((resolve) => server.close(() => resolve()))
      throw err
    }
  },

  /** 单语言页面占位；有中英双语时在这里写 localStorage + reload。 */
  async castLocale() { /* 按需实现 */ },
})
`
}

/** 探测到你的应用时的起步 flow：页面能打开 + 截一张图；之后照它扩充断言。 */
const APP_FLOW = {
  kind: 'smoke-flow',
  version: 1,
  name: 'smoke-app',
  steps: [
    { op: 'assert', target: 'body', exists: true },
    { op: 'screenshot', name: 'app-home' },
  ],
}

const DEMO_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<link rel="icon" href="data:,">
<title>冒烟演示页</title>
<style>
  body { font-family: "Segoe UI", "Microsoft YaHei", sans-serif; max-width: 480px; margin: 48px auto; }
  button { font-size: 16px; padding: 8px 16px; }
  input { font-size: 16px; padding: 8px; width: 200px; }
  p { font-size: 16px; }
  b { color: #0a7d32; }
</style>
</head>
<body>
  <h1>冒烟演示页</h1>
  <p>计数：<b id="count">0</b></p>
  <button id="inc">点我加一</button>
  <p>名字：<input id="name" placeholder="输入名字"></p>
  <p>你好，<b id="greet">?</b></p>
  <script>
    var n = 0
    document.getElementById('inc').addEventListener('click', function () {
      n += 1
      document.getElementById('count').textContent = String(n)
    })
    document.getElementById('name').addEventListener('input', function (e) {
      document.getElementById('greet').textContent = e.target.value || '?'
    })
  </script>
</body>
</html>
`

const DEMO_FLOW = {
  kind: 'smoke-flow',
  version: 1,
  name: 'demo',
  steps: [
    { op: 'assert', target: 'h1', contains: '冒烟演示' },
    { op: 'click', target: 'text=点我加一' },
    { op: 'click', target: 'text=点我加一' },
    { op: 'assert', target: '#count', text: '2' },
    { op: 'input', target: '#name', value: 'smoke' },
    { op: 'assert', target: '#greet', contains: 'smoke' },
    { op: 'screenshot', name: 'demo-done' },
  ],
}

function writeIfMissing(file: string, content: string): string {
  if (fs.existsSync(file)) return '跳过（已存在）'
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content, 'utf8')
  return '已创建'
}

function main(argv: string[]): number {
  const parsed = parseArgs(argv || [])
  if (parsed.help) { process.stdout.write(USAGE); return 0 }
  if (parsed.error) { process.stderr.write('[smoke-init] ' + parsed.error + '\n' + USAGE); return 2 }

  const cwd = process.cwd()
  const report: string[] = []

  // 决定适配器指向：--root 显式 → 自动探测 → 演示页兜底
  let target: { rel: string; entry: string } | null = null
  if (parsed.root) {
    const abs = path.resolve(cwd, parsed.root)
    const entry = parsed.entry || (fs.existsSync(path.join(abs, 'index.html')) ? 'index.html' : null)
    if (!entry) {
      process.stderr.write('[smoke-init] --root 目录下找不到入口文件（缺省 index.html，可用 --entry 指定）\n')
      return 1
    }
    target = { rel: path.relative(cwd, abs) || '.', entry }
  } else {
    target = detectApp(cwd)
  }

  if (target) {
    report.push('scripts/smoke-adapter.cjs: ' + writeIfMissing(path.join(cwd, 'scripts', 'smoke-adapter.cjs'), buildAdapter(target.rel, target.entry)))
    report.push('scripts/flows/smoke-app.json: ' + writeIfMissing(path.join(cwd, 'scripts', 'flows', 'smoke-app.json'), JSON.stringify(APP_FLOW, null, 2) + '\n'))
    report.push(`探测到静态应用：${target.rel === '.' ? '项目根' : target.rel}/${target.entry} → 已写入适配器（ROOT/ENTRY 不用手改）`)
  } else {
    report.push('scripts/smoke-adapter.cjs: ' + writeIfMissing(path.join(cwd, 'scripts', 'smoke-adapter.cjs'), buildAdapter('scripts/smoke-demo', 'index.html')))
    report.push('scripts/smoke-demo/index.html: ' + writeIfMissing(path.join(cwd, 'scripts', 'smoke-demo', 'index.html'), DEMO_HTML))
    report.push('scripts/flows/demo.json: ' + writeIfMissing(path.join(cwd, 'scripts', 'flows', 'demo.json'), JSON.stringify(DEMO_FLOW, null, 2) + '\n'))
    report.push('未探测到静态应用入口（dist/build/out/public/www 或项目根 index.html）→ 用演示页兜底；之后可用 npx smoke-init --root <dir> 重扫')
  }

  // package.json：有就补 smoke 脚本，没有就建最小壳
  const pkgPath = path.join(cwd, 'package.json')
  let pkg: any = null
  if (fs.existsSync(pkgPath)) {
    try {
      pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
    } catch (_err) {
      pkg = null
    }
  }
  if (pkg && typeof pkg === 'object') {
    pkg.scripts = pkg.scripts || {}
    if (!pkg.scripts.smoke) {
      pkg.scripts.smoke = 'smoke-run --adapter scripts/smoke-adapter.cjs'
      fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8')
      report.push('package.json: 已加 scripts.smoke')
    } else {
      report.push('package.json: scripts.smoke 已存在，跳过')
    }
  } else {
    pkg = {
      name: path.basename(cwd),
      private: true,
      scripts: { smoke: 'smoke-run --adapter scripts/smoke-adapter.cjs' },
    }
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8')
    report.push('package.json: 已创建（含 scripts.smoke）')
  }

  // .gitignore：smoke-out/ 不入库
  const gitignorePath = path.join(cwd, '.gitignore')
  let gitignore = ''
  try { gitignore = fs.readFileSync(gitignorePath, 'utf8') } catch (_err) { /* 没有 */ }
  if (!/^smoke-out\/?$/m.test(gitignore)) {
    fs.writeFileSync(gitignorePath, (gitignore && !gitignore.endsWith('\n') ? gitignore + '\n' : gitignore)
      + 'smoke-out/\n', 'utf8')
    report.push('.gitignore: 已加 smoke-out/')
  } else {
    report.push('.gitignore: smoke-out/ 已存在，跳过')
  }

  // AI 操作规范（smoke-flow skill）：随包发布；按项目足迹自动检测落点（Claude Code 装完整 skill，其它客户端写指针区块）
  const skillRes = installSkill(cwd, { force: parsed.forceSkill })
  if (!skillRes.ok) {
    report.push('smoke-flow skill: 安装失败（' + skillRes.error + '）')
  } else {
    const how = skillRes.detected.length ? '检测到 ' + skillRes.detected.join(', ') : '未检测到客户端足迹，默认 Claude Code'
    report.push('AI 操作规范（' + how + '）：')
    for (const result of skillRes.results) {
      const kindLabel = result.kind === 'skill' ? '完整 skill' : '指针区块'
      if (result.status === 'installed') report.push(result.rel + ': 已安装（' + kindLabel + '）')
      else if (result.status === 'updated') report.push(result.rel + ': 已更新（' + kindLabel + '）')
      else if (result.status === 'unchanged') report.push(result.rel + ': 已是最新（' + kindLabel + '）')
      else report.push(result.rel + ': 跳过（已存在；更新用 --force-skill）')
    }
  }

  console.log('fast-smoke 接入脚手架（cwd: ' + cwd + '）')
  for (const line of report) console.log('  ' + line)

  // smoke-run 可达性检查：脚手架自身被 npx / node_modules 起起来时通常已装好
  const smokeRunOk = fs.existsSync(path.join(cwd, 'node_modules', 'fast-smoke', 'dist', 'bin', 'run.cjs'))
    || fs.existsSync(path.join(cwd, 'node_modules', '.bin', 'smoke-run.PS1'))
    || fs.existsSync(path.join(cwd, 'node_modules', '.bin', 'smoke-run.cmd'))
  if (!smokeRunOk) {
    console.log('\n[提示] 本项目还没装 fast-smoke：npm install -D fast-smoke')
  }

  const flowName = target ? 'smoke-app' : 'demo'
  console.log([
    '',
    '下一步：',
    `  1. npm run smoke -- scripts/flows/${flowName}.json      # 应 PASS exit=0`,
    '  2. 报告看 smoke-out/' + flowName + '.report.html（加 --report）；失败先看退出码：',
    '     0 pass / 1 功能失败或校验失败 / 2 环境起不来（报告 envChecks[] 就是待修清单）',
    target
      ? '  3. 照 scripts/flows/smoke-app.json 写真 flow（把 assert 换成你的选择器；ops 速查见 node_modules/fast-smoke/README.md「快速上手」）'
      : '  3. 接你自己的应用：npx smoke-init --root <你的静态目录> 重扫（已存在的适配器不覆盖，可手改其 ROOT / ENTRY）',
    '  4. 写完先 --dry-run 秒级验选择器，验收 --repeat 3；细节见 README.md',
  ].join('\n'))
  return 0
}

if (require.main === module) process.exitCode = main(process.argv.slice(2))

export { parseArgs, detectApp, buildAdapter, writeIfMissing }
