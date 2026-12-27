/**
 * MCP 协议层（手写 stdio JSON-RPC 2.0，零新依赖）。2026-12-21 BC9 迁 TS（行为零变化）。
 * 传输无关：handleMessage 吃一行 JSON、吐一行响应（通知 / 非法输入返回 null = 不回）；
 * 工具目录经 createMcpServer 注入，bin/mcp.cjs 只做 stdio 接线。
 * 工具层约定：handler 抛 err.isToolError === true 的错误 → tools/call 回 isError 结果（业务失败）；
 * 其他抛错 → 同样回 isError 但文案带「内部」（协议面不外泄堆栈）。
 */

import type { McpCtx } from '../types/internal.cjs'

const JSONRPC_VERSION = '2.0'
/** 默认协议版本（客户端 initialize 带 protocolVersion 时原样回显，兼容任意客户端版本） */
const DEFAULT_PROTOCOL_VERSION = '2024-11-05'

const ERROR_PARSE = -32700
const ERROR_INVALID_REQUEST = -32600
const ERROR_METHOD_NOT_FOUND = -32601
const ERROR_INVALID_PARAMS = -32602
const ERROR_INTERNAL = -32603

/** JSON-RPC 消息面（handleMessage 解析后使用）。 */
interface McpMessage {
  jsonrpc: string
  id?: unknown
  method: string
  params?: unknown
}

/** 工具级业务失败（如 flow 不存在、报告缺失）：tools/call 回 isError 结果而非协议错误。 */
class McpToolError extends Error {
  isToolError: boolean

  constructor(message: string) {
    super(message)
    this.name = 'McpToolError'
    this.isToolError = true
  }
}

function errorResponse(id: unknown, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: JSONRPC_VERSION, id: id === undefined ? null : id, error: { code, message } }
}

function resultResponse(id: unknown, result: unknown): Record<string, unknown> {
  return { jsonrpc: JSONRPC_VERSION, id, result }
}

interface McpTool {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
  /** MCP tool annotations（readOnlyHint / destructiveHint / idempotentHint / openWorldHint），原样透传 tools/list */
  annotations?: Record<string, boolean>
  handler: (args: Record<string, unknown>, ctx: McpCtx) => unknown
}

/** 工具目录的对外形状：handler 不外泄；annotations 可选透传。 */
function publicToolShape(tool: McpTool): Record<string, unknown> {
  return {
    name: tool.name,
    description: tool.description || '',
    inputSchema: tool.inputSchema || { type: 'object' },
    ...(tool.annotations ? { annotations: tool.annotations } : {}),
  }
}

interface CreateMcpServerArgs {
  tools?: McpTool[]
  serverInfo?: { name: string; version: string }
  ctx?: McpCtx
}

/**
 * 创建 MCP server。tools: [{ name, description, inputSchema, handler(args, ctx) }]；
 * ctx 原样透传给 handler（bin/mcp.cjs 传 { cwd }，测试可传假上下文）。
 * 返回 { handleMessage(text) → Promise<string|null>, onShutdown(fn), shutdown() }。
 */
function createMcpServer({ tools, serverInfo, ctx }: CreateMcpServerArgs): { handleMessage: (text: unknown) => Promise<string | null>; onShutdown: (fn: () => unknown) => void; shutdown: () => Promise<void> } {
  const toolList: McpTool[] = Array.isArray(tools) ? tools : []
  const shutdownHooks: Array<() => unknown> = []
  function onShutdown(fn: unknown): void {
    if (typeof fn === 'function') shutdownHooks.push(fn as () => unknown)
  }
  async function shutdown(): Promise<void> {
    for (const fn of shutdownHooks) {
      try { await fn() } catch (_err) { /* 清理失败不阻断退出 */ }
    }
  }

  async function callTool(message: McpMessage): Promise<string> {
    const params = (message.params && typeof message.params === 'object' && !Array.isArray(message.params)
      ? message.params
      : {}) as Record<string, unknown>
    const tool = toolList.find((t) => t && t.name === params.name)
    if (!tool) {
      return JSON.stringify(errorResponse(message.id, ERROR_INVALID_PARAMS, 'Unknown tool: ' + String(params.name)))
    }
    const args = (params.arguments === undefined ? {} : params.arguments) as Record<string, unknown>
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return JSON.stringify(errorResponse(message.id, ERROR_INVALID_PARAMS, 'arguments 必须是对象'))
    }
    let result: unknown
    try {
      result = await tool.handler(args, ctx as McpCtx)
      return JSON.stringify(resultResponse(message.id, {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      }))
    } catch (err: unknown) {
      const e = err as { message?: string; isToolError?: boolean }
      const text = e && e.isToolError
        ? (e.message || '')
        : '工具执行失败（内部错误）: ' + (e && e.message ? e.message : String(err))
      return JSON.stringify(resultResponse(message.id, {
        content: [{ type: 'text', text }],
        isError: true,
      }))
    }
  }

  async function dispatch(message: McpMessage): Promise<string | null> {
    const isNotification = message.id === undefined
    switch (message.method) {
      case 'initialize': {
        if (isNotification) return null
        const params = (message.params && typeof message.params === 'object' ? message.params : {}) as { protocolVersion?: unknown }
        const requested = typeof params.protocolVersion === 'string' && params.protocolVersion
          ? params.protocolVersion
          : DEFAULT_PROTOCOL_VERSION
        return JSON.stringify(resultResponse(message.id, {
          protocolVersion: requested,
          capabilities: { tools: {} },
          serverInfo: serverInfo || { name: 'fast-smoke', version: '0.0.0' },
        }))
      }
      case 'notifications/initialized':
        return null
      case 'ping':
        if (isNotification) return null
        return JSON.stringify(resultResponse(message.id, {}))
      case 'tools/list':
        if (isNotification) return null
        return JSON.stringify(resultResponse(message.id, { tools: toolList.map(publicToolShape) }))
      case 'tools/call': {
        if (isNotification) return null
        return callTool(message)
      }
      default:
        // 未知通知一律不回（协议约定）；未知请求回 method not found
        if (isNotification) return null
        return JSON.stringify(errorResponse(message.id, ERROR_METHOD_NOT_FOUND, 'Method not found: ' + message.method))
    }
  }

  async function handleMessage(text: unknown): Promise<string | null> {
    if (typeof text !== 'string') return null
    const trimmed = text.trim()
    if (!trimmed) return null
    let message: unknown
    try {
      message = JSON.parse(trimmed)
    } catch (_err) {
      return JSON.stringify(errorResponse(null, ERROR_PARSE, 'Parse error'))
    }
    const candidate = message as Record<string, unknown> | null
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)
      || candidate.jsonrpc !== JSONRPC_VERSION || typeof candidate.method !== 'string') {
      const id = candidate && typeof candidate === 'object' && !Array.isArray(candidate) ? candidate.id : undefined
      return JSON.stringify(errorResponse(id, ERROR_INVALID_REQUEST, 'Invalid Request'))
    }
    try {
      return await dispatch(message as McpMessage)
    } catch (err: unknown) {
      const e = err as { message?: string }
      if ((message as McpMessage).id === undefined) return null
      return JSON.stringify(errorResponse((message as McpMessage).id, ERROR_INTERNAL,
        'Internal error: ' + (e && e.message ? e.message : String(err))))
    }
  }

  return { handleMessage, onShutdown, shutdown }
}

export {
  JSONRPC_VERSION,
  DEFAULT_PROTOCOL_VERSION,
  ERROR_PARSE,
  ERROR_INVALID_REQUEST,
  ERROR_METHOD_NOT_FOUND,
  ERROR_INVALID_PARAMS,
  ERROR_INTERNAL,
  McpToolError,
  createMcpServer,
}
export type { McpTool, CreateMcpServerArgs, McpMessage }
