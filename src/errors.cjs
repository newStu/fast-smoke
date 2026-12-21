'use strict'
/**
 * 错误类型与分类（协议层共用，纯函数）。
 * 职责：SmokeError 统一承载 step-fail 的 reason / expected / actual；把 Playwright 抛出的原始错误
 * 翻译成契约里的错误分类（target-not-found / target-ambiguous / ...），避免 engine 与 executor 各自猜。
 */

const ERROR_KINDS = Object.freeze([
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
])

class SmokeError extends Error {
  constructor(kind, message, info = {}) {
    super(String(message == null ? '' : message))
    this.name = 'SmokeError'
    this.kind = kind
    for (const key of ['expected', 'actual', 'target', 'retried']) {
      if (info[key] !== undefined) this[key] = info[key]
    }
  }
}

class FlowValidationError extends Error {
  constructor(errors) {
    const list = Array.isArray(errors) ? errors : []
    super(`flow 校验失败：\n${list.map((e) => `  - ${e.path || '(root)'}: ${e.message}`).join('\n')}`)
    this.name = 'FlowValidationError'
    this.errors = list
  }
}

/** 去掉 Playwright 错误信息里的 ANSI 颜色码（events / report 里不该带控制字符）。 */
function stripAnsi(text) {
  return String(text == null ? '' : text).replace(/\u001b\[[0-9;]*m/g, '')
}

/**
 * 把任意抛错归一成 SmokeError。
 * timeoutKind 可覆盖 TimeoutError 的归类：页面动作等待超时 → target-not-found；
 * goto 导航超时属于页面错误（传 timeoutKind: 'page-error'）。
 */
function classifyPlaywrightError(err, { target = null, timeoutKind = 'target-not-found' } = {}) {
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

module.exports = {
  ERROR_KINDS,
  SmokeError,
  FlowValidationError,
  classifyPlaywrightError,
  stripAnsi,
}
