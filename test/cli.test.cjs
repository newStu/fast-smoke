'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { runCliInProcess } = require('../test-support/cliHarness.cjs')
const { resolvePlaywrightFfmpeg } = require('../dist/src/export.cjs')

const TESTBED_ADAPTER = path.join(__dirname, '..', 'dist', 'src', 'testbed', 'adapter.cjs')
const FLOWS_DIR = path.join(__dirname, '..', 'dist', 'src', 'testbed', 'flows')

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-cli-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('CLI：smoke-pass 跑通退出 0，stdout 为 JSONL 事件流，报告与截图落 smoke-out', async (t) => {
  const tmp = tempDir(t)
  const flowPath = path.join(FLOWS_DIR, 'smoke-pass.json')
  const result = await runCliInProcess(['--adapter', TESTBED_ADAPTER, flowPath], tmp)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /\[smoke-run\] smoke-pass PASS exit=0/)
  assert.match(result.stderr, /未生成 HTML 报告：.*--report/)
  const lines = result.stdout.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
  assert.equal(lines[0].type, 'started')
  assert.equal(lines[0].kind, 'smoke-event')
  assert.equal(lines[lines.length - 1].type, 'done')
  assert.equal(lines[lines.length - 1].pass, true)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'smoke-pass', 'smoke-pass.json'), 'utf8'))
  assert.equal(report.pass, true)
  assert.equal(report.kind, 'smoke-report')
  assert.equal('repeat' in report, false)
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out', 'smoke-pass', 'smoke-pass.live.jsonl')))
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out', 'smoke-pass', 'tiny-shot.png')))
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out', 'smoke-pass', 'final.png')))
  const fileLines = fs.readFileSync(path.join(tmp, 'smoke-out', 'smoke-pass', 'smoke-pass.live.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  assert.deepEqual(fileLines, lines)
})

test('CLI：功能失败退出 1（report pass:false + failedStep）', async (t) => {
  const tmp = tempDir(t)
  const result = await runCliInProcess(['--adapter', TESTBED_ADAPTER, path.join(FLOWS_DIR, 'fail-assert.json')], tmp)
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /fail-assert FAIL exit=1 failedStep=1/)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'fail-assert', 'fail-assert.json'), 'utf8'))
  assert.equal(report.pass, false)
  assert.equal(report.env, false)
  assert.equal(report.failedStep, 1)
})

test('CLI：--repeat 3 连跑三遍结论一致（报告 repeat 节 + 事件流带 run）', async (t) => {
  const tmp = tempDir(t)
  const flowPath = path.join(FLOWS_DIR, 'smoke-pass.json')
  const result = await runCliInProcess(['--adapter', TESTBED_ADAPTER, flowPath, '--repeat', '3'], tmp)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /smoke-pass PASS exit=0/)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'smoke-pass', 'smoke-pass.json'), 'utf8'))
  assert.equal(report.pass, true)
  assert.equal(report.repeat.count, 3)
  assert.equal(report.repeat.consistent, true)
  assert.equal(report.repeat.runs.length, 3)
  assert.deepEqual(report.repeat.runs.map((r) => r.run), [0, 1, 2])
  assert.deepEqual(report.repeat.runs.map((r) => r.exitCode), [0, 0, 0])
  assert.equal(report.repeat.steps.length, 4)
  for (const step of report.repeat.steps) {
    assert.ok(step.minMs <= step.maxMs)
    assert.equal(typeof step.op, 'string')
  }
  const events = fs.readFileSync(path.join(tmp, 'smoke-out', 'smoke-pass', 'smoke-pass.live.jsonl'), 'utf8')
    .trim().split('\n').map((line) => JSON.parse(line))
  const starts = events.filter((e) => e.type === 'step-start')
  assert.equal(starts.length, 12)
  assert.deepEqual([...new Set(starts.map((e) => e.run))].sort(), [0, 1, 2])
  assert.equal(events.filter((e) => e.type === 'started').length, 3)
  assert.equal(events.filter((e) => e.type === 'done').length, 3)
  const stdoutEvents = result.stdout.trim().split('\n').map((line) => JSON.parse(line))
  assert.deepEqual(stdoutEvents, events)
})

test('CLI：--dry-run 退出码与报告 mode / pending / suspect 透传', async (t) => {
  const tmp = tempDir(t)
  const ok = await runCliInProcess(['--adapter', TESTBED_ADAPTER, path.join(FLOWS_DIR, 'dry-run-loading.json'), '--dry-run'], tmp)
  assert.equal(ok.status, 0, ok.stderr)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'dry-run-loading', 'dry-run-loading.json'), 'utf8'))
  assert.equal(report.mode, 'dry-run')
  assert.equal(report.pass, true)
  assert.equal(report.pending.length, 1)
  assert.equal(report.pending[0].classification, 'loading')
  assert.equal(report.steps[1].detail, 'would click: found 1 (visible)')

  const bad = await runCliInProcess(['--adapter', TESTBED_ADAPTER, path.join(FLOWS_DIR, 'dry-run-suspect.json'), '--dry-run'], tmp)
  assert.equal(bad.status, 1, bad.stderr)
  const badReport = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'dry-run-suspect', 'dry-run-suspect.json'), 'utf8'))
  assert.equal(badReport.mode, 'dry-run')
  assert.equal(badReport.pass, false)
  assert.equal(badReport.failedStep, 2)
  assert.equal(badReport.steps[2].reason, 'selector-suspect')
})

test('CLI：--trace 产 trace.zip 并写进报告 trace', async (t) => {
  const tmp = tempDir(t)
  const result = await runCliInProcess(['--adapter', TESTBED_ADAPTER, path.join(FLOWS_DIR, 'smoke-pass.json'), '--trace'], tmp)
  assert.equal(result.status, 0, result.stderr)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'smoke-pass', 'smoke-pass.json'), 'utf8'))
  assert.equal(report.trace, 'smoke-out/smoke-pass/trace.zip')
  const zip = path.join(tmp, report.trace)
  assert.ok(fs.existsSync(zip))
  assert.ok(fs.statSync(zip).size > 0)
  const events = fs.readFileSync(path.join(tmp, 'smoke-out', 'smoke-pass', 'smoke-pass.live.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.equal(events[events.length - 1].trace, 'smoke-out/smoke-pass/trace.zip')
})

test('CLI：--video 产 video.webm 并写进报告 video 与 done 事件', async (t) => {
  // 录制前置：Playwright 自己 revision 的 ffmpeg（browsers.json 钉版本，旧目录不算数）
  const ffmpegCheck = resolvePlaywrightFfmpeg()
  if (!ffmpegCheck.ok) {
    // node:test 的 t.skip() 只打跳过标记、不终止函数体：不 return 会继续跑后面的录制断言（CI 无 ffmpeg 必红）
    t.skip(ffmpegCheck.hint + '；跳过录制断言')
    return
  }
  const tmp = tempDir(t)
  const result = await runCliInProcess(['--adapter', TESTBED_ADAPTER, path.join(FLOWS_DIR, 'smoke-pass.json'), '--video'], tmp)
  assert.equal(result.status, 0, result.stderr)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'smoke-pass', 'smoke-pass.json'), 'utf8'))
  assert.equal(report.video, 'smoke-out/smoke-pass/video.webm')
  const video = path.join(tmp, 'smoke-out', 'smoke-pass', 'video.webm')
  assert.ok(fs.existsSync(video))
  assert.ok(fs.statSync(video).size > 0)
  // 临时录制目录已清理
  assert.equal(fs.existsSync(path.join(tmp, 'smoke-out', 'smoke-pass', 'video-tmp')), false)
  const events = fs.readFileSync(path.join(tmp, 'smoke-out', 'smoke-pass', 'smoke-pass.live.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.equal(events[events.length - 1].video, 'smoke-out/smoke-pass/video.webm')
})

test('CLI：不开 --video 时报告 video 为 null 且无视频文件', async (t) => {
  const tmp = tempDir(t)
  const result = await runCliInProcess(['--adapter', TESTBED_ADAPTER, path.join(FLOWS_DIR, 'smoke-pass.json')], tmp)
  assert.equal(result.status, 0, result.stderr)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'smoke-pass', 'smoke-pass.json'), 'utf8'))
  assert.equal(report.video, null)
  assert.equal(fs.existsSync(path.join(tmp, 'smoke-out', 'smoke-pass', 'video.webm')), false)
})

test('CLI：--report 产自包含 HTML 报告（截图内嵌 data URI）', async (t) => {
  const tmp = tempDir(t)
  const result = await runCliInProcess(['--adapter', TESTBED_ADAPTER, path.join(FLOWS_DIR, 'smoke-pass.json'), '--report'], tmp)
  assert.equal(result.status, 0, result.stderr)
  assert.doesNotMatch(result.stderr, /未生成 HTML 报告/)
  const htmlPath = path.join(tmp, 'smoke-out', 'smoke-pass', 'smoke-pass.report.html')
  assert.ok(fs.existsSync(htmlPath))
  const html = fs.readFileSync(htmlPath, 'utf8')
  assert.match(html, /smoke-pass 冒烟报告/)
  assert.match(html, /data-verdict="pass"/)
  assert.match(html, /verdict-label">通过</)
  assert.match(html, /data:image\/png;base64,/)
  assert.match(html, /冒烟场景表格/)
  assert.match(html, /待确定点/)
})

test('CLI：步骤库自动发现 scripts/steps/*.steps.json（use flow 免 --steps；--list-steps 自动扫描）', async (t) => {
  const tmp = tempDir(t)
  fs.mkdirSync(path.join(tmp, 'scripts', 'steps'), { recursive: true })
  fs.mkdirSync(path.join(tmp, 'scripts', 'flows'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'scripts', 'steps', 'demo.steps.json'), JSON.stringify({
    kind: 'smoke-steps',
    version: 1,
    name: 'demo',
    steps: {
      'log-hello': {
        description: '演示步骤：写一条日志',
        steps: [{ op: 'log', message: 'hello from step library' }],
      },
    },
  }))
  fs.writeFileSync(path.join(tmp, 'scripts', 'flows', 'auto-steps.json'), JSON.stringify({
    kind: 'smoke-flow',
    version: 1,
    name: 'auto-steps',
    target: 'testbed',
    steps: [{ use: 'log-hello' }],
  }))

  const listed = await runCliInProcess(['--list-steps'], tmp)
  assert.equal(listed.status, 0, listed.stderr)
  assert.match(listed.stdout, /log-hello/)
  assert.match(listed.stdout, /演示步骤/)

  const result = await runCliInProcess(['--adapter', TESTBED_ADAPTER, 'scripts/flows/auto-steps.json'], tmp)
  assert.equal(result.status, 0, result.stderr)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'tmp', 'auto-steps', 'auto-steps.json'), 'utf8'))
  assert.equal(report.pass, true)
  assert.equal(report.steps.length, 1)
  assert.equal(report.steps[0].op, 'log')

  // 没有任何步骤库时 --list-steps 给明确提示（不是空输出）
  const empty = tempDir(t)
  const none = await runCliInProcess(['--list-steps'], empty)
  assert.equal(none.status, 1)
  assert.match(none.stderr, /未找到步骤库/)
})

test('CLI：--require-steps 测试场景护栏（必须有步骤库，flow 只允许 use + screenshot/log，不允许裸 op）', async (t) => {
  const tmp = tempDir(t)
  fs.mkdirSync(path.join(tmp, 'scripts', 'flows'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'scripts', 'flows', 'raw.json'), JSON.stringify({
    kind: 'smoke-flow', version: 1, name: 'raw', target: 'testbed',
    steps: [{ op: 'log', message: 'raw only' }],
  }))
  const noLib = await runCliInProcess(['--adapter', TESTBED_ADAPTER, '--require-steps', 'scripts/flows/raw.json'], tmp)
  assert.equal(noLib.status, 1)
  assert.match(noLib.stderr, /--require-steps（测试场景）需要步骤库/)

  fs.mkdirSync(path.join(tmp, 'scripts', 'steps'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'scripts', 'steps', 'demo.steps.json'), JSON.stringify({
    kind: 'smoke-steps', version: 1,
    steps: { 'log-hello': { description: '写日志', steps: [{ op: 'log', message: 'hello' }] } },
  }))
  fs.writeFileSync(path.join(tmp, 'scripts', 'flows', 'mixed.json'), JSON.stringify({
    kind: 'smoke-flow', version: 1, name: 'mixed', target: 'testbed',
    steps: [{ use: 'log-hello' }, { op: 'click', target: '#x' }],
  }))
  const mixed = await runCliInProcess(['--adapter', TESTBED_ADAPTER, '--require-steps', 'scripts/flows/mixed.json'], tmp)
  assert.equal(mixed.status, 1)
  assert.match(mixed.stderr, /--require-steps 校验失败/)
  assert.match(mixed.stderr, /steps\[1\]: 测试场景只允许步骤库节点/)
  assert.match(mixed.stderr, /不允许裸 op "click"/)

  fs.writeFileSync(path.join(tmp, 'scripts', 'flows', 'test-ok.json'), JSON.stringify({
    kind: 'smoke-flow', version: 1, name: 'test-ok', target: 'testbed',
    steps: [{ use: 'log-hello' }, { op: 'screenshot', name: 'key-node' }, { op: 'log', message: 'done' }],
  }))
  const ok = await runCliInProcess(['--adapter', TESTBED_ADAPTER, '--require-steps', 'scripts/flows/test-ok.json'], tmp)
  assert.equal(ok.status, 0, ok.stderr)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'tmp', 'test-ok', 'test-ok.json'), 'utf8'))
  assert.equal(report.pass, true)

  // 只有裸 op、没 use：即便有步骤库也不允许
  fs.writeFileSync(path.join(tmp, 'scripts', 'flows', 'no-use.json'), JSON.stringify({
    kind: 'smoke-flow', version: 1, name: 'no-use', target: 'testbed',
    steps: [{ op: 'log', message: 'no use' }],
  }))
  const noUse = await runCliInProcess(['--adapter', TESTBED_ADAPTER, '--require-steps', 'scripts/flows/no-use.json'], tmp)
  assert.equal(noUse.status, 1)
  assert.match(noUse.stderr, /没有任何步骤库节点/)
})

test('CLI：flow 校验失败退出 1 并指出第几个 op，不落报告', async (t) => {
  const tmp = tempDir(t)
  fs.writeFileSync(path.join(tmp, 'bad-flow.json'), JSON.stringify({
    kind: 'smoke-flow',
    version: 1,
    name: 'bad-flow',
    steps: [{ op: 'log', message: 'ok' }, { op: 'teleport' }],
  }))
  const result = await runCliInProcess(['--adapter', TESTBED_ADAPTER, 'bad-flow.json'], tmp)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /flow 校验失败/)
  assert.match(result.stderr, /steps\[1\]\.op/)
  assert.equal(fs.existsSync(path.join(tmp, 'smoke-out', 'bad-flow', 'bad-flow.json')), false)
})

test('CLI：需求子目录 flow 归组落 smoke-out/<slug>/<flow>/；flows 根目录临时 flow 落 smoke-out/tmp/<flow>/', async (t) => {
  const tmp = tempDir(t)
  // 需求子目录 flow：scripts/flows/dispatch/composer.json → smoke-out/dispatch/composer/
  fs.mkdirSync(path.join(tmp, 'scripts', 'flows', 'dispatch'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'scripts', 'flows', 'dispatch', 'composer.json'), JSON.stringify({
    kind: 'smoke-flow', version: 1, name: 'composer', target: 'testbed',
    steps: [{ op: 'log', message: 'grouped' }],
  }))
  const grouped = await runCliInProcess(['--adapter', TESTBED_ADAPTER, 'scripts/flows/dispatch/composer.json'], tmp)
  assert.equal(grouped.status, 0, grouped.stderr)
  assert.match(grouped.stderr, /report=smoke-out\/dispatch\/composer\/composer\.json/)
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out', 'dispatch', 'composer', 'composer.json')))
  assert.equal(fs.existsSync(path.join(tmp, 'smoke-out', 'composer')), false, 'smoke-out 根不长散文件夹')

  // tmp 保留名需求目录拒绝（避免与临时产物混夹）
  fs.mkdirSync(path.join(tmp, 'scripts', 'flows', 'tmp'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'scripts', 'flows', 'tmp', 'x.json'), JSON.stringify({
    kind: 'smoke-flow', version: 1, name: 'x', target: 'testbed', steps: [{ op: 'log', message: 'x' }],
  }))
  const reserved = await runCliInProcess(['--adapter', TESTBED_ADAPTER, 'scripts/flows/tmp/x.json'], tmp)
  assert.equal(reserved.status, 1)
  assert.match(reserved.stderr, /保留名/)
})

test('CLI：--report-style data-table 出数据表版式（列管理器）；--report-columns 临时列；坏键 / 坏配置报错', async (t) => {
  const tmp = tempDir(t)
  fs.mkdirSync(path.join(tmp, 'scripts', 'flows'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'scripts', 'flows', 'export-demo.json'), JSON.stringify({
    kind: 'smoke-flow', version: 1, name: 'export-demo', target: 'testbed',
    expected: '日志步骤输出 demo 文本',
    steps: [{ op: 'log', message: 'demo' }],
  }))

  // 默认 full 版式（现状）
  const full = await runCliInProcess(['--adapter', TESTBED_ADAPTER, 'scripts/flows/export-demo.json', '--report'], tmp)
  assert.equal(full.status, 0, full.stderr)
  const fullHtml = fs.readFileSync(path.join(tmp, 'smoke-out', 'tmp', 'export-demo', 'export-demo.report.html'), 'utf8')
  assert.doesNotMatch(fullHtml, /id="colBtn"/)
  // V2 双产物：full 主报告带「数据表」跳转 + 姊妹数据表文件（互链回主报告）
  assert.match(fullHtml, /href="export-demo\.report\.table\.html"/, 'full 页「数据表」跳转')
  const sibTable = fs.readFileSync(path.join(tmp, 'smoke-out', 'tmp', 'export-demo', 'export-demo.report.table.html'), 'utf8')
  assert.match(sibTable, /id="colBtn"/, '姊妹数据表是表格版式')
  assert.match(sibTable, /href="export-demo\.report\.html"/, '姊妹数据表「完整报告」回链')

  // data-table 版式：同名产物换版式，含列管理器
  const table = await runCliInProcess(['--adapter', TESTBED_ADAPTER, 'scripts/flows/export-demo.json', '--report', '--report-style', 'data-table'], tmp)
  assert.equal(table.status, 0, table.stderr)
  const tableHtml = fs.readFileSync(path.join(tmp, 'smoke-out', 'tmp', 'export-demo', 'export-demo.report.html'), 'utf8')
  assert.match(tableHtml, /id="colBtn"/)
  assert.match(tableHtml, /smokeExport:/)
  assert.match(tableHtml, /"label":"结果"/)
  // V2 双产物：data-table 主文件带「完整报告」跳转 + 姊妹 full 文件（互链回数据表）
  assert.match(tableHtml, /href="export-demo\.report\.full\.html"/, '数据表页「完整报告」跳转')
  const sibFull = fs.readFileSync(path.join(tmp, 'smoke-out', 'tmp', 'export-demo', 'export-demo.report.full.html'), 'utf8')
  assert.doesNotMatch(sibFull, /id="colBtn"/, '姊妹 full 是完整版式')
  assert.match(sibFull, /href="export-demo\.report\.html"/, '姊妹 full「数据表」回链')

  // --report-columns 临时列集：只含所选键
  const cols = await runCliInProcess(['--adapter', TESTBED_ADAPTER, 'scripts/flows/export-demo.json', '--report', '--report-style', 'data-table', '--report-columns', 'flow,pass,durationMs'], tmp)
  assert.equal(cols.status, 0, cols.stderr)
  const colsHtml = fs.readFileSync(path.join(tmp, 'smoke-out', 'tmp', 'export-demo', 'export-demo.report.html'), 'utf8')
  assert.match(colsHtml, /"key":"flow"/)
  assert.match(colsHtml, /"key":"pass"/)
  assert.doesNotMatch(colsHtml, /"key":"op"/)

  // 坏键：报错带合法清单
  const badKey = await runCliInProcess(['--adapter', TESTBED_ADAPTER, 'scripts/flows/export-demo.json', '--report', '--report-style', 'data-table', '--report-columns', 'flow,nope'], tmp)
  assert.equal(badKey.status, 1)
  assert.match(badKey.stderr, /未知列键「nope」/)

  // 项目配置文件：默认列集与版式生效（无 --report-style 时配置也能切版式）
  fs.writeFileSync(path.join(tmp, 'scripts', 'report-export.json'), JSON.stringify({
    kind: 'smoke-export', version: 1,
    html: { style: 'data-table', columns: [{ label: '用例名', value: 'flow' }, { label: '耗时(s)', value: 'durationMs', format: 'seconds' }] },
  }))
  const viaConfig = await runCliInProcess(['--adapter', TESTBED_ADAPTER, 'scripts/flows/export-demo.json', '--report'], tmp)
  assert.equal(viaConfig.status, 0, viaConfig.stderr)
  const configHtml = fs.readFileSync(path.join(tmp, 'smoke-out', 'tmp', 'export-demo', 'export-demo.report.html'), 'utf8')
  assert.match(configHtml, /id="colBtn"/)
  assert.match(configHtml, /"label":"用例名"/)
  assert.doesNotMatch(configHtml, /"key":"pass"/, '配置列集生效（只两列）')

  // 坏配置：明确报错不静默
  fs.writeFileSync(path.join(tmp, 'scripts', 'report-export.json'), JSON.stringify({ kind: 'smoke-export', version: 1, html: { columns: ['nope'] } }))
  const badConfig = await runCliInProcess(['--adapter', TESTBED_ADAPTER, 'scripts/flows/export-demo.json', '--report'], tmp)
  assert.equal(badConfig.status, 1)
  assert.match(badConfig.stderr, /report-export\.json 校验失败/)
})

// ---------- V3 单C R6：--report-name / --out-dir / --env-label ----------
