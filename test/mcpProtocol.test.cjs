'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createMcpServer, McpToolError, ERROR_PARSE, ERROR_INVALID_REQUEST, ERROR_METHOD_NOT_FOUND, ERROR_INVALID_PARAMS } = require('../dist/src/mcp/protocol.cjs')

function makeServer(tools, extra = {}) {
  return createMcpServer({ tools, serverInfo: { name: 'fast-smoke', version: '0.1.0' }, ctx: extra.ctx || {} })
}

function send(server, message) {
  return server.handleMessage(JSON.stringify(message))
}

test('mcp protocol：initialize 回显客户端 protocolVersion + tools 能力；notifications/initialized 与未知通知不回', async () => {
  const server = makeServer([])
  const res = JSON.parse(await send(server, {
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } },
  }))
  assert.equal(res.jsonrpc, '2.0')
  assert.equal(res.id, 1)
  assert.equal(res.result.protocolVersion, '2025-03-26')
  assert.deepEqual(res.result.capabilities, { tools: {} })
  assert.equal(res.result.serverInfo.name, 'fast-smoke')

  // 无 protocolVersion 走默认
  const res2 = JSON.parse(await send(server, { jsonrpc: '2.0', id: 2, method: 'initialize', params: {} }))
  assert.equal(res2.result.protocolVersion, '2024-11-05')

  assert.equal(await send(server, { jsonrpc: '2.0', method: 'notifications/initialized' }), null)
  assert.equal(await send(server, { jsonrpc: '2.0', method: 'notifications/whatever' }), null)
  // ping
  assert.deepEqual(JSON.parse(await send(server, { jsonrpc: '2.0', id: 3, method: 'ping' })).result, {})
})

test('mcp protocol：tools/list 只暴露 name/description/inputSchema（+可选 annotations），不外泄 handler', async () => {
  const server = makeServer([
    { name: 't1', description: 'd1', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true }, handler: () => ({}) },
    { name: 't2', handler: () => ({}) },
  ])
  const res = JSON.parse(await send(server, { jsonrpc: '2.0', id: 1, method: 'tools/list' }))
  assert.equal(res.result.tools.length, 2)
  assert.deepEqual(Object.keys(res.result.tools[0]).sort(), ['annotations', 'description', 'inputSchema', 'name'])
  assert.deepEqual(res.result.tools[0].annotations, { readOnlyHint: true })
  assert.deepEqual(Object.keys(res.result.tools[1]).sort(), ['description', 'inputSchema', 'name'])
  assert.equal(res.result.tools[0].name, 't1')
  assert.equal(res.result.tools[1].description, '')
  assert.deepEqual(res.result.tools[1].inputSchema, { type: 'object' })
  assert.equal('handler' in res.result.tools[0], false)
})

test('mcp protocol：tools/call 成功回 content text JSON；参数原样传给 handler', async () => {
  let seen = null
  const ctx = { cwd: '/x' }
  const server = createMcpServer({
    tools: [{ name: 'echo', handler: (args, c) => { seen = { args, c }; return { ok: true, got: args.v } } }],
    ctx,
  })
  const res = JSON.parse(await send(server, { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'echo', arguments: { v: 42 } } }))
  assert.equal(res.id, 7)
  assert.equal(res.result.isError, undefined)
  assert.deepEqual(JSON.parse(res.result.content[0].text), { ok: true, got: 42 })
  assert.deepEqual(seen.args, { v: 42 })
  assert.equal(seen.c, ctx)
  // 省略 arguments → {}
  const res2 = JSON.parse(await send(server, { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'echo' } }))
  assert.deepEqual(JSON.parse(res2.result.content[0].text), { ok: true })
})

test('mcp protocol：工具抛 McpToolError → isError 结果带原文案；内部错误带前缀；未知工具 → invalid params', async () => {
  const server = makeServer([
    { name: 'biz', handler: () => { throw new McpToolError('flow 不存在: scripts/flows/x.json') } },
    { name: 'boom', handler: () => { throw new Error('kaboom') } },
  ])
  const biz = JSON.parse(await send(server, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'biz', arguments: {} } }))
  assert.equal(biz.result.isError, true)
  assert.equal(biz.result.content[0].text, 'flow 不存在: scripts/flows/x.json')
  const boom = JSON.parse(await send(server, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'boom', arguments: {} } }))
  assert.equal(boom.result.isError, true)
  assert.match(boom.result.content[0].text, /内部错误.*kaboom/)
  const unknown = JSON.parse(await send(server, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'nope', arguments: {} } }))
  assert.equal(unknown.error.code, ERROR_INVALID_PARAMS)
  assert.match(unknown.error.message, /Unknown tool: nope/)
  // arguments 非对象
  const badArgs = JSON.parse(await send(server, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'biz', arguments: [] } }))
  assert.equal(badArgs.error.code, ERROR_INVALID_PARAMS)
})

test('mcp protocol：解析失败 / 非法请求 / 未知方法 / 空行', async () => {
  const server = makeServer([])
  const parseErr = JSON.parse(await server.handleMessage('{not json'))
  assert.equal(parseErr.error.code, ERROR_PARSE)
  assert.equal(parseErr.id, null)
  const invalid = JSON.parse(await server.handleMessage('{"foo":1}'))
  assert.equal(invalid.error.code, ERROR_INVALID_REQUEST)
  const invalidVer = JSON.parse(await send(server, { jsonrpc: '1.0', id: 5, method: 'ping' }))
  assert.equal(invalidVer.error.code, ERROR_INVALID_REQUEST)
  assert.equal(invalidVer.id, 5)
  const unknownMethod = JSON.parse(await send(server, { jsonrpc: '2.0', id: 6, method: 'resources/list' }))
  assert.equal(unknownMethod.error.code, ERROR_METHOD_NOT_FOUND)
  assert.equal(await server.handleMessage('   '), null)
})

test('mcp protocol：once 关停钩子按序调用，异常不阻断', async () => {
  const server = makeServer([])
  const calls = []
  server.onShutdown(() => calls.push(1))
  server.onShutdown(() => { calls.push(2); throw new Error('x') })
  server.onShutdown(() => calls.push(3))
  await server.shutdown()
  assert.deepEqual(calls, [1, 2, 3])
})
