#!/usr/bin/env node
'use strict'
/**
 * smoke-runner MCP stdio server（拍板 Q1/Q2）：
 *   node tools/smoke-runner/bin/mcp.cjs
 * 起在项目根 cwd（每项目一实例）；stdin/stdout 走 newline-delimited JSON-RPC 2.0（MCP stdio 传输），
 * 日志只写 stderr（stdout 必须保持纯净协议）。零新依赖：协议层 src/mcp/protocol.cjs + 工具层 src/mcp/tools.cjs。
 * 退出：stdin EOF / SIGINT / SIGTERM → 调 shutdown 钩子（P2 后台 run 子进程清理）后退出 0。
 */

const readline = require('node:readline')
const fs = require('node:fs')
const path = require('node:path')
const { createMcpServer } = require('../src/mcp/protocol.cjs')
const { defineMcpTools } = require('../src/mcp/tools.cjs')

function readVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'))
    return { name: 'smoke-runner', version: pkg.version || '0.0.0' }
  } catch (_err) {
    return { name: 'smoke-runner', version: '0.0.0' }
  }
}

function createProjectMcpServer({ cwd } = {}) {
  const projectCwd = path.resolve(cwd || process.cwd())
  const serverInfo = readVersion()
  const ctx = { cwd: projectCwd }
  const tools = defineMcpTools(ctx)
  const server = createMcpServer({ tools, serverInfo, ctx })
  // 工具层挂的清理钩子（关停本机报告页服务；不暴露在 MCP 工具目录里）
  if (typeof tools.close === 'function') server.onShutdown(() => tools.close())
  return { server, ctx, tools, serverInfo }
}

/** 把 readline 流接上 server：逐行处理、顺序串行写回（保证响应顺序）。 */
function attachStdio(server, input, output) {
  let chain = Promise.resolve()
  const rl = readline.createInterface({ input, crlfDelay: Infinity })
  rl.on('line', (line) => {
    if (!line.trim()) return
    chain = chain.then(async () => {
      const response = await server.handleMessage(line)
      if (response !== null && response !== undefined) {
        output.write(response + '\n')
      }
    }).catch((err) => {
      process.stderr.write('[smoke-mcp] 处理消息失败: ' + (err && err.stack ? err.stack : String(err)) + '\n')
    })
  })
  return new Promise((resolve) => {
    rl.on('close', () => {
      chain.then(() => resolve())
    })
  })
}

async function main() {
  const { server } = createProjectMcpServer({ cwd: process.cwd() })
  process.stderr.write('[smoke-mcp] ready cwd=' + process.cwd() + '\n')
  const done = attachStdio(server, process.stdin, process.stdout)
  const terminate = async () => {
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
  }).catch((err) => {
    process.stderr.write('[smoke-mcp] 未捕获错误: ' + (err && err.stack ? err.stack : String(err)) + '\n')
    process.exitCode = 1
  })
}

module.exports = { createProjectMcpServer, attachStdio, main }
