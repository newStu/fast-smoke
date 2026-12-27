/**
 * playwright 执行器 · 网络断言 op 组（架构治理方案 F1，自 playwright.cts 拆出）。
 * 职责边界：
 * - request op：请求出现等待 / 次数断言（V3 R4 count / atLeast / atMost / not），frame 过滤按
 *   捕获时记录的 frameUrl 精确匹配（V3 R1）；
 * - apiCapture / apiAssert（契约方案）：注册捕获规则 + 对已捕获的真实流量做契约断言（不主动发请求）；
 * - netAssert（expectedChecks phase:'expected'）：order / forbid / paramDep / responseOrder；
 *   锚点挂起中（in-flight 无 finishedAt）等释放完成再判，不把挂起当失败（V4 F2/F5）。
 * 判定纯函数在 netassert/order.cjs / responseOrder.cjs / traffic.cjs；流量捕获与监听在
 * networkState.cts；mock 在 mock.cts。
 */

import { SmokeError } from '../../errors.cjs'
import { redactUrl, recentRequests, countMatchedRequests } from '../../lib/network.cjs'
import { filterRequestsByFrameUrl } from '../../lib/frames.cjs'
import { evaluateOrder, evaluateForbid, evaluateRequestCount, evaluateParamDep, type ParamDepExchangeLookup } from '../../netassert/order.cjs'
import { evaluateResponseOrder } from '../../netassert/responseOrder.cjs'
import { evaluateApiAssert, type ApiAssertSpec } from '../../netassert/traffic.cjs'
import C from '../../constants.cjs'
import type { RequestStep, ApiCaptureStep, ApiAssertStep, NetAssertStep, OrderStep, ForbidStep, ParamDepStep, ResponseOrderStep, StepContext, RequestEntry, TrafficExchange, BudgetViolation } from '../../types/internal.cjs'
import type { ExecutorRuntime } from './shared.cjs'
import type { SmokeExecutor } from '../../types/internal.cjs'
import { delay, timeoutOf, wrap, frameSpecOf, frameTimeoutOf, resolveFrameHandle } from './shared.cjs'

export function netAssertMethods(rt: ExecutorRuntime): Pick<SmokeExecutor, 'request' | 'apiCapture' | 'apiAssert' | 'netAssert'> {
  return {
    async request(op: RequestStep, ctx: StepContext): Promise<string> {
      const timeout = timeoutOf(op.timeout, ctx)
      // frame 过滤（V3 R1）：指定 frame 时只统计该 Frame 内发出的请求（捕获时记录的 frameUrl 精确匹配）
      const frame = await resolveFrameHandle(rt, frameSpecOf(op, ctx), frameTimeoutOf(op, ctx))
      const pool = frame ? filterRequestsByFrameUrl(rt.requests, frame.url()) : rt.requests
      const usesCount = op.count !== undefined || op.atMost !== undefined || op.not === true
      if (!usesCount) {
        const atLeast = op.atLeast === undefined ? 1 : op.atLeast
        const spec = { urlPattern: op.urlPattern, method: op.method, status: op.status }
        const deadline = Date.now() + timeout
        try {
          for (;;) {
            const matched = countMatchedRequests(pool, spec)
            if (matched >= atLeast) return 'request ' + op.urlPattern + ' matched ' + matched
            if (Date.now() >= deadline) {
              throw new SmokeError(
                'request-missing',
                'request 等待超时（timeout=' + timeout + 'ms）: pattern=' + op.urlPattern + ' 期望 ≥' + atLeast + ' 条命中，实际命中 ' + matched + ' 条',
                {
                  target: op.urlPattern,
                  expected: { urlPattern: op.urlPattern, method: op.method === undefined ? null : op.method, status: op.status === undefined ? null : op.status, atLeast },
                  actual: { matched, total: pool.length, requestsTail: recentRequests(pool, C.REQUEST_MISSING_TAIL_LIMIT) },
                },
              )
            }
            await delay(50)
          }
        } catch (err) {
          throw wrap(err)
        }
      }
      // 次数断言（V3 R4）：count 恰好 N / atMost 上限 / not 禁止请求（命中即失败）
      const countSpec = {
        urlPattern: op.urlPattern,
        method: op.method,
        status: op.status,
        ...(op.count !== undefined ? { count: op.count } : {}),
        ...(op.atLeast !== undefined ? { atLeast: op.atLeast } : {}),
        ...(op.atMost !== undefined ? { atMost: op.atMost } : {}),
        ...(op.not === true ? { not: true } : {}),
      }
      const expectedCount = {
        urlPattern: op.urlPattern,
        method: op.method === undefined ? null : op.method,
        status: op.status === undefined ? null : op.status,
        ...(op.count !== undefined ? { count: op.count } : {}),
        ...(op.atLeast !== undefined ? { atLeast: op.atLeast } : {}),
        ...(op.atMost !== undefined ? { atMost: op.atMost } : {}),
        ...(op.not === true ? { not: true } : {}),
      }
      const deadline = Date.now() + timeout
      try {
        for (;;) {
          const result = evaluateRequestCount(pool, countSpec)
          if (result.status === 'pass') return 'request ' + op.urlPattern + ' matched ' + result.matched + (op.not === true ? ' (not)' : '')
          if (result.status === 'fail') {
            throw new SmokeError(result.reason || 'request-count-mismatch', result.detail || ('request 次数断言失败: ' + op.urlPattern), {
              target: op.urlPattern,
              expected: expectedCount,
              actual: { matched: result.matched, total: pool.length, requestsTail: recentRequests(pool, C.REQUEST_MISSING_TAIL_LIMIT) },
            })
          }
          if (Date.now() >= deadline) {
            if (result.matched === 0) {
              throw new SmokeError('request-missing', 'request 等待超时（timeout=' + timeout + 'ms）: pattern=' + op.urlPattern + ' 期望 ' + JSON.stringify(expectedCount) + '，实际命中 0 条', {
                target: op.urlPattern,
                expected: expectedCount,
                actual: { matched: 0, total: pool.length, requestsTail: recentRequests(pool, C.REQUEST_MISSING_TAIL_LIMIT) },
              })
            }
            throw new SmokeError('request-count-mismatch', 'request 次数断言超时（timeout=' + timeout + 'ms）: pattern=' + op.urlPattern + ' 实际命中 ' + result.matched + ' 条，期望 ' + JSON.stringify(expectedCount), {
              target: op.urlPattern,
              expected: expectedCount,
              actual: { matched: result.matched, total: pool.length, requestsTail: recentRequests(pool, C.REQUEST_MISSING_TAIL_LIMIT) },
            })
          }
          await delay(50)
        }
      } catch (err) {
        throw wrap(err)
      }
    },

    /** apiCapture（契约方案）：在 op 执行位置注册捕获规则（作用于其后的响应）。 */
    async apiCapture(op: ApiCaptureStep): Promise<string> {
      rt.ensureCaptureRule({
        ...(op.urlPattern !== undefined ? { urlPattern: String(op.urlPattern) } : { all: true }),
        ...(op.method !== undefined ? { method: String(op.method).toUpperCase() } : {}),
        source: 'apiCapture',
      })
      return 'apiCapture ' + (op.urlPattern !== undefined ? op.urlPattern : '*') + (op.method ? ' ' + String(op.method).toUpperCase() : '')
    },

    /** apiAssert（契约方案）：对已捕获的真实流量做契约断言（不主动发请求）。 */
    async apiAssert(op: ApiAssertStep, ctx: StepContext): Promise<string> {
      const timeout = timeoutOf(op.timeout, ctx)
      rt.ensureCaptureRule({ urlPattern: String(op.urlPattern), source: 'apiAssert', ...(op.method !== undefined ? { method: String(op.method).toUpperCase() } : {}) })
      const atLeast = op.atLeast === undefined ? 1 : op.atLeast
      const mode = op.mode === 'exact' ? 'exact' : 'subset'
      const spec: ApiAssertSpec = {
        urlPattern: op.urlPattern,
        atLeast,
        mode,
        ...(op.method !== undefined ? { method: op.method } : {}),
        ...(op.status !== undefined ? { status: op.status } : {}),
        ...(op.responseJson !== undefined ? { responseJson: op.responseJson } : {}),
        ...(op.requestJson !== undefined ? { requestJson: op.requestJson } : {}),
        ...(op.responseContains !== undefined ? { responseContains: op.responseContains } : {}),
        ...(op.requestContains !== undefined ? { requestContains: op.requestContains } : {}),
        ...(op.headers !== undefined ? { headers: op.headers } : {}),
        ...(op.requestHeaders !== undefined ? { requestHeaders: op.requestHeaders } : {}),
      }
      const assertionCount = ['status', 'responseJson', 'requestJson', 'responseContains', 'requestContains', 'headers', 'requestHeaders']
        .filter((field) => (op as unknown as Record<string, unknown>)[field] !== undefined).length
      const expectedSpec: ApiAssertSpec = {
        urlPattern: op.urlPattern,
        atLeast,
        mode,
        ...(op.method !== undefined ? { method: op.method } : {}),
        ...(op.status !== undefined ? { status: op.status } : {}),
        ...(op.responseJson !== undefined ? { responseJson: op.responseJson } : {}),
        ...(op.requestJson !== undefined ? { requestJson: op.requestJson } : {}),
        ...(op.responseContains !== undefined ? { responseContains: op.responseContains } : {}),
        ...(op.requestContains !== undefined ? { requestContains: op.requestContains } : {}),
        ...(op.headers !== undefined ? { headers: op.headers } : {}),
        ...(op.requestHeaders !== undefined ? { requestHeaders: op.requestHeaders } : {}),
      }
      const deadline = Date.now() + timeout
      try {
        for (;;) {
          await rt.pendingCaptureTasks()
          const evaluation = evaluateApiAssert(rt.trafficExchanges, spec)
          if (evaluation.ok) {
            return 'apiAssert ' + (op.method ? String(op.method).toUpperCase() + ' ' : '') + op.urlPattern +
              ' matched ' + evaluation.matched + ' passed ' + evaluation.passed + ' (' + mode + ', ' + assertionCount + ' assertions)'
          }
          if (Date.now() >= deadline) {
            const requestsTail = recentRequests(rt.requests, C.REQUEST_MISSING_TAIL_LIMIT)
            if (evaluation.matched === 0) {
              throw new SmokeError('api-request-missing', 'apiAssert 等待超时（timeout=' + timeout + 'ms）: 未捕获到匹配请求 ' + op.urlPattern, {
                target: op.urlPattern,
                expected: expectedSpec,
                actual: { matched: 0, passed: 0, requestsTail },
              })
            }
            const latest = (evaluation.latestFailure ?? {}) as { entrySeq?: number; mismatches?: Array<Record<string, unknown>> }
            throw new SmokeError('api-assert-mismatch', 'apiAssert 断言不符（timeout=' + timeout + 'ms）: ' + op.urlPattern +
              ' matched ' + evaluation.matched + ' passed ' + evaluation.passed + '；最近条目 #' + latest.entrySeq +
              ' mismatches=' + JSON.stringify((latest.mismatches || []).slice(0, 5)), {
              target: op.urlPattern,
              expected: expectedSpec,
              actual: { matched: evaluation.matched, passed: evaluation.passed, ...latest },
            })
          }
          await delay(C.API_ASSERT_POLL_MS)
        }
      } catch (err) {
        throw wrap(err)
      }
    },

    /** 网络断言检查 op（expectedChecks phase:'expected'）：order / forbid / paramDep。 */
    async netAssert(op: NetAssertStep, ctx: StepContext): Promise<string> {
      const frame = await resolveFrameHandle(rt, frameSpecOf(op, ctx), frameTimeoutOf(op, ctx))
      const frameUrl = frame ? frame.url() : null
      try {
        if (op.op === 'order') {
          const timeout = timeoutOf(op, ctx)
          const deadline = Date.now() + timeout
          let result = evaluateOrder(rt.requests, { urls: op.urls, strict: op.strict === true, frameUrl })
          // V4 F2：前置锚点挂起中（in-flight 无 finishedAt）等释放完成再判，不把挂起当失败；超时按原语义失败
          while (!result.ok && result.violations.some((v) => v.kind === 'unfinished') && Date.now() < deadline) {
            await delay(C.API_ASSERT_POLL_MS)
            result = evaluateOrder(rt.requests, { urls: op.urls, strict: op.strict === true, frameUrl })
          }
          if (!result.ok) {
            const first = result.violations[0]
            throw new SmokeError('request-order-violation', (first ? first.detail : 'order 违规') + '；实际请求序列: ' + (result.actualSequence.join(' → ') || '(无请求)'), {
              target: op.urls.join(' → '),
              expected: { urls: op.urls, strict: op.strict === true },
              actual: { urls: op.urls, violations: result.violations, actualSequence: result.actualSequence },
            })
          }
          return 'order ok ' + op.urls.join(' → ') + (op.strict === true ? ' (strict)' : '')
        }
        if (op.op === 'forbid') {
          const result = evaluateForbid(rt.requests, { urlPattern: op.urlPattern, method: op.method, frameUrl })
          if (!result.ok) {
            throw new SmokeError('request-forbidden', '禁止请求出现: ' + op.urlPattern + ' 命中 ' + result.matched.length + ' 条；实际请求序列: ' + (result.actualSequence.join(' → ') || '(无请求)'), {
              target: op.urlPattern,
              expected: { urlPattern: op.urlPattern, ...(op.method !== undefined ? { method: op.method } : {}) },
              actual: {
                matchedCount: result.matched.length,
                matched: result.matched.map((entry) => ({ url: redactUrl(entry.url), method: entry.method, status: entry.status, ts: entry.ts })),
                actualSequence: result.actualSequence,
              },
            })
          }
          return 'forbid ok ' + op.urlPattern
        }
        if (op.op === 'paramDep') {
          rt.ensureCaptureRule({ urlPattern: String(op.from), source: 'paramDep.from' })
          rt.ensureCaptureRule({ urlPattern: String(op.request), source: 'paramDep.request' })
          await rt.pendingCaptureTasks()
          const lookup: ParamDepExchangeLookup = {
            responseBodyText: (entry): string | null => {
              const ex = entry.trafficSeq != null ? rt.trafficBySeq.get(entry.trafficSeq) : null
              return ex ? ex.responseBodyText : null
            },
            requestBodyText: (entry): string | null => {
              const ex = entry.trafficSeq != null ? rt.trafficBySeq.get(entry.trafficSeq) : null
              return ex ? ex.requestBodyText : null
            },
          }
          const result = evaluateParamDep(rt.requests, { request: op.request, from: op.from, field: op.field, in: op.in, frameUrl }, lookup)
          if (!result.ok) {
            throw new SmokeError('param-dep-mismatch', result.detail || 'paramDep 失败', {
              target: op.request,
              expected: { request: op.request, from: op.from, field: op.field, in: op.in, value: result.expected },
              actual: result.actual,
            })
          }
          return 'paramDep ok ' + op.from + '.' + op.field + ' → ' + op.request + ' ' + op.in
        }
        if (op.op === 'responseOrder') {
          const timeout = timeoutOf(op, ctx)
          const deadline = Date.now() + timeout
          let result = evaluateResponseOrder(rt.requests, { first: op.first, second: op.second, expect: op.expect })
          // V4 F2/F5：锚点挂起中（无 finishedAt / ts）等释放完成再判，不把 in-flight 当失败
          while (!result.ok && result.violations.some((v) => v.kind === 'unfinished') && Date.now() < deadline) {
            await delay(C.API_ASSERT_POLL_MS)
            result = evaluateResponseOrder(rt.requests, { first: op.first, second: op.second, expect: op.expect })
          }
          if (!result.ok) {
            const first = result.violations[0]
            throw new SmokeError('response-order-violation', (first ? first.detail : 'responseOrder 违规') + '；实际请求序列: ' + (result.actualSequence.join(' → ') || '(无请求)'), {
              target: 'responseOrder ' + op.first.urlPattern + ' → ' + op.second.urlPattern,
              expected: { first: op.first, second: op.second, expect: op.expect },
              actual: { first: result.first, second: result.second, violations: result.violations, actualSequence: result.actualSequence },
            })
          }
          return 'responseOrder ok ' + op.first.urlPattern + ' → ' + op.second.urlPattern
        }
        throw new SmokeError('not-implemented', '未知网络断言检查 op: ' + (op as { op?: string }).op)
      } catch (err) {
        throw wrap(err)
      }
    },
  }
}
