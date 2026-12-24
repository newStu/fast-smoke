'use strict'
/**
 * Electron 线 --video helper（src/electronVideo.cts）：不起 Electron，helper 层用假帧 / 假
 * CDP session / 假 electronApp 测拼帧、归位与降级路径（通用冒烟流程Electron线录屏方案 P2）。
 * 涉及真 ffmpeg 的用例（拼帧 / 采样兜底成片）在本机 playwright ffmpeg 缺失时跳过。
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { attachElectronVideo, fpsForFrames, stitchFrameFile } = require('../dist/src/electronVideo.cjs')
const { resolvePlaywrightFfmpeg } = require('../dist/src/lib/ffmpeg.cjs')

const FFMPEG_OK = resolvePlaywrightFfmpeg().ok

function tempDir(t, prefix = 'smoke-elecvid-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_err) { /* ignore */ } })
  return dir
}

/** 生成一张 32x32 jpeg：playwright 精简 ffmpeg 无 lavfi / rawvideo，用 Windows System.Drawing 生成（真 mjpeg 帧，假字节编不过）。 */
let cachedJpegFrame = null
async function makeJpegFrame(t) {
  if (!FFMPEG_OK) return null
  if (cachedJpegFrame) return cachedJpegFrame
  const dir = tempDir(t, 'smoke-elecvid-frame-')
  const out = path.join(dir, 'frame.jpg')
  const script = 'Add-Type -AssemblyName System.Drawing;'
    + ' $b=New-Object System.Drawing.Bitmap 32,32;'
    + ' $g=[System.Drawing.Graphics]::FromImage($b); $g.Clear([System.Drawing.Color]::Black);'
    + ' $b.Save("' + out.replace(/\\/g, '/') + '",[System.Drawing.Imaging.ImageFormat]::Jpeg)'
  await new Promise((resolve, reject) => {
    const child = spawn('powershell', ['-NoProfile', '-Command', script], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    let stderr = ''
    child.stderr.on('data', (d) => { stderr += d })
    child.on('error', reject)
    child.on('close', (code) => code === 0 ? resolve() : reject(new Error('gen frame exit ' + code + '\n' + stderr.slice(-400))))
  })
  cachedJpegFrame = fs.readFileSync(out)
  return cachedJpegFrame
}

/** 假 CDP session：记录 send 调用、暴露帧回调。 */
function fakeCDPSession() {
  const calls = []
  let handler = null
  const session = {
    calls,
    on(event, cb) { if (event === 'Page.screencastFrame') handler = cb },
    async send(method, params) {
      calls.push({ method, params })
      if (method === 'Page.startScreencast') throw new Error('start rejected (simulated)')
      return {}
    },
    async detach() { calls.push({ method: 'detach' }); return {} },
    emitFrame(ev) { if (handler) handler(ev) },
  }
  return session
}

const captureStderr = () => {
  const lines = []
  return { lines, write: (msg) => lines.push(msg) }
}

test('fpsForFrames：帧不足 / 墙钟 0 回退 10，正常按平均帧率钳制', () => {
  assert.equal(fpsForFrames([]), 10)
  assert.equal(fpsForFrames([{ ts: 0, bytes: 1 }]), 10)
  assert.equal(fpsForFrames([{ ts: 0, bytes: 1 }, { ts: 0, bytes: 1 }]), 10)
  // 98 帧跨 5000ms → (97*1000)/5000 = 19.4 → 19
  const meta = Array.from({ length: 98 }, (_v, i) => ({ ts: i * (5000 / 97), bytes: 100 }))
  assert.equal(fpsForFrames(meta), 19)
  // 平均 60fps 超上限钳到 30
  const fast = Array.from({ length: 61 }, (_v, i) => ({ ts: i * 1000 / 60, bytes: 1 }))
  assert.equal(fpsForFrames(fast), 30)
  // 平均 0.2fps 钳到下限 1
  const slow = [{ ts: 0, bytes: 1 }, { ts: 5000, bytes: 1 }]
  assert.equal(fpsForFrames(slow), 1)
})

test('stitchFrameFile：真 ffmpeg 把拼接 jpeg 帧文件编成可播放 webm（ffmpeg 缺失时跳过）', { skip: !FFMPEG_OK && 'playwright ffmpeg 未安装' }, async (t) => {
  const jpeg = await makeJpegFrame(t)
  const dir = tempDir(t)
  const frameFile = path.join(dir, '.video-frames.mjpeg')
  fs.writeFileSync(frameFile, Buffer.concat([jpeg, jpeg, jpeg, jpeg]))
  const outFile = path.join(dir, 'video.webm')
  await stitchFrameFile(frameFile, outFile, 10)
  assert.ok(fs.existsSync(outFile))
  assert.ok(fs.statSync(outFile).size > 0)
})

test('attach：CDP 主路线收帧 → finalize 归位 video.webm 并返回相对 POSIX 路径', { skip: !FFMPEG_OK && 'playwright ffmpeg 未安装' }, async (t) => {
  const jpeg = await makeJpegFrame(t)
  const outDir = tempDir(t)
  const session = fakeCDPSession()
  // 只让 startScreencast 成功（fakeCDPSession 默认对 start 抛错，这里用成功版）
  session.send = async function (method, params) {
    session.calls.push({ method, params })
    return {}
  }
  const page = { context: () => ({ newCDPSession: async () => session }) }
  const stderr = captureStderr()
  const video = attachElectronVideo({ page, outDir, cwd: outDir, write: stderr.write })
  await new Promise((resolve) => setTimeout(resolve, 50))
  session.emitFrame({ data: jpeg.toString('base64'), sessionId: 1 })
  session.emitFrame({ data: jpeg.toString('base64'), sessionId: 1 })
  session.emitFrame({ data: jpeg.toString('base64'), sessionId: 1 })
  const rel = await video.finalize()
  assert.equal(rel, 'video.webm')
  assert.ok(fs.existsSync(path.join(outDir, 'video.webm')))
  assert.ok(fs.statSync(path.join(outDir, 'video.webm')).size > 0)
  // 临时帧文件已清
  assert.equal(fs.existsSync(path.join(outDir, '.video-frames.mjpeg')), false)
  // 契约：startScreencast 带 jpeg 格式；finalize 停流 + detach
  const methods = session.calls.map((c) => c.method)
  const start = session.calls.find((c) => c.method === 'Page.startScreencast')
  assert.equal(start.params.format, 'jpeg')
  assert.ok(methods.includes('Page.stopScreencast'))
  assert.ok(methods.includes('detach'))
  assert.ok(session.calls.some((c) => c.method === 'Page.screencastFrameAck' && c.params.sessionId === 1))
  // 幂等：二次 finalize 返回同一结果
  assert.equal(await video.finalize(), 'video.webm')
  assert.deepEqual(stderr.lines, [])
})

test('attach：CDP 抛错且无 electronApp → finalize 返回 null 不抛（降级口径 Q5）', async (t) => {
  const outDir = tempDir(t)
  const page = { context: () => ({ newCDPSession: async () => { throw new Error('no cdp') } }) }
  const stderr = captureStderr()
  // 注入 ffmpeg 就位：本用例验的是 CDP 失败降级路径，不依赖机器是否装了 playwright ffmpeg（CI 未装）
  const video = attachElectronVideo({
    page, outDir, cwd: outDir, write: stderr.write,
    ffmpegCheck: { ok: true, path: 'ffmpeg-fake', hint: '' },
  })
  const rel = await video.finalize()
  assert.equal(rel, null)
  assert.equal(fs.existsSync(path.join(outDir, 'video.webm')), false)
  assert.ok(stderr.lines.join('').includes('--video'))
  assert.ok(stderr.lines.join('').includes('no cdp'))
})

test('attach：ffmpeg 缺失 → 不开录直接降级 video null（浏览器线同款 hint 提示）', async (t) => {
  const outDir = tempDir(t)
  const page = { context: () => ({ newCDPSession: async () => { throw new Error('should not reach') } }) }
  const stderr = captureStderr()
  const video = attachElectronVideo({
    page, outDir, cwd: outDir, write: stderr.write,
    ffmpegCheck: { ok: false, path: '', hint: '未找到 Playwright 录制用 ffmpeg；安装：node node_modules/playwright-core/cli.js install ffmpeg' },
  })
  const rel = await video.finalize()
  assert.equal(rel, null)
  assert.ok(stderr.lines.join('').includes('install ffmpeg'))
  // 没建过 CDP session
  assert.equal(fs.existsSync(path.join(outDir, '.video-frames.mjpeg')), false)
})

test('attach：CDP 抛错退 capturePage 采样兜底 → 照常出片（ffmpeg 缺失时跳过）', { skip: !FFMPEG_OK && 'playwright ffmpeg 未安装' }, async (t) => {
  const jpeg = await makeJpegFrame(t)
  const outDir = tempDir(t)
  const page = {
    context: () => ({ newCDPSession: async () => { throw new Error('no cdp') } }),
    url: () => 'http://127.0.0.1:1/index.html',
  }
  let shots = 0
  const electronApp = {
    evaluate: async (_fn, _url) => { shots += 1; return jpeg.toString('base64') },
  }
  const stderr = captureStderr()
  const video = attachElectronVideo({ page, outDir, electronApp, intervalMs: 15, cwd: outDir, write: stderr.write })
  // 等 ≥2 帧采样落盘（interval 15ms，300ms 足够）
  await new Promise((resolve) => setTimeout(resolve, 300))
  const rel = await video.finalize()
  assert.ok(shots >= 3, '采样兜底确实在跑，shots=' + shots)
  assert.equal(rel, 'video.webm')
  assert.ok(fs.existsSync(path.join(outDir, 'video.webm')))
  assert.equal(fs.existsSync(path.join(outDir, '.video-frames.mjpeg')), false)
})
