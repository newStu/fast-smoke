'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { parseArgs } = require('../bin/run.cjs')

const RUNNER_BIN = path.join(__dirname, '..', 'bin', 'run.cjs')
const TESTBED_ADAPTER = path.join(__dirname, '..', 'src', 'testbed', 'adapter.cjs')
const FLOWS_DIR = path.join(__dirname, '..', 'src', 'testbed', 'flows')
const EXPORT_PATH = path.join(__dirname, '..', 'src', 'export.cjs')

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-cli-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function runCli(args, cwd) {
  return spawnSync(process.execPath, [RUNNER_BIN, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 60000,
  })
}

test('parseArgs：帮助 / --adapter / --keep / --dry-run / --live / --trace / --control-port / 互斥与错误用法', () => {
  assert.equal(parseArgs(['--help']).help, true)
  const ok = parseArgs(['--adapter', 'a.cjs', 'flow.json', '--keep'])
  assert.equal(ok.error, undefined)
  assert.equal(ok.adapter, 'a.cjs')
  assert.equal(ok.flow, 'flow.json')
  assert.equal(ok.keep, true)
  assert.equal(ok.repeat, 1)
  assert.equal(ok.dryRun, false)
  assert.equal(ok.live, false)
  assert.equal(ok.trace, false)
  assert.equal(ok.video, false)
  assert.equal(parseArgs(['--adapter', 'a.cjs', 'f.json', '--trace', '--video']).video, true)
  assert.equal(parseArgs(['--adapter=a.cjs', '--repeat=3', 'f.json']).repeat, 3)
  assert.equal(parseArgs(['--adapter', 'a.cjs', 'f.json', '--dry-run']).dryRun, true)
  const live = parseArgs(['--adapter', 'a.cjs', 'f.json', '--live', '--control-port', '39999', '--trace'])
  assert.equal(live.live, true)
  assert.equal(live.controlPort, 39999)
  assert.equal(live.trace, true)
  assert.equal(parseArgs(['--adapter', 'a.cjs', 'f.json', '--live', '--control-port=0']).controlPort, 0)
  assert.match(parseArgs(['--adapter', 'a.cjs', 'f.json', '--dry-run', '--live']).error, /不能同时使用/)
  assert.match(parseArgs(['--adapter', 'a.cjs', 'f.json', '--live', '--repeat', '2']).error, /--live 不支持 --repeat/)
  assert.match(parseArgs(['--adapter', 'a.cjs', 'f.json', '--control-port', '39999']).error, /只能与 --live/)
  assert.match(parseArgs(['--adapter', 'a.cjs', 'f.json', '--live', '--control-port', 'abc']).error, /0–65535/)
  assert.match(parseArgs(['flow.json']).error, /缺少 --adapter/)
  assert.match(parseArgs(['--adapter', 'a.cjs']).error, /缺少 <flow.json>/)
  assert.match(parseArgs(['--adapter', 'a.cjs', 'f.json', '--repeat', '0']).error, /--repeat/)
  assert.match(parseArgs(['--adapter', 'a.cjs', 'f.json', '--nope']).error, /未知参数/)
})

test('CLI：smoke-pass 跑通退出 0，stdout 为 JSONL 事件流，报告与截图落 smoke-out', (t) => {
  const tmp = tempDir(t)
  const flowPath = path.join(FLOWS_DIR, 'smoke-pass.json')
  const result = runCli(['--adapter', TESTBED_ADAPTER, flowPath], tmp)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /\[smoke-run\] smoke-pass PASS exit=0/)
  const lines = result.stdout.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
  assert.equal(lines[0].type, 'started')
  assert.equal(lines[0].kind, 'smoke-event')
  assert.equal(lines[lines.length - 1].type, 'done')
  assert.equal(lines[lines.length - 1].pass, true)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'smoke-pass.json'), 'utf8'))
  assert.equal(report.pass, true)
  assert.equal(report.kind, 'smoke-report')
  assert.equal('repeat' in report, false)
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out', 'smoke-pass.live.jsonl')))
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out', 'smoke-pass', 'tiny-shot.png')))
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out', 'smoke-pass', 'final.png')))
  const fileLines = fs.readFileSync(path.join(tmp, 'smoke-out', 'smoke-pass.live.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  assert.deepEqual(fileLines, lines)
})

test('CLI：功能失败退出 1（report pass:false + failedStep）', (t) => {
  const tmp = tempDir(t)
  const result = runCli(['--adapter', TESTBED_ADAPTER, path.join(FLOWS_DIR, 'fail-assert.json')], tmp)
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /fail-assert FAIL exit=1 failedStep=1/)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'fail-assert.json'), 'utf8'))
  assert.equal(report.pass, false)
  assert.equal(report.env, false)
  assert.equal(report.failedStep, 1)
})

test('CLI：适配器启动失败退出 2（env:true + envChecks 清单）', (t) => {
  const tmp = tempDir(t)
  const adapterPath = path.join(tmp, 'bad-adapter.cjs')
  fs.writeFileSync(adapterPath, [
    "'use strict'",
    "const { defineAdapter } = require(" + JSON.stringify(EXPORT_PATH) + ')',
    'module.exports = defineAdapter({ name: "bad", async launch() { throw new Error("edge not available") } })',
  ].join('\n'))
  fs.writeFileSync(path.join(tmp, 'flow.json'), JSON.stringify({
    kind: 'smoke-flow',
    version: 1,
    name: 'env-fail',
    target: 'bad',
    steps: [{ op: 'log', message: 'x' }],
  }))
  const result = runCli(['--adapter', 'bad-adapter.cjs', 'flow.json'], tmp)
  assert.equal(result.status, 2, result.stderr)
  assert.match(result.stderr, /env-fail ENV-ERROR exit=2/)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'env-fail.json'), 'utf8'))
  assert.equal(report.env, true)
  assert.equal(report.pass, false)
  assert.equal(report.envChecks[0].ok, false)
  assert.match(report.envChecks[0].hint, /edge not available/)
})

test('CLI：--repeat 3 连跑三遍结论一致（报告 repeat 节 + 事件流带 run）', (t) => {
  const tmp = tempDir(t)
  const flowPath = path.join(FLOWS_DIR, 'smoke-pass.json')
  const result = runCli(['--adapter', TESTBED_ADAPTER, flowPath, '--repeat', '3'], tmp)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /smoke-pass PASS exit=0/)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'smoke-pass.json'), 'utf8'))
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
  const events = fs.readFileSync(path.join(tmp, 'smoke-out', 'smoke-pass.live.jsonl'), 'utf8')
    .trim().split('\n').map((line) => JSON.parse(line))
  const starts = events.filter((e) => e.type === 'step-start')
  assert.equal(starts.length, 12)
  assert.deepEqual([...new Set(starts.map((e) => e.run))].sort(), [0, 1, 2])
  assert.equal(events.filter((e) => e.type === 'started').length, 3)
  assert.equal(events.filter((e) => e.type === 'done').length, 3)
  const stdoutEvents = result.stdout.trim().split('\n').map((line) => JSON.parse(line))
  assert.deepEqual(stdoutEvents, events)
})

test('CLI：--dry-run 退出码与报告 mode / pending / suspect 透传', (t) => {
  const tmp = tempDir(t)
  const ok = runCli(['--adapter', TESTBED_ADAPTER, path.join(FLOWS_DIR, 'dry-run-loading.json'), '--dry-run'], tmp)
  assert.equal(ok.status, 0, ok.stderr)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'dry-run-loading.json'), 'utf8'))
  assert.equal(report.mode, 'dry-run')
  assert.equal(report.pass, true)
  assert.equal(report.pending.length, 1)
  assert.equal(report.pending[0].classification, 'loading')
  assert.equal(report.steps[1].detail, 'would click: found 1 (visible)')

  const bad = runCli(['--adapter', TESTBED_ADAPTER, path.join(FLOWS_DIR, 'dry-run-suspect.json'), '--dry-run'], tmp)
  assert.equal(bad.status, 1, bad.stderr)
  const badReport = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'dry-run-suspect.json'), 'utf8'))
  assert.equal(badReport.mode, 'dry-run')
  assert.equal(badReport.pass, false)
  assert.equal(badReport.failedStep, 2)
  assert.equal(badReport.steps[2].reason, 'selector-suspect')
})

test('CLI：--trace 产 trace.zip 并写进报告 trace', (t) => {
  const tmp = tempDir(t)
  const result = runCli(['--adapter', TESTBED_ADAPTER, path.join(FLOWS_DIR, 'smoke-pass.json'), '--trace'], tmp)
  assert.equal(result.status, 0, result.stderr)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'smoke-pass.json'), 'utf8'))
  assert.equal(report.trace, 'smoke-out/smoke-pass/trace.zip')
  const zip = path.join(tmp, report.trace)
  assert.ok(fs.existsSync(zip))
  assert.ok(fs.statSync(zip).size > 0)
  const events = fs.readFileSync(path.join(tmp, 'smoke-out', 'smoke-pass.live.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.equal(events[events.length - 1].trace, 'smoke-out/smoke-pass/trace.zip')
})

test('CLI：--video 产 video.webm 并写进报告 video 与 done 事件', (t) => {
  // 录制前置：playwright 的 ffmpeg 编码器（node node_modules/playwright-core/cli.js install ffmpeg）
  const ffmpegRoot = path.join(process.env.LOCALAPPDATA || '', 'ms-playwright')
  const hasFfmpeg = (() => {
    try {
      return fs.readdirSync(ffmpegRoot).some((d) => d.startsWith('ffmpeg-')
        && fs.readdirSync(path.join(ffmpegRoot, d)).some((f) => f.endsWith('.exe')))
    } catch (_err) { return false }
  })()
  if (!hasFfmpeg) t.skip('本机缺 playwright ffmpeg，跳过录制断言')
  const tmp = tempDir(t)
  const result = runCli(['--adapter', TESTBED_ADAPTER, path.join(FLOWS_DIR, 'smoke-pass.json'), '--video'], tmp)
  assert.equal(result.status, 0, result.stderr)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'smoke-pass.json'), 'utf8'))
  assert.equal(report.video, 'smoke-out/smoke-pass/video.webm')
  const video = path.join(tmp, 'smoke-out', 'smoke-pass', 'video.webm')
  assert.ok(fs.existsSync(video))
  assert.ok(fs.statSync(video).size > 0)
  // 临时录制目录已清理
  assert.equal(fs.existsSync(path.join(tmp, 'smoke-out', 'smoke-pass', 'video-tmp')), false)
  const events = fs.readFileSync(path.join(tmp, 'smoke-out', 'smoke-pass.live.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.equal(events[events.length - 1].video, 'smoke-out/smoke-pass/video.webm')
})

test('CLI：不开 --video 时报告 video 为 null 且无视频文件', (t) => {
  const tmp = tempDir(t)
  const result = runCli(['--adapter', TESTBED_ADAPTER, path.join(FLOWS_DIR, 'smoke-pass.json')], tmp)
  assert.equal(result.status, 0, result.stderr)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'smoke-pass.json'), 'utf8'))
  assert.equal(report.video, null)
  assert.equal(fs.existsSync(path.join(tmp, 'smoke-out', 'smoke-pass', 'video.webm')), false)
})

test('CLI：--report 产自包含 HTML 报告（截图内嵌 data URI）', (t) => {
  const tmp = tempDir(t)
  const result = runCli(['--adapter', TESTBED_ADAPTER, path.join(FLOWS_DIR, 'smoke-pass.json'), '--report'], tmp)
  assert.equal(result.status, 0, result.stderr)
  const htmlPath = path.join(tmp, 'smoke-out', 'smoke-pass.report.html')
  assert.ok(fs.existsSync(htmlPath))
  const html = fs.readFileSync(htmlPath, 'utf8')
  assert.match(html, /smoke-pass 冒烟报告/)
  assert.match(html, /✓ 全部通过/)
  assert.match(html, /data:image\/png;base64,/)
  assert.match(html, /冒烟场景表格/)
  assert.match(html, /待确定点/)
})

test('CLI：flow 校验失败退出 1 并指出第几个 op，不落报告', (t) => {
  const tmp = tempDir(t)
  fs.writeFileSync(path.join(tmp, 'bad-flow.json'), JSON.stringify({
    kind: 'smoke-flow',
    version: 1,
    name: 'bad-flow',
    steps: [{ op: 'log', message: 'ok' }, { op: 'teleport' }],
  }))
  const result = runCli(['--adapter', TESTBED_ADAPTER, 'bad-flow.json'], tmp)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /flow 校验失败/)
  assert.match(result.stderr, /steps\[1\]\.op/)
  assert.equal(fs.existsSync(path.join(tmp, 'smoke-out', 'bad-flow.json')), false)
})
