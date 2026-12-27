#!/usr/bin/env node
/**
 * fast-smoke MCP stdio server。2026-12-21 BC10 迁 TS（行为零变化）：
 *   node node_modules/fast-smoke/bin/mcp.cjs [--cwd <项目根>]
 * 起在项目根 cwd（每项目一实例；--cwd 可把项目根钉死——客户端从仓库根启动、而 MCP 配置属整个仓库时用）；
 * stdin/stdout 走 newline-delimited JSON-RPC 2.0（MCP stdio 传输），
 * 日志只写 stderr（stdout 必须保持纯净协议）。零新依赖：协议层 src/mcp/protocol.cjs + 工具层 src/mcp/tools.cjs。
 * 退出：stdin EOF / SIGINT / SIGTERM → 调 shutdown 钩子（P2 后台 run 子进程清理、报告页服务）后退出 0。
 */

import readline from 'node:readline'
import fs from 'node:fs'
import path from 'node:path'
import { createMcpServer } from '../src/mcp/protocol.cjs'
import { defineMcpTools } from '../src/mcp/tools.cjs'
import type { McpToolDef } from '../src/types/internal.cjs'

const USAGE = '用法: node bin/mcp.cjs [--cwd <项目根>]\n'
  + '  --cwd <dir>   固定项目根（缺省 process.cwd()）；工具的 scripts/flows/ 与 smoke-out/ 都相对它解析\n'

interface McpArgs {
  cwd: string | null
  help: boolean
  error?: string
}

function parseArgs(argv: string[]): McpArgs {
  const parsed: McpArgs = { cwd: null, help: false }
  const args = argv.slice()
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--help' || arg === '-h') { parsed.help = true; continue }
    if (arg === '--cwd' || arg.startsWith('--cwd=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]
      if (!value) return { error: '--cwd 需要一个项目根目录路径', cwd: null, help: false }
      parsed.cwd = value
      continue
    }
    return { error: '未知参数: ' + arg, cwd: null, help: false }
  }
  return parsed
}

function readVersion(): { name: string; version: string } {
  // 兼容 bin/ 与 dist/bin/ 两种运行位置：package.json 恒在包根
  const pkgPath = fs.existsSync(path.join(__dirname, '..', 'package.json'))
    ? path.join(__dirname, '..', 'package.json')
    : path.join(__dirname, '..', '..', 'package.json')
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
    return { name: pkg.name || 'fast-smoke', version: pkg.version || '0.0.0' }
  } catch (_err) {
    return { name: 'fast-smoke', version: '0.0.0' }
  }
}

function createProjectMcpServer({ cwd }: { cwd?: string } = {}): any {
  const projectCwd = path.resolve(cwd || process.cwd())
  const serverInfo = readVersion()
  const ctx = { cwd: projectCwd }
  const tools = defineMcpTools(ctx)
  const server = createMcpServer({ tools, serverInfo, ctx })
  // 工具层挂的清理钩子（关停本机报告页服务；不暴露在 MCP 工具目录里）
  const toolsWithClose = tools as McpToolDef[] & { close?: () => void }
  if (typeof toolsWithClose.close === 'function') server.onShutdown(() => toolsWithClose.close!())
  return { server, ctx, tools, serverInfo }
}

/** 把 readline 流接上 server：逐行处理、顺序串行写回（保证响应顺序）。 */
function attachStdio(server: any, input: NodeJS.ReadableStream, output: NodeJS.WritableStream): Promise<void> {
  let chain: Promise<any> = Promise.resolve()
  const rl = readline.createInterface({ input, crlfDelay: Infinity })
  rl.on('line', (line: string) => {
    if (!line.trim()) return
    chain = chain.then(async () => {
      const response = await server.handleMessage(line)
      if (response !== null && response !== undefined) {
        output.write(response + '\n')
      }
    }).catch((err: any) => {
      process.stderr.write('[smoke-mcp] 处理消息失败: ' + (err && err.stack ? err.stack : String(err)) + '\n')
    })
  })
  return new Promise((resolve) => {
    rl.on('close', () => {
      chain.then(() => resolve())
    })
  })
}

async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const parsed = parseArgs(argv)
  if (parsed.error) {
    process.stderr.write('[smoke-mcp] ' + parsed.error + '\n')
    return 1
  }
  if (parsed.help) {
    process.stdout.write(USAGE)
    return 0
  }
  const projectCwd = path.resolve(parsed.cwd || process.cwd())
  if (!fs.existsSync(projectCwd) || !fs.statSync(projectCwd).isDirectory()) {
    process.stderr.write('[smoke-mcp] --cwd 不是目录: ' + projectCwd + '\n')
    return 1
  }
  const { server } = createProjectMcpServer({ cwd: projectCwd })
  process.stderr.write('[smoke-mcp] ready cwd=' + projectCwd + '\n')
  const done = attachStdio(server, process.stdin, process.stdout)
  const terminate = async (): Promise<void> => {
    await server.shutdown()
    process.exit(0)
  }
  process.once('SIGINT', () => { terminate() })
  process.once('SIGTERM', () => { terminate() })
  await done
  await server.shutdown()
  return 0
}

if (require.main === module) {
  main().then((code) => {
    process.exitCode = code
  }).catch((err: any) => {
    process.stderr.write('[smoke-mcp] 未捕获错误: ' + (err && err.stack ? err.stack : String(err)) + '\n')
    process.exitCode = 1
  })
}

export { parseArgs, createProjectMcpServer, attachStdio, main }
export type { McpArgs }
