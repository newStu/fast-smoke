#!/usr/bin/env node
'use strict'
/**
 * Electron 线录屏 spike（通用冒烟流程Electron线录屏方案 P1，2026-12-23）。
 *
 * 两条路线同一真机场景（hub 编码工作台斜杠面板操作）各录一遍：
 *   路线 A = CDP `Page.startScreencast`（jpeg 帧 + ack，跟随合成器）
 *   路线 B = `webContents.capturePage()` 定时采样（hub 适配器已验证的原生抓帧链路）
 * 拼帧 = playwright 精简 ffmpeg：image2pipe(mjpeg) → libvpx-vp9 → webm（该构建无 vp8 / 无 png 解码器 / 无 libx264，已实测）。
 * 注意：探针在 `HUB_SMOKE_SILENT=1`（离屏哨位窗口）下跑，即真实冒烟条件。
 *
 * 用法：node tools/fast-smoke/scripts/electron-video-spike.cjs [--capture-ms 250] [--idle-ms 1000]
 * 产物：tools/fast-smoke/smoke-out/electron-video-spike/{routeA,routeB}.webm + 汇总 stdout JSON。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')
const { createRequire } = require('module')

const REPO = path.resolve(__dirname, '..', '..', '..')
const HUB = path.join(REPO, 'tools', 'learning-hub')
const OUT_DIR = path.join(__dirname, '..', 'smoke-out', 'electron-video-spike')

const argOf = (name, fallback) => {
  const i = process.argv.indexOf(name)
  return i !== -1 && process.argv[i + 1] != null ? Number(process.argv[i + 1]) : fallback
}
const CAPTURE_MS = argOf('--capture-ms', 250)
const IDLE_MS = argOf('--idle-ms', 1000)

const requireFromFastSmoke = createRequire(path.join(REPO, 'tools', 'fast-smoke', 'package.json'))
const requireFromHub = createRequire(path.join(HUB, 'package.json'))
const { _electron } = requireFromFastSmoke('playwright-core')
const electronPath = requireFromHub('electron')

function ffmpegPath() {
  const cache = path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright')
  const dir = fs.readdirSync(cache).find((d) => /^ffmpeg-\d+$/.test(d))
  if (!dir) throw new Error('playwright ffmpeg 未安装：node tools/fast-smoke/node_modules/playwright-core/cli.js install ffmpeg')
  const exe = path.join(cache, dir, 'ffmpeg-win64.exe')
  if (!fs.existsSync(exe)) throw new Error('ffmpeg exe 缺失：' + exe)
  return exe
}

async function stitch(frames, outFile, fps) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath(), [
      '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', 'pipe:0',
      '-c:v', 'libvpx-vp9', '-b:v', '1M', '-y', outFile,
    ], { stdio: ['pipe', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (d) => { stderr += d })
    // ffmpeg 死掉后的继续写会 EPIPE/EOF，这里兜住，真实错误从 close 的 stderr 看
    child.stdin.on('error', () => {})
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error('ffmpeg exit ' + code + '\n' + stderr.slice(-1200)))
    })
    ;(async () => {
      for (const f of frames) {
        if (!child.stdin.writable) return
        await new Promise((res) => { if (child.stdin.write(f.data)) res(); else child.stdin.once('drain', res) })
      }
      child.stdin.end()
    })().catch(() => {})
  })
}

function webmInfo(file) {
  return new Promise((resolve) => {
    const child = spawn(ffmpegPath(), ['-i', file], { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (d) => { stderr += d })
    child.on('close', () => {
      const dur = /Duration: ([\d:.]+)/.exec(stderr)
      const fps = /([\d.]+) fps/.exec(stderr)
      const size = /frame=\s*(\d+)/.exec(stderr)
      resolve({
        bytes: fs.existsSync(file) ? fs.statSync(file).size : 0,
        duration: dur ? dur[1] : null,
        fps: fps ? Number(fps[1]) : null,
        frames: size ? Number(size[1]) : null,
      })
    })
  })
}

const log = (msg) => process.stderr.write('[spike] ' + msg + '\n')

async function launchHub() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-spike-root-'))
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-spike-ud-'))
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  env.HUB_SMOKE = '1'
  env.HUB_SMOKE_SILENT = '1'
  env.HUB_SMOKE_ROOT = root
  env.HUB_SMOKE_USER_DATA = userData
  log('launching electron…')
  const electronApp = await _electron.launch({
    executablePath: electronPath,
    args: [path.join(HUB, 'scripts', '_smoke-electron-main.cjs'), path.join(HUB, 'scripts', 'smoke-hub-main.cjs')],
    env,
    timeout: 60000,
  })
  log('electron up, waiting first window…')
  const page = await electronApp.firstWindow({ timeout: 60000 })
  log('window got, url=' + page.url() + '，waiting boot…')
  await page.waitForSelector('body:not(.is-booting)', { timeout: 60000 })
  log('boot done')
  return { electronApp, page, root, userData }
}

/** 斜杠面板操作剧本：/ 唤出 → 过滤 → Enter 选中 → 补文案（与 coding-slash-panel 回归同场景） */
async function interact(page) {
  await page.goto(page.url().split('#')[0].split('?')[0] + '?role=coding')
  await page.waitForSelector('[data-testid="coding-composer-input"]', { timeout: 60000, state: 'visible' })
  const t0 = Date.now()
  await page.click('[data-testid="coding-composer-input"]')
  await page.keyboard.type('/', { delay: 80 })
  await page.waitForSelector('[data-testid="coding-slash-menu"]', { timeout: 5000 })
  await page.keyboard.type('sw', { delay: 80 })
  await page.waitForTimeout(600)
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-testid="coding-slash-menu"]', { state: 'hidden', timeout: 3000 })
  await page.keyboard.type(' spike 补充说明', { delay: 50 })
  await page.waitForTimeout(500)
  return Date.now() - t0
}

/** 路线 A：CDP screencast。返回 null = 该路线不可用（newCDPSession 不支持等）。 */
async function probeScreencast(page) {
  let session
  try {
    session = await page.context().newCDPSession(page)
  } catch (err) {
    return { available: false, error: 'newCDPSession: ' + err.message }
  }
  const frames = []
  let ackErrors = 0
  session.on('Page.screencastFrame', (ev) => {
    frames.push({ data: Buffer.from(ev.data, 'base64'), ts: Date.now() })
    session.send('Page.screencastFrameAck', { sessionId: ev.sessionId }).catch(() => { ackErrors++ })
  })
  await session.send('Page.startScreencast', { format: 'jpeg', quality: 70 })
  const t0 = Date.now()
  const driveMs = await interact(page)
  await page.waitForTimeout(IDLE_MS)
  await session.send('Page.stopScreencast').catch(() => {})
  await session.detach().catch(() => {})
  const wallMs = Date.now() - t0
  const intervals = frames.slice(1).map((f, i) => f.ts - frames[i].ts)
  intervals.sort((a, b) => a - b)
  return {
    available: true,
    frames,
    count: frames.length,
    wallMs,
    driveMs,
    medianIntervalMs: intervals.length ? intervals[Math.floor(intervals.length / 2)] : null,
    maxIntervalMs: intervals.length ? intervals[intervals.length - 1] : null,
    ackErrors,
    bytes: frames.reduce((n, f) => n + f.data.length, 0),
  }
}

/** 路线 B：capturePage 定时采样（invalidate 排帧 + capturePage，照抄 hub 适配器链路）。 */
async function probeCapturePage(electronApp, page, intervalMs) {
  const frames = []
  let failed = 0
  const shot = async () => {
    try {
      const url = page.url()
      const b64 = await electronApp.evaluate(async ({ BrowserWindow }, targetUrl) => {
        const win = BrowserWindow.getAllWindows().find((w) => {
          try { return w.webContents.getURL() === targetUrl } catch (_err) { return false }
        }) || BrowserWindow.getAllWindows()[0]
        if (!win) throw new Error('capturePage: 没有可截取的窗口')
        try { win.webContents.invalidate() } catch (_err) { /* ignore */ }
        const image = await win.webContents.capturePage()
        return image.toJPEG(70).toString('base64')
      }, url)
      frames.push({ data: Buffer.from(b64, 'base64'), ts: Date.now() })
    } catch (_err) { failed++ }
  }
  const t0 = Date.now()
  const timer = setInterval(shot, intervalMs)
  await shot()
  const driveMs = await interact(page)
  clearInterval(timer)
  await shot()
  const wallMs = Date.now() - t0
  const intervals = frames.slice(1).map((f, i) => f.ts - frames[i].ts).sort((a, b) => a - b)
  return {
    available: true,
    frames,
    count: frames.length,
    wallMs,
    driveMs,
    medianIntervalMs: intervals.length ? intervals[Math.floor(intervals.length / 2)] : null,
    maxIntervalMs: intervals.length ? intervals[intervals.length - 1] : null,
    failed,
    bytes: frames.reduce((n, f) => n + f.data.length, 0),
  }
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const hub = await launchHub()
  const summary = { captureMs: CAPTURE_MS }
  try {
    // 先跑路线 B（capturePage 采样），再跑路线 A（screencast）——A 挂了不影响 B 出数据
    log('route B (capturePage) start…')
    summary.routeB = await probeCapturePage(hub.electronApp, hub.page, CAPTURE_MS)
    log('route B done: count=' + summary.routeB.count)
    log('route A (screencast) start…')
    summary.routeA = await probeScreencast(hub.page)
    log('route A done: ' + (summary.routeA.available ? 'count=' + summary.routeA.count : 'unavailable: ' + summary.routeA.error))
    log('stitching…')
    const fps = 10
    const routes = [
      ['routeB', summary.routeB, 'routeB.webm'],
      ['routeA', summary.routeA, 'routeA.webm'],
    ]
    for (const [key, probe, file] of routes) {
      if (!probe || !probe.available || !Array.isArray(probe.frames) || probe.frames.length < 2) continue
      const out = path.join(OUT_DIR, file)
      try {
        await stitch(probe.frames, out, fps)
        probe.webm = await webmInfo(out)
      } catch (err) {
        probe.stitchError = String(err.message).slice(0, 400)
      }
      delete probe.frames
    }
  } finally {
    await hub.electronApp.close().catch(() => {})
    fs.rmSync(hub.root, { recursive: true, force: true })
    fs.rmSync(hub.userData, { recursive: true, force: true })
  }
  console.log(JSON.stringify(summary, null, 2))
}

main().catch((err) => { console.error('[spike] FAIL', err); process.exit(1) })
