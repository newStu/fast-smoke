#!/usr/bin/env node
'use strict'
/**
 * smoke-runner CLI：
 *   node node_modules/smoke-runner/bin/run.cjs (--adapter <adapter.cjs>|--url <baseUrl>) <flow.json> [--keep] [--repeat N]
 * 事件流 JSONL 写 stdout；摘要写 stderr。退出码：pass 0 / 功能失败 1 / 环境起不来 2。
 * 远程线（V2）：没写 --adapter 时 --url / flow.baseUrl 任一存在即用内置远程适配器直连测试环境（零项目文件）。
 */

const fs = require('node:fs')
const path = require('node:path')
const { isAdapterShape } = require('../src/executor.cjs')
const { runFlow } = require('../src/engine.cjs')
const { createRemoteAdapter } = require('../src/remoteAdapter.cjs')
const { FlowValidationError } = require('../src/errors.cjs')
const { formatValidationErrors } = require('../src/flowSchema.cjs')

const URL_RE = /^[a-z][a-z0-9+.-]*:\/\//i

const USAGE = [
  '用法: node bin/run.cjs (--adapter <adapter.cjs>|--url <baseUrl>) <flow.json> [--keep] [--repeat N] [--dry-run|--live] [--control-port N] [--trace] [--video] [--report]',
  '  --adapter <path>       项目适配器（defineAdapter 的导出）',
  '  --url <baseUrl>        远程线：直连测试环境（不写 --adapter 时也可用 flow.baseUrl）',
  '                         --url 与 flow.baseUrl 同时存在时 --url 胜出（换环境跑同一个 flow）',
  '  --keep                 跑完保留浏览器 / Electron 进程供人工排查',
  '  --storage-state <file> 注入已有登录态（Playwright storageState JSON；远程线 / 浏览器线）',
  '  --save-state <file>    跑完把当前登录态存成 storageState JSON（人工登录 / 登录 flow 后复用）',
  '  --repeat <N>           连跑 N 遍（每遍完整重启环境，只比结论；live 不支持）',
  '  --dry-run              只找不点：选择器校验 + 0 matches 三分判据（pending / suspect）',
  '  --live                 交互模式：起本机回环控制通道（127.0.0.1 + x-smoke-token 头）',
  '  --control-port <N>     live 控制端口（缺省 39800 起后扫；0 = 随机）',
  '  --trace                用 Playwright tracing 产 smoke-out/<name>/trace.zip',
  '  --video                用 Playwright recordVideo 产 smoke-out/<name>/video.webm（仅浏览器线适配器；Electron 线忽略）',
  '  --report               跑完产自包含 HTML 报告 smoke-out/<name>.report.html（截图内嵌、点图放大）',
  '  --help                 显示本帮助',
].join('\n')

function parseArgs(argv) {
  const parsed = {
    adapter: null,
    url: null,
    storageState: null,
    saveState: null,
    flow: null,
    keep: false,
    repeat: 1,
    dryRun: false,
    live: false,
    trace: false,
    video: false,
    report: false,
    controlPort: undefined,
    help: false,
  }
  const args = argv.slice()
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--help' || arg === '-h') { parsed.help = true; continue }
    if (arg === '--keep') { parsed.keep = true; continue }
    if (arg === '--dry-run') { parsed.dryRun = true; continue }
    if (arg === '--live') { parsed.live = true; continue }
    if (arg === '--trace') { parsed.trace = true; continue }
    if (arg === '--video') { parsed.video = true; continue }
    if (arg === '--report') { parsed.report = true; continue }
    if (arg === '--control-port' || arg.startsWith('--control-port=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]
      const port = Number(value)
      if (value === undefined || value === '' || !Number.isInteger(port) || port < 0 || port > 65535) {
        return { error: '--control-port 需要 0–65535 的整数（0 = 随机端口）' }
      }
      parsed.controlPort = port
      continue
    }
    if (arg === '--adapter' || arg.startsWith('--adapter=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]
      if (!value) return { error: '--adapter 需要一个适配器路径' }
      parsed.adapter = value
      continue
    }
    if (arg === '--url' || arg.startsWith('--url=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]
      if (!value) return { error: '--url 需要一个带协议的绝对 URL（如 https://test-env.example.com）' }
      if (!URL_RE.test(value)) return { error: '--url 必须是带协议的绝对 URL: ' + value }
      parsed.url = value
      continue
    }
    if (arg === '--storage-state' || arg.startsWith('--storage-state=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]
      if (!value) return { error: '--storage-state 需要一个 JSON 文件路径' }
      parsed.storageState = value
      continue
    }
    if (arg === '--save-state' || arg.startsWith('--save-state=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]
      if (!value) return { error: '--save-state 需要一个 JSON 文件路径' }
      parsed.saveState = value
      continue
    }
    if (arg === '--repeat' || arg.startsWith('--repeat=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]
      const count = Number(value)
      if (!Number.isInteger(count) || count < 1) return { error: '--repeat 需要 ≥1 的整数' }
      parsed.repeat = count
      continue
    }
    if (arg.startsWith('-')) return { error: '未知参数: ' + arg }
    if (parsed.flow) return { error: '多余的参数: ' + arg }
    parsed.flow = arg
  }
  if (parsed.help) return parsed
  if (parsed.dryRun && parsed.live) return { error: '--dry-run 与 --live 不能同时使用' }
  if (parsed.live && parsed.repeat > 1) return { error: '--live 不支持 --repeat（live 为交互会话）' }
  if (parsed.controlPort !== undefined && !parsed.live) return { error: '--control-port 只能与 --live 一起用' }
  if (parsed.adapter && parsed.url) return { error: '--adapter 与 --url 不能同时使用（项目适配器与远程线二选一）' }
  // 缺 --adapter / --url 不在语法层报错：远程线可从 flow.baseUrl 回退，决策在 main 里读到 flow 之后做。
  if (!parsed.flow) return { error: '缺少 <flow.json>' }
  return parsed
}

function loadAdapter(adapterPath) {
  let mod
  try {
    mod = require(adapterPath)
  } catch (err) {
    throw new Error('加载适配器失败: ' + (err && err.message ? err.message : String(err)))
  }
  const candidate = mod && typeof mod.launch === 'function' ? mod : (mod && mod.default)
  if (!isAdapterShape(candidate)) {
    throw new Error('适配器模块必须导出 defineAdapter(...) 的返回值（需要 name 与 launch）')
  }
  return candidate
}

async function main(argv) {
  const parsed = parseArgs(argv)
  if (parsed.error) {
    process.stderr.write('[smoke-run] ' + parsed.error + '\n')
    return 1
  }
  if (parsed.help) {
    process.stdout.write(USAGE + '\n')
    return 0
  }
  const cwd = process.cwd()
  const flowPath = path.resolve(cwd, parsed.flow)
  let flow
  try {
    flow = JSON.parse(fs.readFileSync(flowPath, 'utf8'))
  } catch (err) {
    process.stderr.write('[smoke-run] 读取 flow 失败 (' + parsed.flow + '): ' + (err && err.message ? err.message : String(err)) + '\n')
    return 1
  }
  // 适配器选择：--adapter 项目线优先；否则远程线（--url > flow.baseUrl 回退），两者皆无才报用法错。
  let adapter
  try {
    if (parsed.adapter) {
      adapter = loadAdapter(path.resolve(cwd, parsed.adapter))
    } else {
      const remoteBase = parsed.url || flow.baseUrl
      if (!remoteBase) {
        process.stderr.write('[smoke-run] 远程线需要 --url <baseUrl> 或在 flow 里写 baseUrl（项目适配器线用 --adapter）\n')
        return 1
      }
      if (parsed.url && flow.baseUrl && flow.baseUrl !== parsed.url) {
        process.stderr.write('[smoke-run] --url 覆盖 flow.baseUrl: ' + flow.baseUrl + ' → ' + parsed.url + '\n')
      }
      if (parsed.url) flow.baseUrl = parsed.url
      adapter = createRemoteAdapter({ baseUrl: remoteBase })
    }
  } catch (err) {
    process.stderr.write('[smoke-run] ' + (err && err.message ? err.message : String(err)) + '\n')
    return 1
  }
  let result
  const mode = parsed.live ? 'live' : (parsed.dryRun ? 'dry-run' : 'batch')
  try {
    result = await runFlow(flow, {
      adapter,
      cwd,
      keep: parsed.keep,
      repeat: parsed.repeat,
      mode,
      trace: parsed.trace,
      video: parsed.video,
      storageState: parsed.storageState ? path.resolve(cwd, parsed.storageState) : undefined,
      saveState: parsed.saveState ? path.resolve(cwd, parsed.saveState) : undefined,
      reportHtml: parsed.report,
      controlPort: parsed.controlPort,
      onControlReady: (info) => {
        // token 只走 stderr（不进 URL query、不进报告）；后台任务读这行拿控制入口。
        process.stderr.write(
          '[smoke-run] live control ready: ' + info.url + '/command token=' + info.token
          + ' header=' + info.header + '\n',
        )
      },
    })
  } catch (err) {
    if (err instanceof FlowValidationError) {
      process.stderr.write('[smoke-run] flow 校验失败 (' + flowPath + '):\n' + formatValidationErrors(err.errors) + '\n')
      return 1
    }
    process.stderr.write('[smoke-run] 运行失败: ' + (err && err.message ? err.message : String(err)) + '\n')
    return 1
  }
  const { report, exitCode, reportPath } = result
  const verdict = report.pass ? 'PASS' : (report.env ? 'ENV-ERROR' : 'FAIL')
  process.stderr.write(
    '[smoke-run] ' + report.flow + ' ' + verdict
    + ' exit=' + exitCode
    + (report.failedStep !== null ? ' failedStep=' + report.failedStep : '')
    + ' report=' + path.relative(cwd, reportPath).split(path.sep).join('/')
    + '\n',
  )
  if (parsed.keep) {
    process.stderr.write('[smoke-run] --keep：环境进程保留中，按 Ctrl+C 结束本进程\n')
  }
  return exitCode
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code
  }).catch((err) => {
    process.stderr.write('[smoke-run] 未捕获错误: ' + (err && err.stack ? err.stack : String(err)) + '\n')
    process.exitCode = 1
  })
}

module.exports = { parseArgs, loadAdapter, main }
