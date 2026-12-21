'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const {
  validateStepLibrary,
  mergeStepLibraries,
  expandFlowSteps,
  describeStepLibrary,
} = require('../dist/src/lib/stepLibrary.cjs')

const RUNNER_BIN = path.join(__dirname, '..', 'dist', 'bin', 'run.cjs')
const TESTBED_ADAPTER = path.join(__dirname, '..', 'dist', 'src', 'testbed', 'adapter.cjs')

function makeLibrary() {
  return {
    kind: 'smoke-steps',
    version: 1,
    steps: {
      'open-panel': {
        description: '打开面板',
        steps: [{ op: 'click', target: '#open-btn' }],
      },
      'pick-file': {
        description: '选文件上传',
        requires: ['open-panel'],
        params: { file: 'default.txt', tag: null },
        steps: [
          { op: 'upload', target: '#upload-btn', files: ['${file}'] },
        ],
      },
      'after-upload': {
        requires: ['pick-file'],
        params: { file: 'x', lastFile: null },
        steps: [
          { op: 'log', message: 'file=${file} last=${lastFile} url=${pageUrl}' },
        ],
      },
    },
  }
}

test('validateStepLibrary：合法库通过；坏 kind / 未知字段 / 参数类型 / requires / 嵌套 use 报错', () => {
  const ok = validateStepLibrary(makeLibrary())
  assert.deepEqual(ok, { ok: true, errors: [] })

  const badKind = validateStepLibrary({ ...makeLibrary(), kind: 'other' })
  assert.equal(badKind.ok, false)
  assert.ok(badKind.errors.some((e) => /kind 必须是/.test(e.message)))

  const badTop = validateStepLibrary({ ...makeLibrary(), nope: 1 })
  assert.ok(badTop.errors.some((e) => /未知顶层字段: nope/.test(e.message)))

  const badParams = makeLibrary()
  badParams.steps['pick-file'].params.file = 123
  const badParamsResult = validateStepLibrary(badParams)
  assert.ok(badParamsResult.errors.some((e) => /默认值必须是字符串或 null/.test(e.message)))

  const badRequires = makeLibrary()
  badRequires.steps['pick-file'].requires = ['no-such-step']
  const badReqResult = validateStepLibrary(badRequires)
  assert.ok(badReqResult.errors.some((e) => /不存在的步骤 "no-such-step"/.test(e.message)))

  const nestedUse = makeLibrary()
  nestedUse.steps['open-panel'].steps = [{ use: 'pick-file' }]
  const nestedResult = validateStepLibrary(nestedUse)
  assert.ok(nestedResult.errors.some((e) => /不支持嵌套 use/.test(e.message)))

  const emptySteps = makeLibrary()
  emptySteps.steps['open-panel'].steps = []
  assert.ok(validateStepLibrary(emptySteps).errors.some((e) => /非空 op 数组/.test(e.message)))
})

test('mergeStepLibraries：重名步骤报错；不同库合并成功', () => {
  const a = makeLibrary()
  const b = { kind: 'smoke-steps', version: 1, steps: { other: { steps: [{ op: 'log', message: 'x' }] } } }
  const merged = mergeStepLibraries([{ path: 'a.steps.json', lib: a }, { path: 'b.steps.json', lib: b }])
  assert.equal(merged.ok, true)
  assert.ok(Object.prototype.hasOwnProperty.call(merged.library.steps, 'other'))

  const dup = mergeStepLibraries([{ path: 'a.steps.json', lib: a }, { path: 'b.steps.json', lib: makeLibrary() }])
  assert.equal(dup.ok, false)
  assert.ok(dup.errors.some((e) => /重复定义/.test(e.message)))
})

test('expandFlowSteps：默认值 / use 条目 / --param / 环境变量 优先级与 files 数组代入', () => {
  const flow = { kind: 'smoke-flow', version: 1, name: 'x', steps: [{ use: 'open-panel' }, { use: 'pick-file', tag: 't1' }] }

  const byDefault = expandFlowSteps(flow, makeLibrary())
  assert.equal(byDefault.ok, true)
  assert.deepEqual(byDefault.flow.steps[0], { op: 'click', target: '#open-btn' })
  assert.deepEqual(byDefault.flow.steps[1], { op: 'upload', target: '#upload-btn', files: ['default.txt'] })

  const byParam = expandFlowSteps(flow, makeLibrary(), { paramOverrides: { file: 'cli.txt', tag: 'cliTag' } })
  assert.equal(byParam.ok, true)
  assert.deepEqual(byParam.flow.steps[1].files, ['cli.txt'])

  const byEnv = expandFlowSteps(flow, makeLibrary(), { env: { SMOKE_PARAM_FILE: 'env.txt' } })
  assert.equal(byEnv.ok, true)
  assert.deepEqual(byEnv.flow.steps[1].files, ['env.txt'])

  // use 条目上的值最高优先
  const byEntry = expandFlowSteps(flow, makeLibrary(), { paramOverrides: { file: 'cli.txt' }, env: { SMOKE_PARAM_FILE: 'env.txt' } })
  const withEntry = { ...flow, steps: [flow.steps[0], { use: 'pick-file', file: 'entry.txt', tag: 't' }] }
  const entryResult = expandFlowSteps(withEntry, makeLibrary(), { paramOverrides: { file: 'cli.txt' } })
  assert.equal(entryResult.ok, true)
  assert.deepEqual(entryResult.flow.steps[1].files, ['entry.txt'])
  assert.equal(byEntry.ok, true)
})

test('expandFlowSteps：错误路径（未知步骤 / 未声明参数 / 缺必填参数 / requires 未满足）', () => {
  const lib = makeLibrary()
  const unknownStep = expandFlowSteps({ kind: 'smoke-flow', version: 1, name: 'x', steps: [{ use: 'nope' }] }, lib)
  assert.equal(unknownStep.ok, false)
  assert.ok(unknownStep.errors.some((e) => /未知步骤 "nope"/.test(e.message)))

  const unknownParam = expandFlowSteps({ kind: 'smoke-flow', version: 1, name: 'x', steps: [{ use: 'open-panel', foo: 'bar' }] }, lib)
  assert.equal(unknownParam.ok, false)
  assert.ok(unknownParam.errors.some((e) => /未声明参数 "foo"/.test(e.message)))

  // tag 默认 null（无默认）→ 未提供即失败
  const missing = expandFlowSteps({ kind: 'smoke-flow', version: 1, name: 'x', steps: [{ use: 'open-panel' }, { use: 'pick-file' }] }, lib)
  assert.equal(missing.ok, false)
  assert.ok(missing.errors.some((e) => /缺少参数 "tag"/.test(e.message)))

  // requires: pick-file 要求先 open-panel
  const badOrder = expandFlowSteps({ kind: 'smoke-flow', version: 1, name: 'x', steps: [{ use: 'pick-file', tag: 't' }] }, lib)
  assert.equal(badOrder.ok, false)
  assert.ok(badOrder.errors.some((e) => /需要先执行前置步骤 "open-panel"/.test(e.message)))
})

test('expandFlowSteps：自动变量（lastFile / pageUrl）不要求传值，保留 ${name} 给运行时插值', () => {
  const lib = makeLibrary()
  const flow = {
    kind: 'smoke-flow',
    version: 1,
    name: 'x',
    steps: [{ use: 'open-panel' }, { use: 'pick-file', tag: 't' }, { use: 'after-upload', file: 'a.txt' }],
  }
  const expanded = expandFlowSteps(flow, lib)
  assert.equal(expanded.ok, true, JSON.stringify(expanded.errors))
  assert.equal(expanded.flow.steps[2].message, 'file=a.txt last=${lastFile} url=${pageUrl}')
})

test('describeStepLibrary：输出步骤名 / 参数默认 / requires', () => {
  const text = describeStepLibrary(makeLibrary())
  assert.match(text, /open-panel — 打开面板/)
  assert.match(text, /params: file（默认 default\.txt），tag（无默认，须提供）/)
  assert.match(text, /requires: open-panel/)
})

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-steps-cli-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function runCli(args, cwd) {
  return spawnSync(process.execPath, [RUNNER_BIN, ...args], { cwd, encoding: 'utf8', timeout: 60000 })
}

function writeCliFixtures(dir) {
  fs.writeFileSync(path.join(dir, 'upload-a.txt'), 'hello-a')
  fs.writeFileSync(path.join(dir, 'steps.json'), JSON.stringify({
    kind: 'smoke-steps',
    version: 1,
    steps: {
      'pick-file': {
        description: '上传一个文件（点击上传区 → filechooser）',
        params: { file: 'upload-a.txt' },
        steps: [{ op: 'upload', target: '#upload-btn', files: ['${file}'] }],
      },
      'verify-uploaded': {
        description: '断言文件名出现在结果区',
        requires: ['pick-file'],
        params: { file: 'upload-a.txt' },
        steps: [{ op: 'assert', target: 'text=uploaded:${file}', exists: true }],
      },
      'log-auto-vars': {
        description: '打日志看自动变量',
        requires: ['verify-uploaded'],
        steps: [{ op: 'log', message: 'auto file=${lastFile} url=${pageUrl}' }],
      },
    },
  }))
  fs.writeFileSync(path.join(dir, 'flow.json'), JSON.stringify({
    kind: 'smoke-flow',
    version: 1,
    name: 'steps-upload',
    target: 'testbed',
    steps: [
      { op: 'goto', path: '/fixture.html' },
      { use: 'pick-file' },
      { use: 'verify-uploaded' },
      { use: 'log-auto-vars' },
    ],
  }))
}

test('CLI 步骤库：--steps + use 组合 + 默认参数 + 自动变量（lastFile / pageUrl）跑通 testbed', (t) => {
  const tmp = tempDir(t)
  writeCliFixtures(tmp)
  const result = runCli(['--adapter', TESTBED_ADAPTER, '--steps', 'steps.json', 'flow.json'], tmp)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /steps-upload PASS exit=0/)
  const events = result.stdout.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
  const logStep = events.find((e) => e.type === 'step-ok' && /auto file=/.test(e.detail || ''))
  assert.ok(logStep, '未找到 log 事件: ' + JSON.stringify(events.slice(-6)))
  assert.match(logStep.detail, /auto file=upload-a\.txt/)
  assert.match(logStep.detail, /url=http:\/\/127\.0\.0\.1:\d+\/fixture\.html/)
})

test('CLI 步骤库：--param 覆盖默认值（换文件 / 换表单值）', (t) => {
  const tmp = tempDir(t)
  writeCliFixtures(tmp)
  fs.writeFileSync(path.join(tmp, 'mine.txt'), 'my-file')
  const steps = JSON.parse(fs.readFileSync(path.join(tmp, 'steps.json'), 'utf8'))
  steps.steps['verify-uploaded'].params.file = 'mine.txt'
  fs.writeFileSync(path.join(tmp, 'steps-override.json'), JSON.stringify(steps))
  const result = runCli(['--adapter', TESTBED_ADAPTER, '--steps', 'steps.json', '--steps', 'steps-override.json', 'flow.json'], tmp)
  // 重名步骤在两个文件里 → 报错（预期行为）
  assert.equal(result.status, 1)
  assert.match(result.stderr, /重复定义/)

  // 单文件 + --param 覆盖
  const result2 = runCli(['--adapter', TESTBED_ADAPTER, '--steps', 'steps.json', '--param', 'file=mine.txt', 'flow.json'], tmp)
  assert.equal(result2.status, 0, result2.stderr)
  assert.match(result2.stdout, /uploaded:mine\.txt/)
})

test('CLI 步骤库：requires 未满足 / 缺必填参数 → 校验失败退出 1（带路径）', (t) => {
  const tmp = tempDir(t)
  writeCliFixtures(tmp)
  fs.writeFileSync(path.join(tmp, 'bad-order.json'), JSON.stringify({
    kind: 'smoke-flow', version: 1, name: 'steps-bad-order', target: 'testbed',
    steps: [{ op: 'goto', path: '/fixture.html' }, { use: 'verify-uploaded' }],
  }))
  const badOrder = runCli(['--adapter', TESTBED_ADAPTER, '--steps', 'steps.json', 'bad-order.json'], tmp)
  assert.equal(badOrder.status, 1)
  assert.match(badOrder.stderr, /步骤展开失败/)
  assert.match(badOrder.stderr, /需要先执行前置步骤 "pick-file"/)

  fs.writeFileSync(path.join(tmp, 'steps-null.json'), JSON.stringify({
    kind: 'smoke-steps', version: 1,
    steps: { need: { params: { file: null }, steps: [{ op: 'log', message: '${file}' }] } },
  }))
  fs.writeFileSync(path.join(tmp, 'flow-need.json'), JSON.stringify({
    kind: 'smoke-flow', version: 1, name: 'steps-need', target: 'testbed', steps: [{ use: 'need' }],
  }))
  const missing = runCli(['--adapter', TESTBED_ADAPTER, '--steps', 'steps-null.json', 'flow-need.json'], tmp)
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /缺少参数 "file"/)
})

test('CLI 步骤库：--list-steps 列出可选项退出 0；flow 用 use 但没找到步骤库报提示', (t) => {
  const tmp = tempDir(t)
  writeCliFixtures(tmp)
  const listed = runCli(['--steps', 'steps.json', '--list-steps'], tmp)
  assert.equal(listed.status, 0, listed.stderr)
  assert.match(listed.stdout, /pick-file — 上传一个文件/)
  assert.match(listed.stdout, /params: file（默认 upload-a\.txt）/)
  assert.match(listed.stdout, /requires: pick-file/)

  const noSteps = runCli(['--adapter', TESTBED_ADAPTER, 'flow.json'], tmp)
  assert.equal(noSteps.status, 1)
  assert.match(noSteps.stderr, /没找到步骤库：.*--steps <file>.*scripts\/steps/)
})
