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

const DEFAULT_VIEWPORT = { width: 1280, height: 720 }
const PREFLIGHT_TIMEOUT_MS = 10000

interface ProbeResult {
  check: string
  ok: boolean
  hint: string
}

/** 可达性探测：拿到任何 <500 的 HTTP 响应即视为环境在线；网络错误与 5xx 判环境失败。 */
async function probeReachable(baseUrl: string): Promise<ProbeResult> {
  try {
    const resp = await fetch(baseUrl, { redirect: 'follow', signal: AbortSignal.timeout(PREFLIGHT_TIMEOUT_MS) })
    if (resp.status >= 500) {
      return { check: 'remote.reachable', ok: false, hint: baseUrl + ' 返回 HTTP ' + resp.status + '（网关 / 服务端异常）' }
    }
    return { check: 'remote.reachable', ok: true, hint: 'HTTP ' + resp.status }
  } catch (err: any) {
    const message = err && err.message ? err.message : String(err)
    return { check: 'remote.reachable', ok: false, hint: baseUrl + ' 不可达: ' + message + '（确认地址与网络 / VPN 后重试）' }
  }
}

interface RemoteAdapterOptions {
  baseUrl?: string
}

function createRemoteAdapter({ baseUrl }: RemoteAdapterOptions = {}): any {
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
      return [await probeReachable(resolvedBaseUrl)]
    },
    async launch(opts: any = {}) {
      const flow = opts.flow || {}
      const viewport = flow.viewport && flow.viewport.width > 0 && flow.viewport.height > 0
        ? { width: flow.viewport.width, height: flow.viewport.height }
        : DEFAULT_VIEWPORT
      let videoDir: string | null = opts.video && opts.outDir ? path.join(opts.outDir, 'video-tmp') : null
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
      // 登录态（V2）：--storage-state 注入已有登录态（Playwright storageState JSON）；
      // --save-state 在 close 前存出当前登录态（配合登录 flow / 无验证码的真登录步骤）。
      const storageState: string | null = typeof opts.storageState === 'string' && opts.storageState ? opts.storageState : null
      const saveState: string | null = typeof opts.saveState === 'string' && opts.saveState ? opts.saveState : null
      if (storageState && !fs.existsSync(storageState)) {
        throw new Error('--storage-state 文件不存在: ' + storageState + '（先跑一遍登录 flow 配合 --save-state 生成）')
      }
      let browser: any = null
      let context: any = null
      try {
        browser = await chromium.launch({
          channel: process.env.SMOKE_RUNNER_CHANNEL || 'msedge',
          headless: true,
        })
        try {
          const contextOptions: any = { viewport }
          if (storageState) contextOptions.storageState = storageState
          if (videoDir) contextOptions.recordVideo = { dir: videoDir, size: viewport }
          context = await browser.newContext(contextOptions)
        } catch (err: any) {
          if (!videoDir) throw err
          console.error('[smoke] --video 录制初始化失败，已降级不录制：' + (err && err.message ? err.message : String(err)) + '；' + resolvePlaywrightFfmpeg().hint)
          context = await browser.newContext(storageState ? { viewport, storageState } : { viewport })
        }
        const page = await context.newPage()
        let closed = false
        const close = async () => {
          if (closed) return
          closed = true
          if (saveState) {
            try {
              fs.mkdirSync(path.dirname(saveState), { recursive: true })
              await context.storageState({ path: saveState })
            } catch (err: any) {
              console.error('[smoke] --save-state 保存失败: ' + (err && err.message ? err.message : String(err)))
            }
          }
          try { await context.close() } catch (_err) { /* ignore */ }
          try { await browser.close() } catch (_err) { /* ignore */ }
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
export type { ProbeResult, RemoteAdapterOptions }
