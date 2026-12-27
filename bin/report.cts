#!/usr/bin/env node
/**
 * 本机冒烟报告列表服务（只读）：复用 MCP 报告页服务同一实现（src/mcp/reportServer.cts startReportServer），
 *   smoke-report [--cwd <项目根>] [--port <N>]
 * 起只绑 127.0.0.1 的静态服务挂载 <cwd>/smoke-out/；打印地址，浏览器打开即看板式报告列表（含每条 flow 的 expected 说明）；
 * Ctrl+C 退出。不依赖 MCP 客户端，给「直接看报告列表 / 发给同事本机看」用。
 */

import { errorMessageOf } from '../src/errors.cjs'
import path from 'node:path'
import { startReportServer } from '../src/mcp/reportServer.cjs'

const USAGE = [
  '用法: smoke-report [--cwd <项目根>] [--port <N>]',
  '  起本机只读报告列表服务（只绑 127.0.0.1，挂载 <cwd>/smoke-out/），打印地址后浏览器打开即可看全部冒烟报告',
  '  --cwd <dir>   项目根（缺省 cwd）',
  '  --port <N>    监听端口（缺省 0 = 随机空闲端口）',
  '  Ctrl+C 退出',
].join('\n')

interface ReportCliArgs {
  cwd: string | null
  port: number
  help: boolean
  error?: string
}

function parseArgs(argv: string[]): ReportCliArgs {
  const parsed: ReportCliArgs = { cwd: null, port: 0, help: false }
  const args = argv.slice()
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--help' || arg === '-h') { parsed.help = true; continue }
    if (arg === '--cwd' || arg.startsWith('--cwd=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]
      if (!value) return { ...parsed, error: '--cwd 需要一个项目根目录路径' }
      parsed.cwd = value
      continue
    }
    if (arg === '--port' || arg.startsWith('--port=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]
      const port = Number(value)
      if (value === undefined || value === '' || !Number.isInteger(port) || port < 0 || port > 65535) {
        return { ...parsed, error: '--port 需要 0–65535 的整数（0 = 随机端口）' }
      }
      parsed.port = port
      continue
    }
    return { ...parsed, error: '未知参数: ' + arg }
  }
  return parsed
}

async function main(argv: string[]): Promise<number | null> {
  const parsed = parseArgs(argv || [])
  if (parsed.error) {
    process.stderr.write('[smoke-report] ' + parsed.error + '\n' + USAGE + '\n')
    return 1
  }
  if (parsed.help) {
    process.stdout.write(USAGE + '\n')
    return 0
  }
  const cwd = path.resolve(parsed.cwd || process.cwd())
  let info: any
  try {
    info = await startReportServer({ cwd, port: parsed.port })
  } catch (err: unknown) {
    process.stderr.write('[smoke-report] 报告列表服务启动失败: ' + errorMessageOf(err) + '\n')
    return 1
  }
  process.stdout.write('[smoke-report] 冒烟报告列表: ' + info.baseUrl + '\n')
  process.stdout.write('[smoke-report] 挂载: ' + info.root + '（只读 · 仅本机 127.0.0.1 · Ctrl+C 退出）\n')
  const stop = (): void => {
    Promise.resolve(info.close()).catch(() => {}).finally(() => process.exit(0))
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  return null
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => {
    if (typeof code === 'number') process.exitCode = code
  }).catch((err: any) => {
    process.stderr.write('[smoke-report] 未捕获错误: ' + (err && err.stack ? err.stack : String(err)) + '\n')
    process.exitCode = 1
  })
}

export { parseArgs, main }
