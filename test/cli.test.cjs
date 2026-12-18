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

test('parseArgs：帮助 / --adapter / --keep / 占位开关 / 错误用法', () => {
  assert.equal(parseArgs(['--help']).help, true)
  const ok = parseArgs(['--adapter', 'a.cjs', 'flow.json', '--keep'])
  assert.equal(ok.error, undefined)
  assert.equal(ok.adapter, 'a.cjs')
  assert.equal(ok.flow, 'flow.json')
  assert.equal(ok.keep, true)
  assert.equal(ok.repeat, 1)
  assert.equal(parseArgs(['--adapter=a.cjs', '--repeat=3', 'f.json']).repeat, 3)
  assert.match(parseArgs(['--dry-run']).error, /未实现.*--dry-run/)
  assert.match(parseArgs(['--live']).error, /未实现.*--live/)
  assert.match(parseArgs(['--trace']).error, /未实现.*--trace/)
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
