/**
 * 远程线 preflight 探测的纯函数（V3 R9），node --test 直测：
 * - 有限退避重试计划（默认共 3 次尝试，500ms 起步逐次加倍）；
 * - 错误分类（DNS / 连接被拒 / 连接超时 / TLS / 连接重置 / 其它）→ 修复 hint；
 * - HTTP 状态分类（<500 视为环境在线；5xx 网关异常失败；4xx 在线但给出网关 / 鉴权提示）；
 * - probeWithRetry：注入 fetch / sleep，便于单测（remoteAdapter 用真实实现包装）。
 * 错误只在「可重试」类别上退避重试；DNS 明确不存在 / TLS 证书 / 4xx 属确定性失败，不浪费重试。
 */

export type ProbeErrorCategory = 'dns' | 'refused' | 'timeout' | 'tls' | 'reset' | 'other'
export type ProbeStatusCategory = 'ok' | 'gateway-4xx' | 'gateway-5xx'

export interface ProbeCheckResult {
  check: string
  ok: boolean
  hint: string
  /** 非默认参数（重试 / 跳过）时附带的诊断信息，按需出现 */
  attempts?: number
  errorCategory?: string
}

export interface ProbeErrorClass {
  category: ProbeErrorCategory
  code: string
  hint: string
  retryable: boolean
}

const DEFAULT_PROBE_ATTEMPTS = 3
const DEFAULT_PROBE_BASE_DELAY_MS = 500
const DEFAULT_PROBE_TIMEOUT_MS = 10000

const DNS_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'EAI_NONAME'])
const TIMEOUT_CODES = new Set(['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'ABORT_ERR'])
const TLS_CODES = new Set([
  'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN',
  'ERR_TLS_CERT_ALTNAME_INVALID', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'CERT_UNTRUSTED', 'ERR_SSL_WRONG_VERSION_NUMBER',
  'EPROTO', 'ERR_TLS_HANDSHAKE_TIMEOUT',
])
const REFUSED_CODES = new Set(['ECONNREFUSED'])
const RESET_CODES = new Set(['ECONNRESET', 'EPIPE'])

/** 从 fetch 错误里取底层 code（undici 把真实原因放 err.cause.code）。 */
function errorCodeOf(err: any): string {
  const candidates = [err, err && err.cause, err && err.cause && err.cause.cause]
  for (const item of candidates) {
    if (!item) continue
    if (typeof item.code === 'string' && item.code) return item.code
    if (typeof item.errno === 'string' && item.errno) return item.errno
  }
  if (err && typeof err.message === 'string') {
    const match = err.message.match(/\b(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|CERT_[A-Z_]+|[A-Z_]*TLS[A-Z_]*|UND_ERR_[A-Z_]+|ABORT_ERR)\b/)
    if (match) return match[1]
  }
  return ''
}

/** 错误分类 + 修复提示。 */
function classifyProbeError(err: any): ProbeErrorClass {
  const code = errorCodeOf(err)
  const name = err && typeof err.name === 'string' ? err.name : ''
  const message = err && err.message ? String(err.message) : String(err)
  const timeoutByAbort = name === 'TimeoutError' || name === 'AbortError' || /aborted due to timeout|timed out/i.test(message)
  if (DNS_CODES.has(code)) {
    return {
      category: 'dns', code, retryable: false,
      hint: 'DNS 解析失败（' + code + '）：确认域名拼写、本机 DNS / hosts，或改用 IP:端口',
    }
  }
  if (TLS_CODES.has(code) || /certificate|self[- ]signed|ssl|tls/i.test(message)) {
    return {
      category: 'tls', code: code || 'TLS', retryable: false,
      hint: 'TLS / 证书错误（' + (code || 'TLS') + '）：确认目标证书有效且受信任，内网自签证书需让系统信任后再跑',
    }
  }
  if (TIMEOUT_CODES.has(code) || timeoutByAbort) {
    return {
      category: 'timeout', code: code || 'TIMEOUT', retryable: true,
      hint: '连接超时（' + (code || 'TIMEOUT') + '）：检查网络 / VPN / 防火墙是否放行目标端口，或稍后重试',
    }
  }
  if (REFUSED_CODES.has(code)) {
    return {
      category: 'refused', code, retryable: true,
      hint: '连接被拒（ECONNREFUSED）：目标端口未监听或服务未启动，确认地址端口与服务状态',
    }
  }
  if (RESET_CODES.has(code)) {
    return {
      category: 'reset', code, retryable: true,
      hint: '连接被重置（' + code + '）：可能是网关抖动或代理拦截，稍后重试或检查代理设置',
    }
  }
  return {
    category: 'other', code: code || 'ERR', retryable: true,
    hint: '网络错误（' + (code || message) + '）：确认地址与网络 / VPN 后重试',
  }
}

/** HTTP 状态分类：<500 视为环境在线（旧行为）；5xx 判环境失败；4xx 在线但附网关 / 鉴权提示。 */
function classifyProbeStatus(status: number): { ok: boolean; category: ProbeStatusCategory; hint: string } {
  if (status >= 500) {
    return {
      ok: false, category: 'gateway-5xx',
      hint: '返回 HTTP ' + status + '（网关 / 服务端异常）：确认服务已起、网关 / 反向代理配置与后端健康检查',
    }
  }
  if (status >= 400) {
    return {
      ok: true, category: 'gateway-4xx',
      hint: 'HTTP ' + status + '（4xx 视为环境在线；若是鉴权网关拦截，用 --header / --storage-state 注入凭据）',
    }
  }
  return { ok: true, category: 'ok', hint: 'HTTP ' + status }
}

/** 第 i 次失败后等待多久再重试（0 起始；指数退避 base * 2^i）。 */
function retryDelayMs(index: number, baseDelayMs = DEFAULT_PROBE_BASE_DELAY_MS): number {
  return Math.max(0, baseDelayMs) * Math.pow(2, Math.max(0, index))
}

export interface ProbeOptions {
  attempts?: number
  baseDelayMs?: number
  timeoutMs?: number
  /** 测试注入：sleep（默认 setTimeout）；fetch 由调用方注入 */
  sleep?: (ms: number) => Promise<void>
}

/**
 * 带有限退避重试的可达性探测。
 * fetchImpl: Playwright/Node fetch 兼容（返回 { status }）。
 * 返回 { check, ok, hint, attempts?, errorCategory? }。
 */
async function probeWithRetry(
  fetchImpl: (url: string, init: any) => Promise<{ status: number }>,
  baseUrl: string,
  options: ProbeOptions = {},
): Promise<ProbeCheckResult> {
  const attempts = Math.max(1, Math.floor(Number(options.attempts) || DEFAULT_PROBE_ATTEMPTS))
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_PROBE_TIMEOUT_MS
  const baseDelay = options.baseDelayMs === undefined ? DEFAULT_PROBE_BASE_DELAY_MS : options.baseDelayMs
  const sleep = options.sleep || ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  let lastHint = ''
  let lastCategory = 'other'
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const resp = await fetchImpl(baseUrl, { redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) })
      const classified = classifyProbeStatus(resp.status)
      if (!classified.ok) {
        // 5xx：按可重试处理（网关重启 / 瞬时 502），重试到上限再判失败
        lastHint = baseUrl + ' ' + classified.hint + '（已重试 ' + attempt + '/' + attempts + ' 次）'
        lastCategory = classified.category
      } else {
        return {
          check: 'remote.reachable',
          ok: true,
          hint: classified.hint,
          ...(attempts > 1 ? { attempts: attempt } : {}),
          ...(classified.category !== 'ok' ? { errorCategory: classified.category } : {}),
        }
      }
    } catch (err: any) {
      const classified = classifyProbeError(err)
      lastCategory = classified.category
      lastHint = baseUrl + ' 不可达: ' + classified.hint + '（' + stripErrorPrefix(err) + '）'
      if (!classified.retryable) {
        // 确定性错误（DNS 不存在 / TLS 证书）不重试，直接报
        return {
          check: 'remote.reachable',
          ok: false,
          hint: lastHint,
          ...(attempts > 1 ? { attempts: attempt } : {}),
          errorCategory: classified.category,
        }
      }
    }
    if (attempt < attempts) await sleep(retryDelayMs(attempt - 1, baseDelay))
  }
  return {
    check: 'remote.reachable',
    ok: false,
    hint: lastHint + '（已重试 ' + attempts + '/' + attempts + ' 次）',
    ...(attempts > 1 ? { attempts } : {}),
    errorCategory: lastCategory,
  }
}

function stripErrorPrefix(err: any): string {
  const message = err && err.message ? String(err.message) : String(err)
  return message.replace(/^Error:\s*/, '')
}

export {
  DEFAULT_PROBE_ATTEMPTS,
  DEFAULT_PROBE_BASE_DELAY_MS,
  DEFAULT_PROBE_TIMEOUT_MS,
  errorCodeOf,
  classifyProbeError,
  classifyProbeStatus,
  retryDelayMs,
  probeWithRetry,
}
