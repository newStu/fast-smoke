'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const FEATURE_BIN = path.join(__dirname, '..', 'dist', 'bin', 'feature.cjs')

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-feature-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const PNG_BYTES = Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001080600000' + '01f15c4890000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082', 'hex')

function fakeReport(flow, overrides = {}) {
  return {
    kind: 'smoke-report', version: 1, flow, target: 'testbed', pass: true, env: false, mode: 'batch',
    envChecks: [], failedStep: null,
    steps: [{ index: 0, op: 'goto', ok: true, ms: 10, detail: 'goto ok', phase: 'steps' }],
    network: { total: 0, requests: [] }, consoleErrors: [],
    screenshots: [`smoke-out/${flow}/final.png`],
    trace: null, video: null, durationMs: 1234, ...overrides,
  }
}

/** 组一个临时项目根：manifest + smoke-out 报告与 final.png。 */
function seedProject(t, withVideo = false) {
  const root = tempDir(t)
  const outDir = path.join(root, 'smoke-out')
  for (const flow of ['point-1', 'point-2']) {
    fs.mkdirSync(path.join(outDir, flow), { recursive: true })
    fs.writeFileSync(path.join(outDir, flow, 'final.png'), PNG_BYTES)
    const report = fakeReport(flow)
    if (withVideo) {
      report.video = `smoke-out/${flow}/video.webm`
      fs.writeFileSync(path.join(outDir, flow, 'video.webm'), 'fakewebm')
    }
    fs.writeFileSync(path.join(outDir, flow + '.json'), JSON.stringify(report))
  }
  const manifest = {
    kind: 'smoke-feature', version: 1, name: 'A功能',
    points: [
      { file: 'point-1', title: '功能点1', desc: '验证主链路', fix: '已补等待' },
      { file: 'point-2', title: '功能点2', desc: '验证空态' },
    ],
    pending: ['视频要不要长期录'],
  }
  fs.writeFileSync(path.join(root, 'a-feature.feature.json'), JSON.stringify(manifest))
  return { root, outDir, manifestPath: 'a-feature.feature.json' }
}

test('feature.cjs：聚合出功能报告 + 各点详情页，验收表格与链接正确', (t) => {
  const { root, outDir, manifestPath } = seedProject(t)
  const result = spawnSync(process.execPath, [FEATURE_BIN, manifestPath], { cwd: root, encoding: 'utf8', timeout: 30000 })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /A功能 功能报告 → smoke-out\/A功能\.feature\.html/)

  const featureHtml = fs.readFileSync(path.join(outDir, 'A功能.feature.html'), 'utf8')
  assert.match(featureHtml, /A功能冒烟/)
  assert.match(featureHtml, /功能点1/)
  assert.match(featureHtml, /data:image\/png;base64,/)
  assert.match(featureHtml, /<a class="more" href="point-1\.report\.html">查看详情/)
  assert.match(featureHtml, /视频要不要长期录/)
  assert.match(featureHtml, /本次冒烟未发现问题/)
  assert.match(featureHtml, /冒烟问题/)
  assert.match(featureHtml, /修复情况/)
  assert.match(featureHtml, /待确定项/)
  assert.match(featureHtml, /data-label="修复情况">已补等待<\/td>/)
  assert.match(featureHtml, /feature-pending-row/)
  assert.match(featureHtml, /（未填写）/) // fixes 缺省占位
  assert.match(featureHtml, /未录制/) // 未带 --video 的报告 → 视频列占位
})

test('feature.cjs：--video 报告带 video 字段时功能行挂视频，缺视频的行显示未录制', (t) => {
  const { root, outDir, manifestPath } = seedProject(t, true)
  const result = spawnSync(process.execPath, [FEATURE_BIN, manifestPath], { cwd: root, encoding: 'utf8', timeout: 30000 })
  assert.equal(result.status, 0, result.stderr)
  const html = fs.readFileSync(path.join(outDir, 'A功能.feature.html'), 'utf8')
  assert.match(html, /<video controls src="point-1\/video\.webm">/)
  assert.match(html, /<video controls src="point-2\/video\.webm">/)
  // 详情页也补产了
  const detail = fs.readFileSync(path.join(outDir, 'point-1.report.html'), 'utf8')
  assert.match(detail, /point-1 冒烟报告/)
})

test('feature.cjs：缺报告的功能点列出并退出 1，不产功能报告', (t) => {
  const { root, outDir, manifestPath } = seedProject(t)
  fs.rmSync(path.join(outDir, 'point-2.json'))
  const result = spawnSync(process.execPath, [FEATURE_BIN, manifestPath], { cwd: root, encoding: 'utf8', timeout: 30000 })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /point-2/)
  assert.equal(fs.existsSync(path.join(outDir, 'A功能.feature.html')), false)
})

test('feature.cjs：坏清单退出 1；--help 退出 0；未知参数退出 2', (t) => {
  const root = tempDir(t)
  fs.writeFileSync(path.join(root, 'bad.json'), JSON.stringify({ kind: 'other' }))
  const bad = spawnSync(process.execPath, [FEATURE_BIN, 'bad.json'], { cwd: root, encoding: 'utf8', timeout: 30000 })
  assert.equal(bad.status, 1)
  const help = spawnSync(process.execPath, [FEATURE_BIN, '--help'], { cwd: root, encoding: 'utf8', timeout: 30000 })
  assert.equal(help.status, 0)
  const unknown = spawnSync(process.execPath, [FEATURE_BIN, 'a.json', '--nope'], { cwd: root, encoding: 'utf8', timeout: 30000 })
  assert.equal(unknown.status, 2)
})
