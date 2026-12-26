'use strict'
// V5 功能报告自动聚合：聚合核（aggregateFeature）与 run 收尾入口（autoFeatureReportForRun）单元回归。
// 不起浏览器：报告 / 清单 / 截图全部用假件落临时项目根，只测文件与返回结构。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { aggregateFeature, autoFeatureReportForRun } = require('../dist/src/lib/featureAggregate.cjs')

const PNG_BYTES = Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001080600000' + '01f15c4890000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082', 'hex')

function fakeReport(flow, overrides = {}) {
  return {
    kind: 'smoke-report', version: 1, flow, target: 'testbed', pass: true, env: false, mode: 'batch',
    envChecks: [], failedStep: null,
    steps: [{ index: 0, op: 'goto', ok: true, ms: 10, detail: 'goto ok', phase: 'steps' }],
    network: { total: 0, requests: [] }, consoleErrors: [],
    screenshots: [`smoke-out/g/${flow}/final.png`],
    trace: null, video: null, durationMs: 1234, ...overrides,
  }
}

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-featagg-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** 组 V2 需求子目录项目根：scripts/flows/alpha/{alpha.feature.json, a.json, b.json} + smoke-out 报告。 */
function seedV2Project(t, opts = {}) {
  const root = tempDir(t)
  const outDir = path.join(root, 'smoke-out')
  for (const flow of ['a', 'b']) {
    if (opts.skip === flow) continue
    const flowDir = path.join(outDir, 'alpha', flow)
    fs.mkdirSync(flowDir, { recursive: true })
    fs.writeFileSync(path.join(flowDir, 'final.png'), PNG_BYTES)
    fs.writeFileSync(path.join(flowDir, flow + '.json'), JSON.stringify(fakeReport(flow)))
  }
  fs.mkdirSync(path.join(root, 'scripts', 'flows', 'alpha'), { recursive: true })
  const manifest = {
    kind: 'smoke-feature', version: 1, name: '甲功能',
    description: '两条功能点',
    points: [
      { file: 'a', title: '点A', desc: '验证主链路' },
      { file: 'b', title: '点B', desc: '验证空态' },
    ],
  }
  fs.writeFileSync(path.join(root, 'scripts', 'flows', 'alpha', 'alpha.feature.json'), JSON.stringify(manifest))
  return { root, outDir, manifestRel: 'scripts/flows/alpha/alpha.feature.json' }
}

test('aggregateFeature：V2 需求清单全齐聚合 → <slug>/<slug>.feature.html + 详情同层', (t) => {
  const { root, outDir, manifestRel } = seedV2Project(t)
  const res = aggregateFeature({ cwd: root, manifestPath: manifestRel })
  assert.equal(res.ok, true)
  assert.deepEqual(res.missing, [])
  assert.deepEqual(res.aggregated, ['a', 'b'])
  assert.equal(res.group, 'alpha')
  assert.equal(res.target, path.join(outDir, 'alpha', 'alpha.feature.html'))
  const html = fs.readFileSync(res.target, 'utf8')
  assert.match(html, /甲功能冒烟/)
  assert.match(html, /<a class="more" href="a\/a\.report\.html">查看详情/) // V2 同层相对链接
  assert.doesNotMatch(html, /尚未跑冒烟/)
  assert.doesNotMatch(html, /待跑 </)
})

test('aggregateFeature：严格语义缺报告 → ok:false 列出缺失，不产 HTML', (t) => {
  const { root, outDir, manifestRel } = seedV2Project(t, { skip: 'b' })
  const res = aggregateFeature({ cwd: root, manifestPath: manifestRel })
  assert.equal(res.ok, false)
  assert.equal(res.exitCode, 1)
  assert.match(res.error, /还没有冒烟报告.*b/)
  assert.equal(fs.existsSync(path.join(outDir, 'alpha', 'alpha.feature.html')), false)
})

test('aggregateFeature：allowMissing 宽容语义 → 只聚合已跑点，missing 呈现「尚未跑」', (t) => {
  const { root, outDir, manifestRel } = seedV2Project(t, { skip: 'b' })
  const res = aggregateFeature({ cwd: root, manifestPath: manifestRel, allowMissing: true })
  assert.equal(res.ok, true)
  assert.deepEqual(res.aggregated, ['a'])
  assert.deepEqual(res.missing, ['b'])
  const html = fs.readFileSync(res.target, 'utf8')
  assert.match(html, /尚未跑冒烟/)
  assert.match(html, /feature-missing-row/)
  assert.ok(html.includes('待跑 <span class="mono">1</span>'))
  assert.doesNotMatch(html, /点B/) // 未跑的点不进功能行，只进「尚未跑」行
})

test('aggregateFeature：reportOverrides 命中自定义报告基名（--report-name 场景）', (t) => {
  const { root, outDir, manifestRel } = seedV2Project(t)
  // 把 a 的报告改名（缺省基名报告删掉，模拟 --report-name rename 落盘）
  const renamed = path.join(outDir, 'alpha', 'a', 'a-env-test.json')
  fs.renameSync(path.join(outDir, 'alpha', 'a', 'a.json'), renamed)
  const res = aggregateFeature({
    cwd: root, manifestPath: manifestRel,
    reportOverrides: { a: renamed },
  })
  assert.equal(res.ok, true)
  assert.deepEqual(res.aggregated, ['a', 'b'])
})

test('aggregateFeature：坏清单 / 缺 file 条目 → ok:false 带退出码 1', (t) => {
  const root = tempDir(t)
  fs.writeFileSync(path.join(root, 'bad.json'), JSON.stringify({ kind: 'other' }))
  const bad = aggregateFeature({ cwd: root, manifestPath: 'bad.json' })
  assert.equal(bad.ok, false)
  assert.equal(bad.exitCode, 1)
  fs.writeFileSync(path.join(root, 'nofile.json'), JSON.stringify({ kind: 'smoke-feature', name: 'x', points: [{ title: '缺file' }] }))
  const nofile = aggregateFeature({ cwd: root, manifestPath: 'nofile.json' })
  assert.equal(nofile.ok, false)
  assert.match(nofile.error, /缺 file/)
})

test('autoFeatureReportForRun：清单存在且引用本 flow → 触发聚合，报告带缺失注记', (t) => {
  const { root, outDir } = seedV2Project(t, { skip: 'b' })
  const reportPath = path.join(outDir, 'alpha', 'a', 'a.json')
  const res = autoFeatureReportForRun({ cwd: root, flowPath: path.join(root, 'scripts', 'flows', 'alpha', 'a.json'), group: 'alpha', reportPath })
  assert.equal(res.triggered, true)
  assert.equal(res.ok, true)
  assert.match(res.message, /功能报告 → smoke-out\/alpha\/alpha\.feature\.html（功能点 1，缺 1：b）/)
  const html = fs.readFileSync(res.target, 'utf8')
  assert.match(html, /尚未跑冒烟/)
})

test('autoFeatureReportForRun：不触发面——tmp 组 / 无组 / 清单缺失 / points 未引用', (t) => {
  const { root } = seedV2Project(t)
  const flowPath = path.join(root, 'scripts', 'flows', 'alpha', 'a.json')
  assert.equal(autoFeatureReportForRun({ cwd: root, flowPath, group: null, reportPath: 'x' }).triggered, false)
  assert.equal(autoFeatureReportForRun({ cwd: root, flowPath, group: 'tmp', reportPath: 'x' }).triggered, false)
  // 清单不存在：换一个没有清单的需求组
  assert.equal(autoFeatureReportForRun({ cwd: root, flowPath, group: 'beta', reportPath: 'x' }).triggered, false)
  // 清单存在但引用的是别的 flow（--report-name 场景之外的 flow 名不匹配）
  const noRef = autoFeatureReportForRun({
    cwd: root, flowPath: path.join(root, 'scripts', 'flows', 'alpha', 'c.json'),
    group: 'alpha', reportPath: path.join(root, 'smoke-out', 'alpha', 'c', 'c.json'),
  })
  assert.equal(noRef.triggered, false)
})

test('autoFeatureReportForRun：清单存在但坏 → 触发并回告警文案，不抛异常', (t) => {
  const root = tempDir(t)
  fs.mkdirSync(path.join(root, 'scripts', 'flows', 'gamma'), { recursive: true })
  fs.writeFileSync(path.join(root, 'scripts', 'flows', 'gamma', 'gamma.feature.json'), '{ broken')
  const res = autoFeatureReportForRun({
    cwd: root, flowPath: path.join(root, 'scripts', 'flows', 'gamma', 'g.json'),
    group: 'gamma', reportPath: path.join(root, 'smoke-out', 'gamma', 'g', 'g.json'),
  })
  assert.equal(res.triggered, true)
  assert.equal(res.ok, false)
  assert.match(res.message, /自动聚合失败/)
})
