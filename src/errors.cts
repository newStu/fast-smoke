/**
 * 错误类型与分类（协议层共用，纯函数）。2026-12-21 BC6 迁 TS（行为零变化）。
 * 职责：SmokeError 统一承载 step-fail 的 reason / expected / actual；把 Playwright 抛出的原始错误
 * 翻译成契约里的错误分类（target-not-found / target-ambiguous / ...），避免 engine 与 executor 各自猜。
 */

const ERROR_KINDS: readonly string[] = Object.freeze([
  'target-not-found',
  'target-ambiguous',
  'assert-mismatch',
  'request-missing',
  'page-error',
  'target-closed',
  'not-implemented',
  'invalid-url',
  'invalid-mode',
  'selector-suspect',
  'upload-file-missing',
  'no-held-request',
  'response-order-violation',
  'download-timeout',
  'download-mismatch',
  'popup-timeout',
  'page-not-found',
  'drag-failed',
  'clipboard-mismatch',
  'clipboard-denied',
  'dialog-missing',
  'dialog-mismatch',
  'stream-missing',
  'stream-timeout',
  'stream-mismatch',
])

interface SmokeErrorInfo {
  expected?: unknown
  actual?: unknown
  target?: unknown
  retried?: number
  [key: string]: unknown
}

class SmokeError extends Error {
  kind: string
  expected?: unknown
  actual?: unknown
  target?: unknown
  retried?: number
  [key: string]: unknown

  constructor(kind: string, message: unknown, info: SmokeErrorInfo = {}) {
    super(String(message == null ? '' : message))
    this.name = 'SmokeError'
    this.kind = kind
    for (const key of ['expected', 'actual', 'target', 'retried'] as const) {
      if (info[key] !== undefined) (this as unknown as Record<string, unknown>)[key] = info[key]
    }
  }
}

interface FlowValidationIssue {
  path: string
  message: string
}

class FlowValidationError extends Error {
  errors: FlowValidationIssue[]

  constructor(errors: unknown) {
    const list: FlowValidationIssue[] = Array.isArray(errors) ? errors : []
    super(`flow 校验失败：\n${list.map((e) => `  - ${e.path || '(root)'}: ${e.message}`).join('\n')}`)
    this.name = 'FlowValidationError'
    this.errors = list
  }
}

/** 去掉 Playwright 错误信息里的 ANSI 颜色码（events / report 里不该带控制字符）。 */
function stripAnsi(text: unknown): string {
  return String(text == null ? '' : text).replace(/\u001b\[[0-9;]*m/g, '')
}

/**
 * duck-typed 错误消息取值（catch err: unknown 后统一走这里；与 engine/runFlow 的本地 errorMessageOf
 * 同语义——带 message 属性的对象取 message，否则 String(err)。F2 第二批收口 live / remoteAdapter /
 * electronVideo 的 catch 块）。
 */
function errorMessageOf(e: unknown): string {
  const x = e as { message?: string }
  return x && x.message ? x.message : String(e)
}

interface ClassifyOptions {
  target?: unknown
  timeoutKind?: string
}

/**
 * 把任意抛错归一成 SmokeError。
 * timeoutKind 可覆盖 TimeoutError 的归类：页面动作等待超时 → target-not-found；
 * goto 导航超时属于页面错误（传 timeoutKind: 'page-error'）。
 */
function classifyPlaywrightError(err: any, { target = null, timeoutKind = 'target-not-found' }: ClassifyOptions = {}): SmokeError {
  if (err instanceof SmokeError) return err
  const rawMessage = err && err.message ? err.message : String(err)
  const message = stripAnsi(rawMessage).trim()
  const name = err && err.name ? err.name : ''
  const info = { target }

  if (/strict mode violation/i.test(message)) {
    const text = target ? `${message}` : message
    return new SmokeError('target-ambiguous', text, info)
  }
  if (/Target page, context or browser has been closed|Target closed|Browser has been closed/i.test(message)) {
    return new SmokeError('target-closed', message, info)
  }
  if (name === 'TimeoutError' || /Timeout \d+ms exceeded/i.test(message)) {
    return new SmokeError(timeoutKind, message, info)
  }
  return new SmokeError('page-error', message || '未知错误', info)
}

export {
  ERROR_KINDS,
  SmokeError,
  FlowValidationError,
  classifyPlaywrightError,
  stripAnsi,
  errorMessageOf,
}
export type { SmokeErrorInfo, FlowValidationIssue, ClassifyOptions }
