#!/usr/bin/env node
'use strict'
/**
 * smoke-runner CLI：
 *   node tools/smoke-runner/bin/run.cjs --adapter <adapter.cjs> <flow.json> [--keep] [--repeat N]
 * 事件流 JSONL 写 stdout；摘要写 stderr。退出码：pass 0 / 功能失败 1 / 环境起不来 2。
 * P1 仅实现 batch 模式；--dry-run / --live / --trace 留参数占位（报「未实现」，P2b）。
 */

const fs = require('node:fs')
const path = require('node:path')
const { isAdapterShape } = require('../src/executor.cjs')
const { runFlow } = require('../src/engine.cjs')
const { FlowValidationError } = require('../src/errors.cjs')
const { formatValidationErrors } = require('../src/flowSchema.cjs')

const USAGE = [
  '用法: node bin/run.cjs --adapter <adapter.cjs> <flow.json> [--keep] [--repeat N]',
  '  --adapter <path>   项目适配器（defineAdapter 的导出）',
  '  --keep             跑完保留浏览器 / Electron 进程供人工排查',
  '  --repeat <N>       连跑 N 遍（每遍完整重启环境，只比结论）',
  '  --dry-run          保留（P2b 实现）',
  '  --live             保留（P2b 实现）',
  '  --trace            保留（P2b 实现）',
  '  --help             显示本帮助',
].join('\n')

function parseArgs(argv) {
  const parsed = { adapter: null, flow: null, keep: false, repeat: 1, help: false }
  const args = argv.slice()
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--help' || arg === '-h') { parsed.help = true; continue }
    if (arg === '--keep') { parsed.keep = true; continue }
    if (arg === '--dry-run' || arg === '--live' || arg === '--trace') {
      return { error: '未实现：' + arg + ' 将在 P2b 实现（P1 只支持 batch 模式）' }
    }
    if (arg === '--adapter' || arg.startsWith('--adapter=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]
      if (!value) return { error: '--adapter 需要一个适配器路径' }
      parsed.adapter = value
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
  if (!parsed.adapter) return { error: '缺少 --adapter <adapter.cjs>' }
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
  if (parsed.repeat > 1) {
    process.stderr.write('[smoke-run] 未实现：--repeat 将在 repeat 批启用\n')
    return 1
  }
  const cwd = process.cwd()
  const adapterPath = path.resolve(cwd, parsed.adapter)
  const flowPath = path.resolve(cwd, parsed.flow)
  let adapter
  let flow
  try {
    adapter = loadAdapter(adapterPath)
  } catch (err) {
    process.stderr.write('[smoke-run] ' + (err && err.message ? err.message : String(err)) + '\n')
    return 1
  }
  try {
    flow = JSON.parse(fs.readFileSync(flowPath, 'utf8'))
  } catch (err) {
    process.stderr.write('[smoke-run] 读取 flow 失败 (' + parsed.flow + '): ' + (err && err.message ? err.message : String(err)) + '\n')
    return 1
  }
  let result
  try {
    result = await runFlow(flow, {
      adapter,
      cwd,
      keep: parsed.keep,
      repeat: parsed.repeat,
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
