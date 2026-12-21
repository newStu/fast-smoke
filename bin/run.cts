#!/usr/bin/env node
/**
 * fast-smoke CLI。2026-12-21 BC10 迁 TS（行为零变化）：
 *   node node_modules/fast-smoke/bin/run.cjs (--adapter <adapter.cjs>|--url <baseUrl>) <flow.json> [--keep] [--repeat N]
 * 事件流 JSONL 写 stdout；摘要写 stderr。退出码：pass 0 / 功能失败 1 / 环境起不来 2。
 * 远程线（V2）：没写 --adapter 时 --url / flow.baseUrl 任一存在即用内置远程适配器直连测试环境（零项目文件）。
 */

import fs from 'node:fs'
import path from 'node:path'
import { isAdapterShape } from '../src/executor.cjs'
import { runFlow } from '../src/engine.cjs'
import { createRemoteAdapter } from '../src/remoteAdapter.cjs'
import { mergeStepLibraries, expandFlowSteps, describeStepLibrary } from '../src/lib/stepLibrary.cjs'
import { FlowValidationError } from '../src/errors.cjs'
import { formatValidationErrors } from '../src/flowSchema.cjs'

const URL_RE = /^[a-z][a-z0-9+.-]*:\/\//i
const STEPS_DIR = 'scripts/steps'

/** 自动发现项目 scripts/steps/*.steps.json（按文件名排序，相对 cwd 的 POSIX 路径）。 */
function discoverStepLibraries(cwd: string): string[] {
  try {
    return fs.readdirSync(path.join(cwd, STEPS_DIR))
      .filter((name) => name.endsWith('.steps.json'))
      .sort()
      .map((name) => STEPS_DIR + '/' + name)
  } catch (_err) {
    return []
  }
}

/** 读取并合并步骤库文件；返回 { ok, library, message }。 */
function loadStepLibraryFiles(cwd: string, files: string[]): { ok: boolean; library?: any; message?: string } {
  const inputs: Array<{ path: string; lib: any }> = []
  for (const file of files) {
    try {
      inputs.push({ path: file, lib: JSON.parse(fs.readFileSync(path.resolve(cwd, file), 'utf8')) })
    } catch (err: any) {
      return { ok: false, message: '读取步骤库失败 (' + file + '): ' + (err && err.message ? err.message : String(err)) }
    }
  }
  if (!inputs.length) return { ok: true, library: null }
  const merged = mergeStepLibraries(inputs)
  if (!merged.ok) return { ok: false, message: '步骤库校验失败:\n' + formatValidationErrors(merged.errors) }
  return { ok: true, library: merged.library }
}

const USAGE = [
  '用法: node bin/run.cjs (--adapter <adapter.cjs>|--url <baseUrl>) <flow.json> [--steps <steps.json>] [--require-steps] [--param k=v] [--keep] [--repeat N] [--dry-run|--live] [--control-port N] [--trace] [--video] [--step-interval N] [--report]',
  '  --adapter <path>       项目适配器（defineAdapter 的导出）',
  '  --url <baseUrl>        远程线：直连测试环境（不写 --adapter 时也可用 flow.baseUrl）',
  '                         --url 与 flow.baseUrl 同时存在时 --url 胜出（换环境跑同一个 flow）',
  '  --steps <file>         步骤库文件（*.steps.json，开发提供；可多次，合并）；缺省自动发现项目 scripts/steps/*.steps.json',
  '                         （flow 用到 {"use":"步骤名"} 或 --list-steps 时自动加载；显式 --steps 优先）',
  '  --require-steps        测试场景护栏：必须有步骤库且 flow setup/steps 只能由 {"use":"步骤名"} 组成（另允许 screenshot/log）；',
  '                         不允许裸 click/input/assert 等 op；没有步骤库时报错提示先要开发提供步骤库',
  '  --param k=v            运行时参数（可多次；覆盖步骤库默认值，表单值等也可在 flow 的 use 条目里直接写）',
  '  --list-steps           列出步骤库里的步骤（名称 / 参数 / 依赖 / 说明）后退出；缺省自动发现 scripts/steps/*.steps.json',
  '  --keep                 跑完保留浏览器 / Electron 进程供人工排查',
  '  --storage-state <file> 注入已有登录态（Playwright storageState JSON；远程线 / 浏览器线）',
  '  --save-state <file>    跑完把当前登录态存成 storageState JSON（人工登录 / 登录 flow 后复用）',
  '  --repeat <N>           连跑 N 遍（每遍完整重启环境，只比结论；live 不支持）',
  '  --dry-run              只找不点：选择器校验 + 0 matches 三分判据（pending / suspect）',
  '  --live                 交互模式：起本机回环控制通道（127.0.0.1 + x-smoke-token 头）',
  '  --control-port <N>     live 控制端口（缺省 39800 起后扫；0 = 随机）',
  '  --trace                用 Playwright tracing 产 smoke-out/<name>/trace.zip',
  '  --video                用 Playwright recordVideo 产 smoke-out/<name>/video.webm（仅浏览器线适配器；Electron 线忽略）',
  '  --step-interval <ms>   每步执行结束后停留 N 毫秒再进入下一步（默认 0；配合 --video 让过程画面看得清，最后一步也停留）',
  '  --report               跑完产自包含 HTML 报告 smoke-out/<name>.report.html（截图内嵌、点图放大）',
  '  --help                 显示本帮助',
].join('\n')

function parseArgs(argv: string[]): any {
  const parsed: any = {
    adapter: null,
    url: null,
    storageState: null,
    saveState: null,
    steps: [],
    params: {},
    listSteps: false,
    flow: null,
    keep: false,
    repeat: 1,
    dryRun: false,
    live: false,
    trace: false,
    video: false,
    stepInterval: undefined,
    requireSteps: false,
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
    if (arg === '--step-interval' || arg.startsWith('--step-interval=')) {
      const value: string | undefined = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]
      const ms = Number(value)
      if (value === undefined || value === '' || !Number.isInteger(ms) || ms < 0) {
        return { error: '--step-interval 需要 ≥0 的整数毫秒' }
      }
      parsed.stepInterval = ms
      continue
    }
    if (arg === '--require-steps') { parsed.requireSteps = true; continue }
    if (arg === '--report') { parsed.report = true; continue }
    if (arg === '--list-steps') { parsed.listSteps = true; continue }
    if (arg === '--steps' || arg.startsWith('--steps=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]
      if (!value) return { error: '--steps 需要一个步骤库文件路径（*.steps.json）' }
      parsed.steps.push(value)
      continue
    }
    if (arg === '--param' || arg.startsWith('--param=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]
      if (!value || !value.includes('=')) return { error: '--param 需要 k=v 形式（如 --param file=D:/x.md）' }
      const eq = value.indexOf('=')
      const key = value.slice(0, eq).trim()
      if (!key) return { error: '--param 的键不能为空（--param k=v）' }
      parsed.params[key] = value.slice(eq + 1)
      continue
    }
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
  // --list-steps 只看步骤库，不需要 flow；其余情况必须有 flow。
  if (!parsed.flow && !parsed.listSteps) return { error: '缺少 <flow.json>' }
  // 缺 --adapter / --url 不在语法层报错：远程线可从 flow.baseUrl 回退，决策在 main 里读到 flow 之后做。
  return parsed
}

function loadAdapter(adapterPath: string): any {
  let mod: any
  try {
    mod = require(adapterPath)
  } catch (err: any) {
    throw new Error('加载适配器失败: ' + (err && err.message ? err.message : String(err)))
  }
  const candidate = mod && typeof mod.launch === 'function' ? mod : (mod && mod.default)
  if (!isAdapterShape(candidate)) {
    throw new Error('适配器模块必须导出 defineAdapter(...) 的返回值（需要 name 与 launch）')
  }
  return candidate
}

async function main(argv: string[]): Promise<number> {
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
  if (parsed.listSteps) {
    const files = parsed.steps.length ? parsed.steps : discoverStepLibraries(cwd)
    if (!files.length) {
      process.stderr.write('[smoke-run] 未找到步骤库：--steps <file>，或放 scripts/steps/*.steps.json\n')
      return 1
    }
    const loaded = loadStepLibraryFiles(cwd, files)
    if (!loaded.ok) {
      process.stderr.write('[smoke-run] ' + loaded.message + '\n')
      return 1
    }
    process.stdout.write(describeStepLibrary(loaded.library) + '\n')
    return 0
  }
  const flowPath = path.resolve(cwd, parsed.flow)
  let flow: any
  try {
    flow = JSON.parse(fs.readFileSync(flowPath, 'utf8'))
  } catch (err: any) {
    process.stderr.write('[smoke-run] 读取 flow 失败 (' + parsed.flow + '): ' + (err && err.message ? err.message : String(err)) + '\n')
    return 1
  }
  // flow 步骤组合 { use: 步骤名 } 展开成 op 数组；步骤库缺省自动发现 scripts/steps/*.steps.json。
  const flowEntries: any[] = [].concat(Array.isArray(flow.steps) ? flow.steps : [], Array.isArray(flow.setup) ? flow.setup : []) as any[]
  const hasUse = flowEntries.some((entry) => entry && typeof entry === 'object' && typeof entry.use === 'string')
  let stepLibrary: any = null
  const stepFiles = parsed.steps.length ? parsed.steps : ((hasUse || parsed.requireSteps) ? discoverStepLibraries(cwd) : [])
  if (stepFiles.length) {
    const loaded = loadStepLibraryFiles(cwd, stepFiles)
    if (!loaded.ok) {
      process.stderr.write('[smoke-run] ' + loaded.message + '\n')
      return 1
    }
    stepLibrary = loaded.library
  }
  if (hasUse && !stepLibrary) {
    if (parsed.requireSteps) {
      process.stderr.write('[smoke-run] --require-steps（测试场景）需要步骤库：请让开发提供 scripts/steps/*.steps.json 或显式 --steps <file>；没有步骤库不能写测试 flow\n')
    } else {
      process.stderr.write('[smoke-run] flow 里用了 {"use": "步骤名"} 步骤组合，但没找到步骤库：用 --steps <file>，或放 scripts/steps/*.steps.json（步骤库由开发提供）\n')
    }
    return 1
  }
  if (parsed.requireSteps) {
    // 测试场景护栏：开发自用可 inline op；测试 flow 必须有步骤库且只由节点（use）+ screenshot/log 组成
    if (!stepLibrary) {
      process.stderr.write('[smoke-run] --require-steps（测试场景）需要步骤库：请让开发提供 scripts/steps/*.steps.json 或显式 --steps <file>；没有步骤库不能写测试 flow\n')
      return 1
    }
    const allowedBare = new Set(['screenshot', 'log'])
    const checkEntry = (entry: any, label: string): string | null => {
      if (entry && typeof entry === 'object' && typeof entry.use === 'string') return null
      if (entry && typeof entry === 'object' && allowedBare.has(entry.op)) return null
      return label + ': 测试场景只允许步骤库节点 {"use":"步骤名"}（另允许 screenshot / log），不允许裸 op ' + JSON.stringify(entry && entry.op !== undefined ? entry.op : entry)
    }
    const violations: string[] = []
    ;(Array.isArray(flow.setup) ? flow.setup : []).forEach((entry: any, i: number) => {
      const err = checkEntry(entry, 'setup[' + i + ']')
      if (err) violations.push(err)
    })
    ;(Array.isArray(flow.steps) ? flow.steps : []).forEach((entry: any, i: number) => {
      const err = checkEntry(entry, 'steps[' + i + ']')
      if (err) violations.push(err)
    })
    if (!hasUse) violations.push('flow 没有任何步骤库节点（{"use":"步骤名"}）')
    if (violations.length) {
      process.stderr.write('[smoke-run] --require-steps 校验失败 (' + parsed.flow + '):\n' + violations.map((v) => '  - ' + v).join('\n') + '\n')
      return 1
    }
  }
  if (hasUse) {
    const expanded = expandFlowSteps(flow, stepLibrary, { paramOverrides: parsed.params, env: process.env })
    if (!expanded.ok) {
      process.stderr.write('[smoke-run] 步骤展开失败 (' + parsed.flow + '):\n' + formatValidationErrors(expanded.errors) + '\n')
      return 1
    }
    flow = expanded.flow
  }
  // 适配器选择：--adapter 项目线优先；否则远程线（--url > flow.baseUrl 回退），两者皆无才报用法错。
  let adapter: any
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
  } catch (err: any) {
    process.stderr.write('[smoke-run] ' + (err && err.message ? err.message : String(err)) + '\n')
    return 1
  }
  let result: any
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
      stepIntervalMs: parsed.stepInterval,
      storageState: parsed.storageState ? path.resolve(cwd, parsed.storageState) : undefined,
      saveState: parsed.saveState ? path.resolve(cwd, parsed.saveState) : undefined,
      reportHtml: parsed.report,
      controlPort: parsed.controlPort,
      onControlReady: (info: any) => {
        // token 只走 stderr（不进 URL query、不进报告）；后台任务读这行拿控制入口。
        process.stderr.write(
          '[smoke-run] live control ready: ' + info.url + '/command token=' + info.token
          + ' header=' + info.header + '\n',
        )
      },
    })
  } catch (err: any) {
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
  if (!parsed.report) {
    process.stderr.write(
      '[smoke-run] 未生成 HTML 报告：需要交付 HTML 报告时加 --report（产 smoke-out/'
      + report.flow + '.report.html）\n',
    )
  }
  if (parsed.keep) {
    process.stderr.write('[smoke-run] --keep：环境进程保留中，按 Ctrl+C 结束本进程\n')
  }
  return exitCode
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code
  }).catch((err: any) => {
    process.stderr.write('[smoke-run] 未捕获错误: ' + (err && err.stack ? err.stack : String(err)) + '\n')
    process.exitCode = 1
  })
}

export { parseArgs, loadAdapter, main }
