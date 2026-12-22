/**
 * runner 自带的内部适配器（testbed）：本地静态埋坑页 + 临时 http 服务，离线秒级、零外部前置。2026-12-21 BC10 迁 TS（行为零变化）。
 * 作用：只验共享引擎 + 执行器映射核心（auto-wait / 可见性过滤 / selectOption 宏 / network 捕获 /
 * 超时诊断包 / repeat / CLI）。适配器层能力（Electron 握手、真实应用启动、preflight）不在这里验。
 * 专属：testbed 无前置，preflight 恒过（P1 不调用 preflight，留给 P2a 的报告契约）。
 */

import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { defineAdapter } from '../executor.cjs'
import { chromium } from '../executors/playwright.cjs'
import { resolvePlaywrightFfmpeg } from '../lib/ffmpeg.cjs'

const FIXTURE_PATH = path.join(__dirname, 'fixture.html')
const IFRAME_PAGE_PATH = path.join(__dirname, 'iframe-page.html')
const DEFAULT_VIEWPORT = { width: 1280, height: 720 }

function sendJson(res: http.ServerResponse, status: number, body: any): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(payload)
}

function handler(req: http.IncomingMessage, res: http.ServerResponse): void {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  if (url.pathname === '/' || url.pathname === '/fixture.html') {
    try {
      const html = fs.readFileSync(FIXTURE_PATH, 'utf8')
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(html)
    } catch (err: any) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('fixture read failed: ' + (err && err.message ? err.message : String(err)))
    }
    return
  }
  if (url.pathname === '/iframe-page.html') {
    try {
      const html = fs.readFileSync(IFRAME_PAGE_PATH, 'utf8')
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(html)
    } catch (err: any) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('iframe page read failed: ' + (err && err.message ? err.message : String(err)))
    }
    return
  }
  if (url.pathname === '/api/echo') {
    sendJson(res, 200, { ok: true, q: url.searchParams.get('q') || '' })
    return
  }
  if (url.pathname === '/api/headers') {
    // V3 R8：回显请求头（--header 注入的 context 级头能在这里看到）
    sendJson(res, 200, { ok: true, headers: req.headers })
    return
  }
  if (url.pathname === '/api/iframe-echo') {
    sendJson(res, 200, { ok: true, q: url.searchParams.get('q') || '' })
    return
  }
  if (url.pathname === '/api/mock-target') {
    sendJson(res, 200, { title: '真实标题' })
    return
  }
  if (url.pathname === '/api/slow') {
    setTimeout(() => sendJson(res, 200, { ok: true }), 300)
    return
  }
  // 网络断言线（V3 R2/R4）testbed 端点：依赖序 / 竞速 / 废弃接口 / 自动重试 / 慢面板
  if (url.pathname === '/api/list') {
    sendJson(res, 200, { items: [{ id: 7, title: 'first' }, { id: 8, title: 'second' }] })
    return
  }
  if (url.pathname === '/api/list-slow') {
    setTimeout(() => sendJson(res, 200, { items: [{ id: 7, title: 'slow-first' }] }), 250)
    return
  }
  if (url.pathname === '/api/detail') {
    const id = url.searchParams.get('id') || ''
    sendJson(res, 200, { id, name: 'detail-' + id })
    return
  }
  if (url.pathname === '/api/deprecated-check') {
    sendJson(res, 200, { ok: true, deprecated: true })
    return
  }
  if (url.pathname === '/api/save') {
    sendJson(res, 200, { ok: true })
    return
  }
  if (url.pathname === '/api/panel-a') {
    sendJson(res, 200, { name: 'A' })
    return
  }
  if (url.pathname === '/api/recommend') {
    sendJson(res, 200, { items: ['q1'] })
    return
  }
  sendJson(res, 404, { ok: false, error: 'not found' })
}

module.exports = defineAdapter({
  name: 'testbed',

  async preflight() {
    return [{ check: 'testbed 本地静态页（离线，无前置）', ok: true, hint: '' }]
  },

  async launch(opts: any = {}) {
    const flow = opts.flow || {}
    const viewport = flow.viewport && flow.viewport.width > 0 && flow.viewport.height > 0
      ? { width: flow.viewport.width, height: flow.viewport.height }
      : DEFAULT_VIEWPORT
    // --video（P5）：录制目录放 outDir 下的 video-tmp，close() 里 context 关闭后归位 video.webm
    // 录制前按 Playwright 的 revision/路径规则精确检查 ffmpeg；缺了直接说明原因，不静默降级。
    let videoDir: string | null = opts.video && opts.outDir ? path.join(opts.outDir, 'video-tmp') : null
    if (videoDir) {
      const ffmpegCheck = resolvePlaywrightFfmpeg()
      if (!ffmpegCheck.ok) {
        console.error('[smoke] --video 不录制：' + ffmpegCheck.hint)
        videoDir = null
      }
    }
    if (videoDir) fs.mkdirSync(videoDir, { recursive: true })
    const finalizeVideo = (): void => {
      if (!videoDir) return
      const dir = videoDir
      try {
        const files = fs.readdirSync(dir).filter((f) => f.endsWith('.webm'))
        if (files.length) {
          // Playwright 只在 context 关闭时落定视频；每遍一个文件，取最新归位（repeat 覆盖同一 video.webm）
          const newest = files
            .map((f) => ({ f, m: fs.statSync(path.join(dir, f)).mtimeMs }))
            .sort((a, b) => b.m - a.m)[0]
          fs.renameSync(path.join(dir, newest.f), path.join(dir, '..', 'video.webm'))
        } else {
          console.error('[smoke] --video 未产出 video.webm（录制未启动或失败）')
        }
      } catch (_err) { /* 归位失败按无视频处理 */ }
      try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_err) { /* ignore */ }
    }
    const server = http.createServer(handler)
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    const port = (server.address() as any).port
    // H4（2026-12-21）：并发负载下关闭连接要快——先断 keep-alive 连接再 close，并限时，
    // 避免 --repeat / 并发跑时 server.close 等连接超时拖慢收尾。
    const closeServer = (): Promise<void> => new Promise((resolve) => {
      let done = false
      const finish = (): void => { if (!done) { done = true; clearTimeout(timer); resolve() } }
      const timer = setTimeout(finish, 3000)
      try { if (typeof server.closeAllConnections === 'function') server.closeAllConnections() } catch (_err) { /* ignore */ }
      try { server.close(finish) } catch (_err) { finish() }
    })
    const launchTimeoutMs = Number(process.env.SMOKE_RUNNER_LAUNCH_TIMEOUT_MS) || 60000
    let browser: any = null
    try {
      browser = await chromium.launch({
        channel: process.env.SMOKE_RUNNER_CHANNEL || 'msedge',
        headless: true,
        timeout: launchTimeoutMs,
      })
      let context: any = null
      const extraHeaders = opts.extraHTTPHeaders && typeof opts.extraHTTPHeaders === 'object'
        ? (Array.isArray(opts.extraHTTPHeaders)
          ? Object.fromEntries(opts.extraHTTPHeaders.map((h: any) => [h.name, h.value]))
          : opts.extraHTTPHeaders)
        : null
      const hasHeaders = !!extraHeaders && Object.keys(extraHeaders).length > 0
      try {
        const contextOptions: any = { viewport }
        if (hasHeaders) contextOptions.extraHTTPHeaders = extraHeaders
        if (opts.storageState && typeof opts.storageState === 'object') contextOptions.storageState = opts.storageState
        if (videoDir) contextOptions.recordVideo = { dir: videoDir, size: viewport }
        context = await browser.newContext(contextOptions)
      } catch (err: any) {
        // 录制组件异常（例如 Playwright 找不到自己 revision 的 ffmpeg）→ 降级为不录制，但把原因打出来
        if (!videoDir) throw err
        console.error('[smoke] --video 录制初始化失败，已降级不录制：' + (err && err.message ? err.message : String(err)) + '；' + resolvePlaywrightFfmpeg().hint)
        const fallbackOptions: any = { viewport }
        if (hasHeaders) fallbackOptions.extraHTTPHeaders = extraHeaders
        context = await browser.newContext(fallbackOptions)
      }
      const page = await context.newPage()
      const base = 'http://127.0.0.1:' + port
      await page.goto(base + '/fixture.html', { waitUntil: 'load', timeout: 30000 })
      let closed = false
      const close = async (): Promise<void> => {
        if (closed) return
        closed = true
        try { await context.close() } catch (_err) { /* ignore */ }
        try { await browser.close() } catch (_err) { /* ignore */ }
        finalizeVideo()
        await closeServer()
      }
      return {
        page,
        close,
        baseUrl: base,
      }
    } catch (err) {
      try { if (browser) await browser.close() } catch (_err) { /* ignore */ }
      await closeServer()
      throw err
    }
  },

  /** 模拟 locale 锁：写 localStorage 后 reload 生效（fixture 把值渲染到 #locale-label）。 */
  async castLocale(page: any, locale: string) {
    await page.evaluate((value: string) => {
      try { localStorage.setItem('smoke-testbed-locale', String(value)) } catch (_err) { /* ignore */ }
    }, locale)
    await page.reload({ waitUntil: 'load', timeout: 15000 })
  },
})
