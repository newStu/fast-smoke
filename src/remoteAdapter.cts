/**
 * 内置远程环境适配器（远程线，V2）：不起本地服务，headless Edge 直连测试环境 URL。
 * 2026-12-21 BC8 迁 TS（行为零变化）。
 * 入口：bin/run.cjs --url <baseUrl>；未指定 --adapter 时 --url / flow.baseUrl 任一存在即自动启用。
 * 用途：测试同学 / AI 手里没有项目源码与构建产物、只有测试环境地址时跑 flow；
 * 登录态在 flow 里用 setup / input + click 步骤走真登录流程（无头凭据复用不在本期）。
 * preflight 先探可达性：网络不通 / 5xx → env:true + 退出码 2（环境问题），不算功能失败。
 * --video 契约与 testbed / 静态站适配器一致（outDir/video-tmp → close 时归位 video.webm）。
 */

import fs from 'node:fs'
import path from 'node:path'
import { defineAdapter } from './executor.cjs'
import { chromium } from './executors/playwright.cjs'
import { resolvePlaywrightFfmpeg } from './lib/ffmpeg.cjs'
import { probeWithRetry, type ProbeCheckResult, type ProbeOptions } from './lib/preflight.cjs'
import { headersToObject } from './lib/headers.cjs'
import { errorMessageOf } from './errors.cjs'
import type { Browser, BrowserContext, Page } from 'playwright-core'
import type { AdapterLaunchOptions, FlowDefinition } from './types/internal.cjs'

const DEFAULT_VIEWPORT = { width: 1280, height: 720 }

/** 可达性探测（V3 R9）：有限退避重试 + 错误分类 hint；默认 3 次、500ms 退避起步。 */
async function probeReachable(baseUrl: string, options: ProbeOptions = {}): Promise<ProbeCheckResult> {
  return probeWithRetry((url, init) => fetch(url, init), baseUrl, options)
}

interface RemoteAdapterOptions {
  baseUrl?: string
  /** CLI --header 注入的请求头（context 级 extraHTTPHeaders） */
  extraHTTPHeaders?: Record<string, string>
  /** 预检测试注入（尝试次数 / 退避基数 / 超时；CLI 用默认） */
  probeOptions?: ProbeOptions
}

function createRemoteAdapter({ baseUrl, extraHTTPHeaders, probeOptions }: RemoteAdapterOptions = {}) {
  if (typeof baseUrl !== 'string' || !/^[a-z][a-z0-9+.-]*:\/\//i.test(baseUrl)) {
    throw new Error('createRemoteAdapter: baseUrl 必须是带协议的绝对 URL（如 https://test-env.example.com）')
  }
  const resolvedBaseUrl = baseUrl
  return defineAdapter({
    name: 'remote',
    // 远程线通用适配器：flow 可以来自任何项目 / 环境，flow.target 不参与校验
    anyTarget: true,
    baseUrl: resolvedBaseUrl,
    async preflight() {
      return [await probeReachable(resolvedBaseUrl, probeOptions || {})]
    },
    // 签名统一 Record<string, unknown>（RunFlowSharedContext.adapter.launch 契约面），内部一次窄断言取 AdapterLaunchOptions
    async launch(opts: Record<string, unknown> = {}): Promise<{ page: Page; close: () => Promise<void>; baseUrl?: string }> {
      const o = opts as Partial<AdapterLaunchOptions>
      const flow = (o.flow && typeof o.flow === 'object' ? o.flow : {}) as Partial<FlowDefinition>
      const viewport = flow.viewport && flow.viewport.width > 0 && flow.viewport.height > 0
        ? { width: flow.viewport.width, height: flow.viewport.height }
        : DEFAULT_VIEWPORT
      let videoDir: string | null = o.video && o.outDir ? path.join(o.outDir, 'video-tmp') : null
      if (videoDir) {
        const ffmpegCheck = resolvePlaywrightFfmpeg()
        if (!ffmpegCheck.ok) {
          console.error('[smoke] --video 不录制：' + ffmpegCheck.hint)
          videoDir = null
        }
      }
      if (videoDir) fs.mkdirSync(videoDir, { recursive: true })
      const finalizeVideo = () => {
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
      // 登录态（V2）：--storage-state 注入已有登录态（Playwright storageState JSON；V3 R8 也可是
      // 环境变量解析后的对象，见 runFlow）；--save-state 在 close 前存出当前登录态。
      const storageStateRaw: unknown = o.storageState
      const storageState: string | null = typeof storageStateRaw === 'string' && storageStateRaw ? storageStateRaw : null
      const storageStateObject = storageStateRaw && typeof storageStateRaw === 'object' ? storageStateRaw as Record<string, unknown> : null
      const saveState: string | null = typeof o.saveState === 'string' && o.saveState ? o.saveState : null
      if (storageState && !fs.existsSync(storageState)) {
        throw new Error('--storage-state 文件不存在: ' + storageState + '（先跑一遍登录 flow 配合 --save-state 生成）')
      }
      // V3 R8：--header 注入 context 级请求头（适配器创建时给的 + runFlow 透传的合并）
      const mergedHeaders = { ...(extraHTTPHeaders || {}), ...headersToObject(o.extraHTTPHeaders) }
      const hasHeaders = Object.keys(mergedHeaders).length > 0
      const storageStateValue = storageState || storageStateObject
      let browser: Browser | null = null
      let context: BrowserContext | null = null
      try {
        browser = await chromium.launch({
          channel: process.env.SMOKE_RUNNER_CHANNEL || 'msedge',
          headless: true,
        })
        try {
          const contextOptions: Parameters<Browser['newContext']>[0] = { viewport }
          if (storageStateValue) contextOptions.storageState = storageStateValue as typeof contextOptions.storageState
          if (hasHeaders) contextOptions.extraHTTPHeaders = mergedHeaders
          if (videoDir) contextOptions.recordVideo = { dir: videoDir, size: viewport }
          context = await browser.newContext(contextOptions)
        } catch (err) {
          if (!videoDir) throw err
          console.error('[smoke] --video 录制初始化失败，已降级不录制：' + errorMessageOf(err) + '；' + resolvePlaywrightFfmpeg().hint)
          const fallbackOptions: Parameters<Browser['newContext']>[0] = { viewport }
          if (storageStateValue) fallbackOptions.storageState = storageStateValue as typeof fallbackOptions.storageState
          if (hasHeaders) fallbackOptions.extraHTTPHeaders = mergedHeaders
          context = await browser.newContext(fallbackOptions)
        }
        const page = await context.newPage()
        let closed = false
        // close() 闭包里 TS 不保留赋值后的非空收窄，先固引用（close 只在 launch 成功后被调用，均非 null）
        const contextRef = context
        const browserRef = browser
        const close = async () => {
          if (closed) return
          closed = true
          if (saveState) {
            try {
              fs.mkdirSync(path.dirname(saveState), { recursive: true })
              await contextRef.storageState({ path: saveState })
            } catch (err) {
              console.error('[smoke] --save-state 保存失败: ' + errorMessageOf(err))
            }
          }
          try { await contextRef.close() } catch (_err) { /* ignore */ }
          try { await browserRef.close() } catch (_err) { /* ignore */ }
          finalizeVideo()
        }
        // 不在 launch 里 goto：首页导航交给 flow 第一步（远程环境的入口路径由 flow 自己定义）
        return { page, close, baseUrl: resolvedBaseUrl }
      } catch (err) {
        try { if (context) await context.close() } catch (_err) { /* ignore */ }
        try { if (browser) await browser.close() } catch (_err) { /* ignore */ }
        finalizeVideo()
        throw err
      }
    },
  })
}

export { createRemoteAdapter, probeReachable }
export type { ProbeCheckResult as ProbeResult, RemoteAdapterOptions }
