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
import { parseHeaderPair, type HeaderEntry } from '../src/lib/headers.cjs'
import { loadEnvConfig, expandEnvRefs, wholeEnvRefName, mergeHeaderEntries } from '../src/lib/envConfig.cjs'
import { ABSOLUTE_URL_RE, SAFE_FILE_NAME_RE } from '../src/lib/patterns.cjs'
import { stripBaseUrlQuery } from '../src/lib/navigation.cjs'
import { groupOfFlowPath } from '../src/lib/flowGroup.cjs'
import { autoFeatureReportForRun } from '../src/lib/featureAggregate.cjs'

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
  '用法: node bin/run.cjs (--adapter <adapter.cjs>|--url <baseUrl>) <flow.json> [--steps <steps.json>] [--require-steps] [--param k=v] [--header "K: V"] [--env <file>] [--env-file <file>] [--no-env] [--keep] [--repeat N] [--dry-run|--live] [--control-port N] [--trace] [--video] [--step-interval N] [--report] [--report-name <名>] [--out-dir <目录>] [--env-label <标签>] [--skip-preflight]',
  '      node bin/run.cjs --probe <flow.json> [--url <baseUrl>] —— 场景探测：借 flow 的 baseUrl 起探（只取连接信息，不执行步骤；产物 smoke-out/probe/）',
  '  --adapter <path>       项目适配器（defineAdapter 的导出）',
  '  --url <baseUrl>        远程线：直连测试环境（不写 --adapter 时也可用 flow.baseUrl）',
  '                         --url 与 flow.baseUrl 同时存在时 --url 胜出（换环境跑同一个 flow）',
  '  --steps <file>         步骤库文件（*.steps.json，开发提供；可多次，合并）；缺省自动发现项目 scripts/steps/*.steps.json',
  '                         （flow 用到 {"use":"步骤名"} 或 --list-steps 时自动加载；显式 --steps 优先）',
  '  --require-steps        测试场景护栏：必须有步骤库且 flow setup/steps 只能由 {"use":"步骤名"} 组成（另允许 screenshot/log）；',
  '                         不允许裸 click/input/assert 等 op；没有步骤库时报错提示先要开发提供步骤库',
  '  --param k=v            运行时参数（可多次；覆盖步骤库默认值；inline flow 的 ${var} 插值同样生效；值可写 env:<变量名>）',
  '  --header "K: V"        注入 context 级请求头（可多次，同名后值覆盖先值）；报告 / 日志只记头名、值打码 ***',
  '  --env <file>           JSON 环境配置 profile（缺省自动发现 cwd 下 smoke-env.json，smoke-env.local.json 本地覆盖）',
  '  --env-file <file>      直接读取原项目已有 dotenv 环境文件（可多次，后者优先；profile 的 envFiles 同理）',
  '  --no-env               关闭 smoke-env.json 自动发现（与 --env 互斥）',
  '  --list-steps           列出步骤库里的步骤（名称 / 参数 / 依赖 / 说明）后退出；缺省自动发现 scripts/steps/*.steps.json',
  '                         （写 flow 前先定场景类型 scenarioType，再按场景选节点）',
  '  --keep                 跑完保留浏览器 / Electron 进程供人工排查',
  '  --storage-state <file> 注入已有登录态（Playwright storageState JSON；远程线 / 浏览器线）；也支持 env:<变量名> 从环境变量读',
  '  --save-state <file>    跑完把当前登录态存成 storageState JSON（人工登录 / 登录 flow 后复用）',
  '  --skip-preflight       跳过启动前预检（远程线可达性探测），报告 envChecks 带跳过标注；环境确定在线时用',
  '  --repeat <N>           连跑 N 遍（每遍完整重启环境，只比结论；live 不支持）',
  '  --dry-run              只找不点：选择器校验 + 0 matches 三分判据（pending / suspect）',
  '  --live                 交互模式：起本机回环控制通道（127.0.0.1 + x-smoke-token 头）',
  '  --control-port <N>     live 控制端口（缺省 39800 起后扫；0 = 随机）',
  '  --trace                用 Playwright tracing 产 trace.zip（落 flow 的产物文件夹，见下方产物布局）',
  '  --video                用 Playwright recordVideo 产 video.webm（仅浏览器线适配器；Electron 线忽略）',
  '  --step-interval <ms>   每步执行结束后停留 N 毫秒再进入下一步（默认 0；配合 --video 让过程画面看得清，最后一步也停留）',
  '  --report               跑完产自包含 HTML 报告（与截图同文件夹；单元格内 ‹/› 切换）',
  '                        产物布局（V2 按需求分文件夹）：scripts/flows/<需求>/<flow>.json → smoke-out/<需求>/<flow>/；',
  '                        flows 根目录的临时 flow → smoke-out/tmp/<flow>/；--report-name 只改夹内基名',
  '                        功能报告自动聚合（V5）：flow 属于 scripts/flows/<需求>/<需求>.feature.json 清单时，',
  '                        跑完自动重产 smoke-out/<需求>/<需求>.feature.html（宽容缺失：清单里还没跑的点标「尚未跑」）',
  '  --no-feature-report    关闭上述功能报告自动聚合（手动聚合用 bin/feature.cjs，全齐严格语义）',
  '  --report-style <名>    报告版式：full（默认，完整报告）/ data-table（冒烟结果数据表：单张干净表格 + 列管理器，全选可复制进在线文档）',
  '  --report-columns <a,b> data-table 默认列集（逗号分隔可用列键，覆盖 scripts/report-export.json；缺省全部列；页面上仍可用「列」菜单显隐 / 调序 / 改名）',
  '  --report-rows <粒度>   data-table 行粒度：detail（检查项 + 失败步，默认）/ summary（flow 汇总单行）',
  '  --report-name <名>     报告文件基名与标题（默认 flow 名；同 flow 多环境跑时在 <flow>/ 内产出独立报告不互相覆盖）',
  '  --out-dir <目录>       输出目录（默认 smoke-out）',
  '  --env-label <标签>     环境标签（如 test / pre），进报告 JSON envLabel 与 HTML 顶部，报告直接看出运行环境',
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
    headers: [],
    envProfile: null,
    envFiles: [],
    noEnv: false,
    skipPreflight: false,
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
    reportName: null,
    reportStyle: null,
    reportColumns: null,
    reportRows: null,
    noFeatureReport: false,
    outDir: null,
    envLabel: null,
    controlPort: undefined,
    probeFlow: null,
    help: false,
  }
  const args = argv.slice()
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--help' || arg === '-h') { parsed.help = true; continue }
    if (arg === '--probe' || arg.startsWith('--probe=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]
      if (!value) return { error: '--probe 需要一个 flow.json 路径（只取其 baseUrl 做探测起点）' }
      parsed.probeFlow = value
      continue
    }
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
    if (arg === '--skip-preflight') { parsed.skipPreflight = true; continue }
    if (arg === '--no-env') { parsed.noEnv = true; continue }
    if (arg === '--env' || arg.startsWith('--env=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]
      if (!value) return { error: '--env 需要一个 JSON 环境配置文件路径' }
      parsed.envProfile = value
      continue
    }
    if (arg === '--env-file' || arg.startsWith('--env-file=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]
      if (!value) return { error: '--env-file 需要一个环境文件路径（.env 形式）' }
      parsed.envFiles.push(value)
      continue
    }
    if (arg === '--header' || arg.startsWith('--header=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]
      if (value === undefined || value === '') return { error: '--header 需要 "名字: 值" 形式（如 --header "Authorization: Bearer xxx"）' }
      const pair = parseHeaderPair(value)
      if (!pair.ok) return { error: pair.error }
      parsed.headers.push(pair.header)
      continue
    }
    if (arg === '--report') { parsed.report = true; continue }
    if (arg === '--no-feature-report') { parsed.noFeatureReport = true; continue }
    if (arg === '--report-style' || arg.startsWith('--report-style=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]
      if (!value) return { error: '--report-style 需要版式名（full / data-table）' }
      parsed.reportStyle = value
      continue
    }
    if (arg === '--report-columns' || arg.startsWith('--report-columns=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]
      if (!value) return { error: '--report-columns 需要逗号分隔的列键（如 flow,pass,durationMs）' }
      parsed.reportColumns = value.split(',').map((part) => part.trim()).filter(Boolean)
      if (!parsed.reportColumns.length) return { error: '--report-columns 需要至少一个列键' }
      continue
    }
    if (arg === '--report-rows' || arg.startsWith('--report-rows=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]
      if (value !== 'detail' && value !== 'summary') return { error: '--report-rows 只支持 detail / summary: ' + value }
      parsed.reportRows = value
      continue
    }
    if (arg === '--report-name' || arg.startsWith('--report-name=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]
      if (!value || !SAFE_FILE_NAME_RE.test(value)) {
        return { error: '--report-name 需要安全文件名（字母 / 数字开头，只含字母 数字 . _ -）: ' + (value || '(缺)') }
      }
      parsed.reportName = value
      continue
    }
    if (arg === '--out-dir' || arg.startsWith('--out-dir=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]
      if (!value) return { error: '--out-dir 需要一个目录路径' }
      parsed.outDir = value
      continue
    }
    if (arg === '--env-label' || arg.startsWith('--env-label=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]
      if (!value || !value.trim()) return { error: '--env-label 需要非空标签（如 test / pre）' }
      parsed.envLabel = value
      continue
    }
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
      // V3 R15：--url 支持 env:<变量名>（运行时从环境变量 / env 文件解析，解析后再校验 URL 格式）
      if (!ABSOLUTE_URL_RE.test(value) && !wholeEnvRefName(value)) return { error: '--url 必须是带协议的绝对 URL: ' + value }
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
  if (parsed.probeFlow && (parsed.adapter || parsed.dryRun || parsed.live || parsed.repeat !== 1 || parsed.report)) {
    return { error: '--probe 是独立模式：只探测页面，不执行 flow 步骤（不能与 --adapter / --dry-run / --live / --repeat / --report 同用）' }
  }
  if (parsed.dryRun && parsed.live) return { error: '--dry-run 与 --live 不能同时使用' }
  if (parsed.live && parsed.repeat > 1) return { error: '--live 不支持 --repeat（live 为交互会话）' }
  if (parsed.controlPort !== undefined && !parsed.live) return { error: '--control-port 只能与 --live 一起用' }
  if (parsed.adapter && parsed.url) return { error: '--adapter 与 --url 不能同时使用（项目适配器与远程线二选一）' }
  if (parsed.envProfile && parsed.noEnv) return { error: '--env 与 --no-env 不能同时使用' }
  // --list-steps 只看步骤库、--probe 只借 flow 的连接信息；其余情况必须有 flow。
  if (!parsed.flow && !parsed.listSteps && !parsed.probeFlow) return { error: '缺少 <flow.json>' }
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
  // --probe 模式（场景探测方案 F1）：flow 只取连接信息（baseUrl），不执行步骤；产物落 smoke-out/probe/。
  // 分支放在环境配置 / --url / headers 解析之后（本文件下方），复用同一套 baseUrl 优先级
  // （--url > profile baseUrl > flow.baseUrl）。
  // --probe 模式不走 flow 读取 / 分组（flow 只取连接信息，分支在下面 mergedHeaders 之后）；
  // 这里先按模式声明 flow / groupOf，正常模式立刻赋值。
  let flow: any = null
  let groupOf: { ok: true, group: string | null } | null = null
  let flowPath: string | null = null
  if (!parsed.probeFlow) {
    flowPath = path.resolve(cwd, parsed.flow)
    // V2 需求分组：flow 源码位置 = 归属声明（flowGroup.cts 单源）——scripts/flows/<需求>/<flow>.json 落
    // smoke-out/<需求>/<flow>/，flows 根目录的临时 flow 落 smoke-out/tmp/<flow>/，flows 之外不分组（V1 布局）。
    const flowRel = path.relative(cwd, flowPath).split(path.sep).join('/')
    const checked = groupOfFlowPath(flowRel)
    if (!checked.ok) {
      process.stderr.write('[smoke-run] ' + checked.error + '\n')
      return 1
    }
    groupOf = checked
    try {
      flow = JSON.parse(fs.readFileSync(flowPath, 'utf8'))
    } catch (err: any) {
      process.stderr.write('[smoke-run] 读取 flow 失败 (' + parsed.flow + '): ' + (err && err.message ? err.message : String(err)) + '\n')
      return 1
    }
  }
  // V3 R15：环境配置（JSON profile 自动发现 / --env，原项目 dotenv 环境文件 --env-file / profile.envFiles）
  const envConfig = loadEnvConfig({
    cwd,
    env: process.env,
    profilePath: parsed.envProfile,
    noEnv: parsed.noEnv,
    cliEnvFiles: parsed.envFiles,
  })
  if (!envConfig.ok) {
    process.stderr.write('[smoke-run] 环境配置校验失败:\n' + formatValidationErrors(envConfig.errors) + '\n')
    return 1
  }
  const resolveCliEnvRefs = (raw: string, label: string): string | null => {
    const expanded = expandEnvRefs(raw, envConfig.lookup)
    if (!expanded.ok) {
      process.stderr.write(
        '[smoke-run] ' + label + ' 引用的环境变量未定义: ' + expanded.missing.join(', ')
        + '（已加载的环境文件: ' + (envConfig.envFiles.join(', ') || '无') + '）\n',
      )
      return null
    }
    return expanded.value
  }
  // 显式 CLI 参数 > profile > flow；CLI 值里的 env:<名> 在这里按查找表解析
  let cliUrl: string | null = parsed.url || null
  if (cliUrl) {
    const resolved = resolveCliEnvRefs(cliUrl, '--url')
    if (resolved === null) return 1
    if (!ABSOLUTE_URL_RE.test(resolved)) {
      process.stderr.write('[smoke-run] --url 必须是带协议的绝对 URL: ' + resolved + '\n')
      return 1
    }
    cliUrl = resolved
    // --url 带了 query / fragment 会被 joinUrl 静默拼坏（role 类值非法被前端归回默认窗口），进拼接前剥掉
    const strippedUrl = stripBaseUrlQuery(cliUrl)
    if (strippedUrl.stripped) {
      process.stderr.write('[smoke-run] --url 带 query/fragment，已剥离（只留 origin+path 做拼接基座）: ' + strippedUrl.url + '\n')
      cliUrl = strippedUrl.url
    }
  }
  const cliHeaders: HeaderEntry[] = []
  for (const header of parsed.headers) {
    const resolved = resolveCliEnvRefs(String(header.value), '--header ' + header.name)
    if (resolved === null) return 1
    cliHeaders.push({ name: header.name, value: resolved })
  }
  const mergedHeaders = mergeHeaderEntries(envConfig.headers, cliHeaders)
  // --probe 模式（场景探测方案 F1）：flow 只取连接信息（baseUrl），不执行步骤；产物落 smoke-out/probe/。
  // 复用上面同一套 baseUrl 优先级（--url > profile baseUrl > flow.baseUrl）与 --header 注入。
  if (parsed.probeFlow) {
    let probeFlow: any
    try {
      probeFlow = JSON.parse(fs.readFileSync(path.resolve(cwd, parsed.probeFlow), 'utf8'))
    } catch (err: any) {
      process.stderr.write('[smoke-run] 读取 flow 失败 (' + parsed.probeFlow + '): ' + (err && err.message ? err.message : String(err)) + '\n')
      return 1
    }
    const remoteBase = cliUrl || envConfig.baseUrl || probeFlow.baseUrl
    if (!remoteBase) {
      process.stderr.write('[smoke-run] --probe 需要探测起点：--url <baseUrl>、环境配置 baseUrl 或 flow 里写 baseUrl\n')
      return 1
    }
    if (cliUrl && probeFlow.baseUrl && probeFlow.baseUrl !== cliUrl) {
      process.stderr.write('[smoke-run] --url 覆盖 flow.baseUrl: ' + probeFlow.baseUrl + ' → ' + cliUrl + '\n')
    }
    const skipPreflight = parsed.skipPreflight || process.env.SMOKE_PROBE_SKIP_PREFLIGHT === '1'
    const headerObject: Record<string, string> = {}
    for (const header of mergedHeaders) headerObject[header.name] = header.value
    const { runProbe } = require('../src/probe/runProbe.cjs')
    const probeResult = await runProbe({
      url: remoteBase,
      cwd,
      outDir: parsed.outDir || undefined,
      skipPreflight,
      extraHeaders: Object.keys(headerObject).length ? headerObject : undefined,
    })
    if (!probeResult.ok) {
      process.stderr.write('[smoke-run] probe 失败: ' + (probeResult.message || '') + '\n')
      return probeResult.errorKind === 'env' ? 2 : 1
    }
    process.stdout.write('[smoke-run] probe ' + probeResult.url + '「' + (probeResult.title || '') + '」\n')
    for (const line of probeResult.summaryLines || []) process.stdout.write('  ' + line + '\n')
    process.stdout.write('[smoke-run] probe 场景清单: ' + path.relative(cwd, probeResult.probePath || '').split(path.sep).join('/') + '\n')
    return 0
  }
  const cliParams: Record<string, string> = {}
  for (const key of Object.keys(parsed.params)) {
    const resolved = resolveCliEnvRefs(String(parsed.params[key]), '--param ' + key)
    if (resolved === null) return 1
    cliParams[key] = resolved
  }
  let cliStorageState: string | null = parsed.storageState || null
  if (cliStorageState && !wholeEnvRefName(cliStorageState)) {
    const resolved = resolveCliEnvRefs(cliStorageState, '--storage-state')
    if (resolved === null) return 1
    cliStorageState = resolved
  }
  const profileParams: Record<string, string> = envConfig.params
  const effectiveParams: Record<string, string> = { ...profileParams, ...cliParams }
  const effectiveStorageState: string | undefined = cliStorageState || envConfig.storageState || undefined
  // flow 步骤组合 { use: 步骤名 } 展开成 op 数组；步骤库缺省自动发现 scripts/steps/*.steps.json。
  const flowEntries: any[] = [].concat(Array.isArray(flow.steps) ? flow.steps : [], Array.isArray(flow.setup) ? flow.setup : []) as any[]
  const hasUse = flowEntries.some((entry) => entry && typeof entry === 'object' && typeof entry.use === 'string')
  let stepLibrary: any = null
  let stepProvenance: any = null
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
    const expanded = expandFlowSteps(flow, stepLibrary, {
      paramOverrides: cliParams,
      // V3 R15：profile params 低于 SMOKE_PARAM_* 环境变量（本地环境优先），高于步骤库默认值
      defaultParams: profileParams,
      env: envConfig.lookup,
    })
    if (!expanded.ok) {
      process.stderr.write('[smoke-run] 步骤展开失败 (' + parsed.flow + '):\n' + formatValidationErrors(expanded.errors) + '\n')
      return 1
    }
    flow = expanded.flow
    // F5 provenance：展开后的 op 由哪个 use 条目产出（setup + steps 拼接对齐 allOps 前缀；expectedChecks 在后不参与）
    stepProvenance = [...expanded.provenance.setup, ...expanded.provenance.steps]
  }
  // 适配器选择：--adapter 项目线优先；否则远程线（--url > 环境配置 baseUrl > flow.baseUrl 回退），两者皆无才报用法错。
  let adapter: any
  try {
    if (parsed.adapter) {
      adapter = loadAdapter(path.resolve(cwd, parsed.adapter))
    } else {
      let profileBase = envConfig.baseUrl
      if (profileBase) {
        const strippedProfile = stripBaseUrlQuery(profileBase)
        if (strippedProfile.stripped) {
          process.stderr.write('[smoke-run] 环境配置 baseUrl 带 query/fragment，已剥离（只留 origin+path 做拼接基座）: ' + strippedProfile.url + '\n')
          profileBase = strippedProfile.url
        }
      }
      if (flow.baseUrl) {
        const strippedFlow = stripBaseUrlQuery(flow.baseUrl)
        if (strippedFlow.stripped) {
          process.stderr.write('[smoke-run] flow.baseUrl 带 query/fragment，已剥离（只留 origin+path 做拼接基座）: ' + strippedFlow.url + '\n')
          flow.baseUrl = strippedFlow.url
        }
      }
      const remoteBase = cliUrl || profileBase || flow.baseUrl
      if (!remoteBase) {
        process.stderr.write('[smoke-run] 远程线需要 --url <baseUrl>、环境配置 baseUrl 或 flow 里写 baseUrl（项目适配器线用 --adapter）\n')
        return 1
      }
      if (cliUrl && flow.baseUrl && flow.baseUrl !== cliUrl) {
        process.stderr.write('[smoke-run] --url 覆盖 flow.baseUrl: ' + flow.baseUrl + ' → ' + cliUrl + '\n')
      }
      if (cliUrl && profileBase && cliUrl !== profileBase) {
        process.stderr.write('[smoke-run] --url 覆盖环境配置 baseUrl: ' + profileBase + ' → ' + cliUrl + '\n')
      }
      if (!cliUrl && profileBase && flow.baseUrl && flow.baseUrl !== profileBase) {
        process.stderr.write('[smoke-run] 环境配置 baseUrl 覆盖 flow.baseUrl: ' + flow.baseUrl + ' → ' + profileBase + '\n')
      }
      if (cliUrl || profileBase) flow.baseUrl = remoteBase
      adapter = createRemoteAdapter({ baseUrl: remoteBase })
    }
  } catch (err: any) {
    process.stderr.write('[smoke-run] ' + (err && err.message ? err.message : String(err)) + '\n')
    return 1
  }
  // 导出模板方案 P1：报告版式与列默认值（优先级 CLI > scripts/report-export.json > 缺省）
  let reportStyle = parsed.reportStyle
  let exportConfigColumns: string[] | any[] | null = null
  let reportRows = parsed.reportRows
  const configPath = path.join(cwd, 'scripts', 'report-export.json')
  if (fs.existsSync(configPath)) {
    let data: any
    try {
      data = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    } catch (err: any) {
      process.stderr.write('[smoke-run] 读取 scripts/report-export.json 失败: ' + (err && err.message ? err.message : String(err)) + '\n')
      return 1
    }
    const { validateExportConfig } = require('../src/lib/reportExport.cjs')
    const checked = validateExportConfig(data)
    if (!checked.ok) {
      process.stderr.write('[smoke-run] scripts/report-export.json 校验失败: ' + checked.error + '\n')
      return 1
    }
    if (!reportStyle && checked.config.style) reportStyle = checked.config.style
    if (!exportConfigColumns && checked.config.columns) exportConfigColumns = checked.config.columns
    if (!reportRows && checked.config.rows) reportRows = checked.config.rows
  }
  if (reportStyle && reportStyle !== 'full' && reportStyle !== 'data-table') {
    process.stderr.write('[smoke-run] --report-style 目前只支持 full / data-table（brief 与自定义模板文件为 P2）: ' + reportStyle + '\n')
    return 1
  }
  // 列键合法性的正式校验在渲染处（resolveColumns，报错带合法清单）；这里先快速验 --report-columns 键存在性给更早的反馈
  if (parsed.reportColumns) {
    const { resolveColumns } = require('../src/lib/reportExport.cjs')
    const rowMode = reportRows === 'summary' ? 'summary' : 'detail'
    const probe = resolveColumns(parsed.reportColumns, rowMode)
    if (!probe.ok) {
      process.stderr.write('[smoke-run] --report-columns: ' + probe.error + '\n')
      return 1
    }
  }
  let result: any
  const mode = parsed.live ? 'live' : (parsed.dryRun ? 'dry-run' : 'batch')
  try {
    result = await runFlow(flow, {
      adapter,
      cwd,
      outDir: parsed.outDir ? path.resolve(cwd, parsed.outDir) : undefined,
      group: groupOf ? groupOf.group : null,
      reportName: parsed.reportName || undefined,
      envLabel: parsed.envLabel || undefined,
      keep: parsed.keep,
      repeat: parsed.repeat,
      mode,
      trace: parsed.trace,
      video: parsed.video,
      stepIntervalMs: parsed.stepInterval,
      storageState: effectiveStorageState ? (effectiveStorageState.startsWith('env:') ? effectiveStorageState : path.resolve(cwd, effectiveStorageState)) : undefined,
      saveState: parsed.saveState ? path.resolve(cwd, parsed.saveState) : undefined,
      reportHtml: parsed.report,
      reportStyle: reportStyle || undefined,
      reportColumns: parsed.reportColumns || undefined,
      reportRows: reportRows || undefined,
      exportConfigColumns: exportConfigColumns || undefined,
      controlPort: parsed.controlPort,
      // V3 R7/R15：运行时参数（CLI --param > profile params），对 inline flow 的 ${var} 插值同样生效
      params: effectiveParams,
      // V3 R15：环境变量查找表（进程环境 > --env-file > profile envFiles），供 --storage-state env:<名> 等解析
      env: envConfig.lookup,
      // V3 R8/R15：--header 与 profile headers 合并（同名 CLI 覆盖 profile；报告 / 日志只记头名，值打码）
      extraHeaders: mergedHeaders.length ? mergedHeaders : undefined,
      // V3 R9：--skip-preflight 逃生口
      skipPreflight: parsed.skipPreflight,
      // 网络断言板块 R13：报告网络板块顶部追溯本次运行配置（步骤库来源文件）
      stepLibraryFiles: parsed.steps.length ? parsed.steps : ((hasUse || parsed.requireSteps) ? stepFiles : []),
      // 场景探测方案 F5：use 展开溯源（record.use / useSeq / useParams / useMeta 报告数据档分组与 probe 溯源）
      stepProvenance,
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
      process.stderr.write('[smoke-run] flow 校验失败 (' + (flowPath || parsed.flow) + '):\n' + formatValidationErrors(err.errors) + '\n')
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
  // 接口契约文档（契约方案 P2）：flow 含 api op 时随报告产出，AI 可直接读 api.json 看字段着色
  if (result.apiDocFiles) {
    process.stderr.write(
      '[smoke-run] 接口契约文档：' + path.relative(cwd, result.apiDocFiles.jsonPath).split(path.sep).join('/')
      + ' + ' + path.relative(cwd, result.apiDocFiles.htmlPath).split(path.sep).join('/') + '\n',
    )
  }
  if (!parsed.report) {
    const reportDir = path.relative(cwd, path.dirname(reportPath)).split(path.sep).join('/') || '.'
    process.stderr.write(
      '[smoke-run] 未生成 HTML 报告：需要交付 HTML 报告时加 --report（产 ' + reportDir + '/'
      + (parsed.reportName || report.flow) + '.report.html）\n',
    )
  }
  // V5 F2 功能报告自动聚合：batch + --report 跑完属于功能清单的 flow，自动重产 <slug>.feature.html。
  // 只在 batch 生效（dry-run / live / probe 的报告不是交付结论，聚合会污染功能报告）；聚合失败只告警，不动退出码。
  if (parsed.report && !parsed.noFeatureReport && mode === 'batch' && groupOf && groupOf.group) {
    try {
      const auto = autoFeatureReportForRun({
        cwd,
        flowPath: flowPath as string,
        group: groupOf.group,
        reportPath,
      })
      if (auto.triggered && auto.message) {
        process.stderr.write('[smoke-run] ' + auto.message + '\n')
      }
    } catch (err: any) {
      process.stderr.write('[smoke-run] 功能报告自动聚合失败（不影响本次冒烟结论）: '
        + (err && err.message ? err.message : String(err)) + '\n')
    }
  }
  if (parsed.keep) {
    process.stderr.write('[smoke-run] --keep：环境进程保留中，按 Ctrl+C 结束本进程\n')
  }
  return exitCode
}

if (require.main === module) {
  const argv = process.argv.slice(2)
  main(argv).then((code) => {
    process.exitCode = code
    // 收尾兜底（2026-12-22）：done 打印后若仍有残留句柄（Electron / Playwright 收尾残留管道等）
    // 会永远挂着不退出；非 --keep 时挂看门狗强制退出。unref：正常收尾进程照常立即退出、
    // 定时器不拖慢也不算挂起；只有事件循环被别的句柄撑住时才会触发。
    if (!argv.includes('--keep')) {
      const guard = setTimeout(() => {
        process.stderr.write('[smoke-run] 收尾后仍有残留句柄，强制退出（exit ' + code + '）\n')
        process.exit(code)
      }, 2000)
      guard.unref()
    }
  }).catch((err: any) => {
    process.stderr.write('[smoke-run] 未捕获错误: ' + (err && err.stack ? err.stack : String(err)) + '\n')
    process.exitCode = 1
  })
}

export { parseArgs, loadAdapter, main }
