'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const {
  classifyProbeError,
  classifyProbeStatus,
  retryDelayMs,
  probeWithRetry,
} = require('../dist/src/lib/preflight.cjs')

function modelError(code, extra = {}) {
  const err = new Error(extra.message || ('fetch failed ' + code))
  err.cause = { code }
  return Object.assign(err, extra)
}

test('R9 preflight：错误分类——DNS / 连接被拒 / 超时 / TLS / 重置 各给修复 hint 与可重试标记', () => {
  const dns = classifyProbeError(modelError('ENOTFOUND'))
  assert.equal(dns.category, 'dns')
  assert.equal(dns.retryable, false)
  assert.match(dns.hint, /DNS 解析失败/)

  const refused = classifyProbeError(modelError('ECONNREFUSED'))
  assert.equal(refused.category, 'refused')
  assert.equal(refused.retryable, true)
  assert.match(refused.hint, /连接被拒/)

  const timeout = classifyProbeError(modelError('UND_ERR_CONNECT_TIMEOUT'))
  assert.equal(timeout.category, 'timeout')
  assert.equal(timeout.retryable, true)
  assert.match(timeout.hint, /连接超时/)

  const abort = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })
  assert.equal(classifyProbeError(abort).category, 'timeout')

  const tls = classifyProbeError(modelError('DEPTH_ZERO_SELF_SIGNED_CERT'))
  assert.equal(tls.category, 'tls')
  assert.equal(tls.retryable, false)
  assert.match(tls.hint, /TLS \/ 证书错误/)

  const reset = classifyProbeError(modelError('ECONNRESET'))
  assert.equal(reset.category, 'reset')
  assert.equal(reset.retryable, true)

  const other = classifyProbeError(new Error('something odd'))
  assert.equal(other.category, 'other')
  assert.equal(other.retryable, true)
})

test('R9 preflight：HTTP 状态分类——<500 在线（4xx 附网关提示）/ 5xx 网关失败', () => {
  assert.equal(classifyProbeStatus(200).ok, true)
  assert.equal(classifyProbeStatus(200).category, 'ok')

  const notFound = classifyProbeStatus(404)
  assert.equal(notFound.ok, true)
  assert.equal(notFound.category, 'gateway-4xx')
  assert.match(notFound.hint, /HTTP 404/)
  assert.match(notFound.hint, /用户|鉴权|--header/) // 4xx 在线但给修复提示

  const gateway = classifyProbeStatus(502)
  assert.equal(gateway.ok, false)
  assert.equal(gateway.category, 'gateway-5xx')
  assert.match(gateway.hint, /HTTP 502/)
  assert.match(gateway.hint, /网关/)
})

test('R9 preflight：退避计划指数增长（500 → 1000 → 2000）', () => {
  assert.equal(retryDelayMs(0), 500)
  assert.equal(retryDelayMs(1), 1000)
  assert.equal(retryDelayMs(2), 2000)
  assert.equal(retryDelayMs(0, 10), 10)
})

test('R9 preflight：瞬时失败（连接重置 / 5xx）重试后成功', async () => {
  const sleeps = []
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    if (calls < 3) throw modelError('ECONNRESET')
    return { status: 200 }
  }
  const result = await probeWithRetry(fetchImpl, 'http://example.invalid', { attempts: 3, baseDelayMs: 5, sleep: async (ms) => { sleeps.push(ms) } })
  assert.equal(result.check, 'remote.reachable')
  assert.equal(result.ok, true)
  assert.equal(result.attempts, 3)
  assert.equal(calls, 3)
  assert.deepEqual(sleeps, [5, 10])

  // 5xx 重试后恢复
  let statusCalls = 0
  const statusFetch = async () => {
    statusCalls += 1
    return { status: statusCalls === 1 ? 502 : 200 }
  }
  const recovered = await probeWithRetry(statusFetch, 'http://example.invalid', { attempts: 3, baseDelayMs: 5, sleep: async () => {} })
  assert.equal(recovered.ok, true)
  assert.equal(statusCalls, 2)
})

test('R9 preflight：确定性错误（DNS / TLS）不浪费重试；重试耗尽给分类 hint 与次数', async () => {
  let dnsCalls = 0
  const dnsResult = await probeWithRetry(
    async () => { dnsCalls += 1; throw modelError('ENOTFOUND') },
    'http://no-such-host.invalid',
    { attempts: 3, baseDelayMs: 5, sleep: async () => {} },
  )
  assert.equal(dnsResult.ok, false)
  assert.equal(dnsCalls, 1)
  assert.equal(dnsResult.attempts, 1)
  assert.equal(dnsResult.errorCategory, 'dns')
  assert.match(dnsResult.hint, /DNS 解析失败/)

  let gatewayCalls = 0
  const gatewayResult = await probeWithRetry(
    async () => { gatewayCalls += 1; return { status: 503 } },
    'http://example.invalid',
    { attempts: 3, baseDelayMs: 5, sleep: async () => {} },
  )
  assert.equal(gatewayResult.ok, false)
  assert.equal(gatewayCalls, 3)
  assert.match(gatewayResult.hint, /HTTP 503/)
  assert.match(gatewayResult.hint, /已重试 3\/3 次/)
  assert.equal(gatewayResult.errorCategory, 'gateway-5xx')

  // 4xx 视为在线（保持旧行为），附分类但 ok:true
  const four = await probeWithRetry(async () => ({ status: 403 }), 'http://example.invalid', { attempts: 3, baseDelayMs: 5, sleep: async () => {} })
  assert.equal(four.ok, true)
  assert.equal(four.errorCategory, 'gateway-4xx')
})
