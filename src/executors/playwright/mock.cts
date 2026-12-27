/**
 * playwright 执行器 · mock 路由与挂起队列（架构治理方案 F1，自 playwright.cts 拆出）。
 * 职责边界：
 * - mock op：urlPattern 语义（子串 / `/pattern/flags` 正则）转 Playwright RegExp，route.fulfill /
 *   abort / continue / sequence / failTimes / delayMs（命中计划纯函数在 netassert/mockPlan.cjs）；
 *   匹配面扩展（V4 F1）：method / headers / query 不匹配直接透传且不计数；
 * - hold 挂起（V4 F2）：mockRelease 按规则 id 释放队首，flushHeldRequests 收尾统一放行防进程悬挂；
 * - mock 历史记录（报告 R13：规则清单 + 命中次数；clear 后仍保留命中统计）。
 * 监听 / 流量捕获在 networkState.cts；断言判定在 netAssert.cts。
 */

import { SmokeError } from '../../errors.cjs'
import { headersSubsetMatch, querySubsetMatch, parseUrlPattern } from '../../lib/network.cjs'
import { planMockResponse, describeMockRule } from '../../netassert/mockPlan.cjs'
import type { Route } from 'playwright-core'
import type { MockStep, MockReleaseStep, MockRecord, StepContext, SmokeExecutor } from '../../types/internal.cjs'
import type { ExecutorRuntime } from './shared.cjs'
import { delay, readBodyFile, wrap } from './shared.cjs'

export function mockMethods(rt: ExecutorRuntime): Pick<SmokeExecutor, 'mock' | 'mockRelease' | 'flushHeldRequests'> {
  return {
    async mock(op: MockStep, ctx: StepContext): Promise<string> {
      const pattern = String(op.urlPattern)
      if (op.clear) {
        const list = rt.mockRoutes.get(pattern) || []
        for (const item of list) {
          try { await rt.page.unroute(item.matcher, item.handler) } catch (_err) { /* 路由已卸载 */ }
        }
        rt.mockRoutes.delete(pattern)
        for (const record of rt.mockHistory) {
          if (record.urlPattern === pattern && !record.cleared) record.cleared = true
        }
        return 'mock clear ' + pattern
      }
      // 响应体来源：bodyFile 注册期预读（缺失即报 page-error，与旧版一致）；json 直接序列化。
      const bodyCache = new Map<string, { body: Buffer; contentType: string }>()
      const loadBodyFile = (file: string): { body: Buffer; contentType: string } => {
        const cached = bodyCache.get(file)
        if (cached) return cached
        const base = ctx && ctx.cwd ? ctx.cwd : process.cwd()
        const item = readBodyFile(file, base)
        bodyCache.set(file, item)
        return item
      }
      if (op.action === 'fulfill' && op.bodyFile !== undefined) loadBodyFile(op.bodyFile)
      if (Array.isArray(op.sequence)) {
        for (const entry of op.sequence) {
          if (entry && entry.action !== 'abort' && entry.bodyFile !== undefined) loadBodyFile(entry.bodyFile)
        }
      }
      // 自己的 urlPattern 语义（子串 / `/pattern/flags` 正则）转成 Playwright 接受的 RegExp。
      const parsed = parseUrlPattern(pattern)
      let matcher: RegExp
      if (parsed.type === 'regex') {
        matcher = new RegExp(parsed.source, parsed.flags.replace(/[gy]/g, ''))
      } else if (parsed.type === 'substring') {
        const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        matcher = new RegExp(escaped)
      } else {
        // invalid：原实现（.cjs）会把 pattern 当子串（parseUrlPattern 返回 invalid 时走 else 分支）；
        // 行为零变化起见用 any 透传，实际调用前 flowSchema 已 validateUrlPattern（死路径）
        const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        matcher = new RegExp(escaped)
      }
      const action = op.action || (Array.isArray(op.sequence) && op.sequence.length ? 'sequence' : 'fulfill')
      const status = op.status === undefined ? 200 : op.status
      // 命中计数 + 按命中次数分支（V3 R4：delayMs / sequence / failTimes，纯函数 planMockResponse）
      const record: MockRecord = { ...describeMockRule({ ...op, action }), hits: 0, cleared: false }
      rt.mockHistory.push(record)
      let hitIndex = 0
      const handler = async (route: Route): Promise<void> => {
        try {
          const req = typeof route.request === 'function' ? route.request() : null
          // 匹配面扩展（V4 F1）：method / headers / query 是命中的一部分，不匹配直接透传且不计数
          if (op.method !== undefined) {
            const requestMethod = req && typeof req.method === 'function' ? String(req.method() || 'GET').toUpperCase() : 'GET'
            if (requestMethod !== String(op.method).toUpperCase()) { await route.continue(); return }
          }
          if (op.headers !== undefined && Object.keys(op.headers).length > 0) {
            const requestHeaders = req && typeof req.headers === 'function' ? (req.headers() || {}) : {}
            if (!headersSubsetMatch(requestHeaders, op.headers)) { await route.continue(); return }
          }
          if (op.query !== undefined && Object.keys(op.query).length > 0) {
            const requestUrl = req && typeof req.url === 'function' ? req.url() : ''
            if (!querySubsetMatch(requestUrl, op.query)) { await route.continue(); return }
          }
          const plan = planMockResponse(op, hitIndex)
          hitIndex += 1
          record.hits = hitIndex
          const entry = req ? (rt.requestMap.get(req) ?? null) : null
          // occurrence 未到的命中放行真实后端（passthrough）：不计入 mockHit 标注
          if (plan.action === 'passthrough') { await route.continue(); return }
          if (entry) { entry.mockHit = true; entry.mockPattern = pattern }
          // hold（V4 F2）：挂起请求不 fulfill 不 abort，flow 立即继续；由 mockRelease 按 id 释放队首
          if (plan.action === 'hold') {
            const id = String(op.id)
            if (entry) { entry.held = true; entry.heldId = id }
            if (!rt.heldByRule.has(id)) rt.heldByRule.set(id, [])
            rt.heldByRule.get(id)!.push({ route, entry })
            return
          }
          if (plan.delayMs > 0) await delay(plan.delayMs)
          if (plan.action === 'abort') {
            await route.abort()
            return
          }
          if (plan.action === 'continue') {
            // 透传真实后端（V4 F1）：延迟可选，响应体不动
            await route.continue()
            return
          }
          let body: string | Buffer = ''
          let contentType = 'text/plain; charset=utf-8'
          if (plan.json !== undefined) {
            body = JSON.stringify(plan.json)
            contentType = 'application/json; charset=utf-8'
          } else if (plan.bodyFile !== undefined) {
            const loaded = loadBodyFile(plan.bodyFile)
            body = loaded.body
            contentType = loaded.contentType
          }
          await route.fulfill({ status: plan.status, body, contentType })
        } catch (_err) {
          try { await route.abort() } catch (_err2) { /* ignore */ }
        }
      }
      try {
        await rt.page.route(matcher, handler)
      } catch (err) {
        throw wrap(err)
      }
      if (!rt.mockRoutes.has(pattern)) rt.mockRoutes.set(pattern, [])
      rt.mockRoutes.get(pattern)!.push({ matcher, handler, action })
      return 'mock ' + action + ' ' + pattern + (action === 'fulfill' ? ' ' + status : '')
    },

    /** mockRelease（V4 F2）：释放 mock hold 挂起队列的队首请求；带响应字段则伪造响应，否则透传真实后端。 */
    async mockRelease(op: MockReleaseStep, ctx: StepContext): Promise<string> {
      const id = String(op.id)
      const queue = rt.heldByRule.get(id)
      if (!queue || queue.length === 0) {
        throw new SmokeError('no-held-request', 'mockRelease ' + id + ': 该规则当前没有挂起的请求（hold 命中后才可释放）')
      }
      const item = queue.shift()!
      if (queue.length === 0) rt.heldByRule.delete(id)
      if (item.entry) { item.entry.released = true; item.entry.releasedBy = id }
      const hasResponse = op.status !== undefined || op.json !== undefined || op.bodyFile !== undefined
      try {
        if (typeof op.delayMs === 'number' && op.delayMs > 0) await delay(op.delayMs)
        if (hasResponse) {
          let body: string | Buffer = ''
          let contentType = 'text/plain; charset=utf-8'
          if (op.json !== undefined) {
            body = JSON.stringify(op.json)
            contentType = 'application/json; charset=utf-8'
          } else if (op.bodyFile !== undefined) {
            const base = ctx && ctx.cwd ? ctx.cwd : process.cwd()
            const loaded = readBodyFile(String(op.bodyFile), base, 'mockRelease')
            body = loaded.body
            contentType = loaded.contentType
          }
          const fulfillOptions: { status: number; body: string | Buffer; contentType: string; headers?: Record<string, string> } = { status: op.status === undefined ? 200 : op.status, body, contentType }
          if (op.headers !== undefined && Object.keys(op.headers).length > 0) fulfillOptions.headers = op.headers
          await item.route.fulfill(fulfillOptions)
        } else {
          // 无响应配置：透传真实后端（挂起只为了控序，响应体不动）
          await item.route.continue()
        }
      } catch (err) {
        throw wrap(err)
      }
      return 'mockRelease ' + id + (hasResponse ? ' status ' + (op.status === undefined ? 200 : op.status) : '（透传）')
    },

    /** 收尾放行（V4 F2）：flow 结束仍有未释放挂起时统一放行真实后端（防进程悬挂），条目标 released:false。 */
    async flushHeldRequests(): Promise<void> {
      for (const [id, queue] of rt.heldByRule) {
        for (const item of queue) {
          if (item.entry) { item.entry.released = false; item.entry.releasedBy = id }
          try { await item.route.continue() } catch (_err) { /* 页面已关闭时忽略 */ }
        }
      }
      rt.heldByRule.clear()
    },
  }
}
