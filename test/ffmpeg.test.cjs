'use strict'
/**
 * Playwright 录制 ffmpeg 定位：按 browsers.json revision + Playwright browsers 根规则精确检查。
 * 回归点：旧 revision 目录（如 ffmpeg-1011）存在但当前 Playwright 要 1013 时不得误判为可用。
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { resolvePlaywrightFfmpeg, browsersRoot, ffmpegExeName } = require('../dist/src/lib/ffmpeg.cjs')

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-ffmpeg-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function fakePackage(t, revision) {
  const dir = tempDir(t)
  fs.writeFileSync(path.join(dir, 'browsers.json'), JSON.stringify({
    browsers: [{ name: 'chromium', revision: '1255' }, { name: 'ffmpeg', revision: String(revision) }],
  }))
  return dir
}

test('精确匹配 revision：只有旧 ffmpeg-1011 时要 1013 仍判缺失（旧检测会误判可用）', (t) => {
  const packageDir = fakePackage(t, '1013')
  const localAppData = tempDir(t)
  fs.mkdirSync(path.join(localAppData, 'ms-playwright', 'ffmpeg-1011'), { recursive: true })
  fs.writeFileSync(path.join(localAppData, 'ms-playwright', 'ffmpeg-1011', 'ffmpeg-win64.exe'), 'old')
  const check = resolvePlaywrightFfmpeg({
    packageDir,
    env: { LOCALAPPDATA: localAppData },
    platform: 'win32',
    arch: 'x64',
  })
  assert.equal(check.ok, false)
  assert.equal(check.revision, '1013')
  assert.equal(check.path, '')
  assert.match(check.hint, /ffmpeg-1013/)
  assert.match(check.hint, /install ffmpeg/)
})

test('精确匹配 revision：ffmpeg-<revision>/<平台可执行文件> 存在即命中', (t) => {
  const packageDir = fakePackage(t, '1013')
  const localAppData = tempDir(t)
  const exe = path.join(localAppData, 'ms-playwright', 'ffmpeg-1013', 'ffmpeg-win64.exe')
  fs.mkdirSync(path.dirname(exe), { recursive: true })
  fs.writeFileSync(exe, 'bin')
  const check = resolvePlaywrightFfmpeg({
    packageDir,
    env: { LOCALAPPDATA: localAppData },
    platform: 'win32',
    arch: 'x64',
  })
  assert.equal(check.ok, true)
  assert.equal(check.path, exe)
  assert.equal(check.hint, '')
})

test('PLAYWRIGHT_BROWSERS_PATH 覆盖默认目录；0 走包内 .local-browsers', (t) => {
  const packageDir = fakePackage(t, '1013')
  const custom = tempDir(t)
  const exe = path.join(custom, 'ffmpeg-1013', 'ffmpeg-linux')
  fs.mkdirSync(path.dirname(exe), { recursive: true })
  fs.writeFileSync(exe, 'bin')
  const check = resolvePlaywrightFfmpeg({
    packageDir,
    env: { PLAYWRIGHT_BROWSERS_PATH: custom },
    platform: 'linux',
    arch: 'x64',
  })
  assert.equal(check.ok, true)
  assert.equal(check.path, exe)

  const localRoot = path.join(packageDir, '.local-browsers')
  assert.equal(
    browsersRoot({ env: { PLAYWRIGHT_BROWSERS_PATH: '0' }, platform: 'linux', packageDir }),
    localRoot,
  )
  assert.equal(ffmpegExeName('win32', 'x64'), 'ffmpeg-win64.exe')
  assert.equal(ffmpegExeName('darwin', 'arm64'), 'ffmpeg-mac')
  assert.equal(ffmpegExeName('win32', 'arm64'), '')
})

test('默认目录按平台：win32 用 LOCALAPPDATA、linux 用 XDG_CACHE_HOME', () => {
  assert.equal(
    browsersRoot({ env: { LOCALAPPDATA: 'C:/Users/x/AppData/Local' }, platform: 'win32', packageDir: 'p' }),
    path.join('C:/Users/x/AppData/Local', 'ms-playwright'),
  )
  assert.equal(
    browsersRoot({ env: { XDG_CACHE_HOME: '/tmp/xdg' }, platform: 'linux', packageDir: 'p' }),
    path.join('/tmp/xdg', 'ms-playwright'),
  )
})

test('读不到 browsers.json revision 时报缺失而不是抛错', (t) => {
  const packageDir = tempDir(t)
  const check = resolvePlaywrightFfmpeg({ packageDir, env: { LOCALAPPDATA: tempDir(t) }, platform: 'win32', arch: 'x64' })
  assert.equal(check.ok, false)
  assert.equal(check.revision, '')
  assert.match(check.hint, /browsers\.json|install ffmpeg/)
})
