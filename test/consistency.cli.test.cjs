'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { parseArgs } = require('../dist/bin/run.cjs')
const { runFlow } = require('../dist/src/engine.cjs')
const testbedAdapter = require('../dist/src/testbed/adapter.cjs')

const RUNNER_BIN = path.join(__dirname, '..', 'dist', 'bin', 'run.cjs')
const TESTBED_ADAPTER = path.join(__dirname, '..', 'dist', 'src', 'testbed', 'adapter.cjs')

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-consistency-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function runCli(args, cwd, options = {}) {
  return spawnSync(process.execPath, [RUNNER_BIN, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 120000,
    ...options,
  })
}

function writeJson(dir, name, value) {
  const file = path.join(dir, name)
  fs.writeFileSync(file, JSON.stringify(value, null, 2))
  return file
}

async function runFlowTestbed(t, flow, options = {}) {
  const tmp = tempDir(t)
  const result = await runFlow(flow, {
    adapter: testbedAdapter,
    cwd: tmp,
    outDir: path.join(tmp, 'smoke-out'),
    stream: null,
    heartbeatMs: 0,
    retryDelayMs: 5,
    ...options,
  })
  const reportRaw = fs.readFileSync(result.reportPath, 'utf8')
  const liveRaw = fs.existsSync(result.livePath) ? fs.readFileSync(result.livePath, 'utf8') : ''
  return { tmp, ...result, reportRaw, liveRaw }
}

test('parseArgs（V3 单D）：--header 可多次（支持 = 形式与同名覆盖）、非法格式报错；--skip-preflight 布尔', () => {
  const headers = parseArgs(['--adapter', 'a.cjs', 'f.json', '--header', 'Authorization: Bearer x:y', '--header=X-Trace: t1'])
  assert.equal(headers.error, undefined)
  assert.deepEqual(headers.headers, [
    { name: 'Authorization', value: 'Bearer x:y' },
    { name: 'X-Trace', value: 't1' },
  ])
  assert.equal(headers.skipPreflight, false)
  assert.equal(parseArgs(['--adapter', 'a.cjs', 'f.json', '--skip-preflight']).skipPreflight, true)
  assert.equal(parseArgs(['--adapter', 'a.cjs', 'f.json']).headers.length, 0)
  // 同名大小写不敏感覆盖在 headers 库（parseHeaderArgs）里做；CLI 原样收集
  assert.deepEqual(parseArgs(['--adapter', 'a.cjs', 'f.json', '--header', 'Authorization: Bearer x', '--header', 'authorization: Bearer y']).headers, [
    { name: 'Authorization', value: 'Bearer x' },
    { name: 'authorization', value: 'Bearer y' },
  ])
  // 空值（解析层）与缺值 / 无冒号都报明确错误
  assert.match(parseArgs(['--adapter', 'a.cjs', 'f.json', '--header', 'Empty: ']).error, /不能为空/)
  assert.match(parseArgs(['--adapter', 'a.cjs', 'f.json', '--header', 'no-colon']).error, /名字: 值/)
  assert.match(parseArgs(['--adapter', 'a.cjs', 'f.json', '--header']).error, /--header/)
  assert.match(parseArgs(['--adapter', 'a.cjs', 'f.json', '--header', 'Bad Name: v']).error, /头名非法/)
  // --param 与 --header 同时出现互不干扰
  const mixed = parseArgs(['--adapter', 'a.cjs', 'f.json', '--param', 'k=v', '--header', 'X-A: 1', '--skip-preflight'])
  assert.equal(mixed.error, undefined)
  assert.deepEqual(mixed.params, { k: 'v' })
  assert.deepEqual(mixed.headers, [{ name: 'X-A', value: '1' }])
  assert.equal(mixed.skipPreflight, true)
})

test('R7 e2e：内联 flow 用 --param 注入变量（urlPattern / screenshot.name），缺参数校验期拒绝并提示', (t) => {
  const tmp = tempDir(t)
  writeJson(tmp, 'param-inline.json', {
    kind: 'smoke-flow', version: 1, name: 'param-inline', target: 'testbed',
    steps: [
      { op: 'goto', path: '/fixture.html' },
      { op: 'click', target: '#fetch-btn' },
      { op: 'request', urlPattern: '${apiPattern}', status: 200 },
      { op: 'screenshot', name: '${shotName}' },
    ],
  })
  const pass = runCli(['--adapter', TESTBED_ADAPTER, '--param', 'apiPattern=/api/echo', '--param', 'shotName=inline-shot', 'param-inline.json'], tmp)
  assert.equal(pass.status, 0, pass.stderr)
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out', 'param-inline', 'inline-shot.png')), 'screenshot.name 展开后文件应落盘')

  // 未传参数：校验期拒绝，错误信息区分「未传参数」并提示 --param 注入
  const missing = runCli(['--adapter', TESTBED_ADAPTER, '--param', 'shotName=only-shot', 'param-inline.json'], tmp)
  assert.equal(missing.status, 1, missing.stderr)
  assert.match(missing.stderr, /\$\{apiPattern\}/)
  assert.match(missing.stderr, /--param apiPattern=值/)
  assert.match(missing.stderr, /未定义/)
})

test('R7 e2e：非法值（展开后的 screenshot.name / urlPattern）运行期按步骤失败并带专属 reason', async (t) => {
  const shotFlow = {
    kind: 'smoke-flow', version: 1, name: 'param-illegal-shot', target: 'testbed',
    steps: [
      { op: 'goto', path: '/fixture.html' },
      { op: 'screenshot', name: '${shotName}' },
    ],
  }
  const shot = await runFlowTestbed(t, shotFlow, { params: { shotName: 'bad/name' } })
  assert.equal(shot.exitCode, 1)
  assert.equal(shot.report.pass, false)
  const shotStep = shot.report.steps[1]
  assert.equal(shotStep.ok, false)
  assert.equal(shotStep.reason, 'invalid-screenshot-name')
  assert.match(shotStep.detail, /bad\/name/)

  const urlFlow = {
    kind: 'smoke-flow', version: 1, name: 'param-illegal-url', target: 'testbed',
    steps: [
      { op: 'goto', path: '/fixture.html' },
      { op: 'click', target: '#fetch-btn' },
      { op: 'request', urlPattern: '${apiPattern}', status: 200 },
    ],
  }
  const url = await runFlowTestbed(t, urlFlow, { params: { apiPattern: '/[bad/' } })
  assert.equal(url.exitCode, 1)
  const urlStep = url.report.steps[2]
  assert.equal(urlStep.ok, false)
  assert.equal(urlStep.reason, 'invalid-url-pattern')
})

test('R8 e2e：--header 注入请求头，报告 / 事件流只记头名且值打码（不出现明文 token）', async (t) => {
  const secret = 'hdr-secret-token-9876'
  const flow = {
    kind: 'smoke-flow', version: 1, name: 'header-inject', target: 'testbed',
    steps: [
      { op: 'goto', path: '/fixture.html' },
      { op: 'evaluate', js: "async () => { const r = await fetch('/api/headers'); const j = await r.json(); document.querySelector('#title').textContent = (j.headers['x-smoke-test'] || 'none') + '|' + (j.headers['authorization'] || 'none') }" },
      { op: 'assert', target: '#title', text: secret + '|Bearer topsecret-4321' },
    ],
  }
  const result = await runFlowTestbed(t, flow, {
    extraHeaders: [{ name: 'X-Smoke-Test', value: secret }, { name: 'Authorization', value: 'Bearer topsecret-4321' }],
  })
  assert.equal(result.exitCode, 0, JSON.stringify(result.report.steps))
  assert.deepEqual(result.report.extraHeaders, [
    { name: 'X-Smoke-Test', value: '***' },
    { name: 'Authorization', value: '***' },
  ])
  assert.equal(result.reportRaw.includes(secret), false, '报告 JSON 不得出现明文请求头值')
  assert.equal(result.reportRaw.includes('topsecret-4321'), false)
  assert.equal(result.liveRaw.includes(secret), false, '事件流不得出现明文请求头值')
  assert.equal(result.liveRaw.includes('topsecret-4321'), false)
})

test('R8 e2e：--header 走 CLI 全链路（--header 可多次）', (t) => {
  const tmp = tempDir(t)
  writeJson(tmp, 'header-cli.json', {
    kind: 'smoke-flow', version: 1, name: 'header-cli', target: 'testbed',
    steps: [
      { op: 'goto', path: '/fixture.html' },
      { op: 'evaluate', js: "async () => { const r = await fetch('/api/headers'); const j = await r.json(); document.querySelector('#title').textContent = j.headers['x-smoke-test'] || 'none' }" },
      { op: 'assert', target: '#title', text: 'cli-hdr-value' },
    ],
  })
  const result = runCli(['--adapter', TESTBED_ADAPTER, '--header', 'X-Smoke-Test: cli-hdr-value', 'header-cli.json'], tmp)
  assert.equal(result.status, 0, result.stderr)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'header-cli.json'), 'utf8'))
  assert.deepEqual(report.extraHeaders, [{ name: 'X-Smoke-Test', value: '***' }])
  assert.equal(fs.readFileSync(path.join(tmp, 'smoke-out', 'header-cli.json'), 'utf8').includes('cli-hdr-value'), false)
})

test('R8 e2e：--storage-state env:<名> 从环境变量注入登录态，报告 authSource 记 env 来源且不含 cookie 明文', async (t) => {
  const cookieValue = 'envcookievalue-555'
  const state = {
    cookies: [{ name: 'sess', value: cookieValue, domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }],
    origins: [],
  }
  const flow = {
    kind: 'smoke-flow', version: 1, name: 'state-env', target: 'testbed',
    steps: [
      { op: 'goto', path: '/fixture.html' },
      { op: 'evaluate', js: "() => { document.querySelector('#title').textContent = document.cookie }" },
      { op: 'assert', target: '#title', contains: 'sess=' + cookieValue },
    ],
  }
  const result = await runFlowTestbed(t, flow, {
    storageState: 'env:SMOKE_TEST_STATE',
    env: { SMOKE_TEST_STATE: JSON.stringify(state) },
  })
  assert.equal(result.exitCode, 0, JSON.stringify(result.report.steps))
  assert.equal(result.report.authSource, 'storage-state: env:SMOKE_TEST_STATE')
  assert.equal(result.reportRaw.includes(cookieValue), false, '报告不得出现 storageState 内容')

  // 环境变量没设置：明确报「未设置」，不是泛泛的不可读文件
  await assert.rejects(
    () => runFlowTestbed(t, flow, { storageState: 'env:SMOKE_TEST_STATE_MISSING', env: {} }),
    /SMOKE_TEST_STATE_MISSING.*未设置/,
  )
})

test('R9 e2e：--skip-preflight 跳过预检且报告 envChecks 带跳过标注；不跳过时预检失败仍退 2', async (t) => {
  const flow = {
    kind: 'smoke-flow', version: 1, name: 'skip-preflight', target: 'testbed',
    steps: [{ op: 'goto', path: '/fixture.html' }, { op: 'assert', target: '#title', text: 'Testbed Fixture' }],
  }
  const failingAdapter = Object.freeze({
    ...testbedAdapter,
    async preflight() {
      return [{ check: 'remote.reachable', ok: false, hint: '模拟预检失败' }]
    },
  })
  const skipped = await runFlowTestbed(t, flow, { adapter: failingAdapter, skipPreflight: true })
  assert.equal(skipped.exitCode, 0)
  assert.equal(skipped.report.pass, true)
  assert.equal(skipped.report.env, false)
  assert.deepEqual(skipped.report.envChecks, [
    { check: 'preflight', ok: true, skipped: true, hint: '--skip-preflight 已跳过预检' },
  ])

  const notSkipped = await runFlowTestbed(t, flow, { adapter: failingAdapter })
  assert.equal(notSkipped.exitCode, 2)
  assert.equal(notSkipped.report.env, true)
  assert.equal(notSkipped.report.envChecks[0].ok, false)
  assert.equal(notSkipped.report.envChecks[0].hint, '模拟预检失败')

  // CLI 全链路：--skip-preflight 透传到 runFlow
  const tmp = tempDir(t)
  writeJson(tmp, 'skip-cli.json', flow)
  const cli = runCli(['--adapter', TESTBED_ADAPTER, '--skip-preflight', 'skip-cli.json'], tmp)
  assert.equal(cli.status, 0, cli.stderr)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'skip-preflight.json'), 'utf8'))
  assert.equal(report.envChecks[0].skipped, true)
})

test('R11 e2e：步骤库节点内 checks + 整项占位切换 mock 文件 / 状态码（CLI --steps），校验失败信息明确', (t) => {
  const tmp = tempDir(t)
  fs.writeFileSync(path.join(tmp, 'mock-body.json'), JSON.stringify({ title: 'lib-title' }))
  fs.writeFileSync(path.join(tmp, 'mock-body-2.json'), JSON.stringify({ title: 'override-title' }))
  writeJson(tmp, 'lib.steps.json', {
    kind: 'smoke-steps', version: 1,
    steps: {
      'mock-file': {
        description: 'mock 文件接口并按参数校验状态码',
        params: { statusCode: '200', bodyFile: 'mock-body.json' },
        checks: [
          { op: 'request', urlPattern: '/api/mock-target', status: '${statusCode}', label: '接口返回 ${statusCode}' },
        ],
        steps: [
          { op: 'mock', urlPattern: '/api/mock-target', action: 'fulfill', status: '${statusCode}', bodyFile: '${bodyFile}' },
          { op: 'click', target: '#mock-btn' },
          { op: 'wait', target: 'text*=data:', timeout: 5000 },
        ],
      },
    },
  })
  writeJson(tmp, 'lib-404.json', {
    kind: 'smoke-flow', version: 1, name: 'lib-404', target: 'testbed',
    steps: [{ use: 'mock-file', statusCode: 404 }],
  })
  const pass = runCli(['--adapter', TESTBED_ADAPTER, '--steps', 'lib.steps.json', 'lib-404.json'], tmp)
  assert.equal(pass.status, 0, pass.stderr)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'lib-404.json'), 'utf8'))
  assert.equal(report.pass, true)
  // 节点 checks 展开成 expectedChecks：状态码占位转型后按 404 校验，label 里的占位也代入
  assert.equal(report.expectedChecks.length, 1)
  assert.equal(report.expectedChecks[0].status, 404)
  const expectedStep = report.steps.find((s) => s.phase === 'expected')
  assert.ok(expectedStep, 'report.steps 应包含 expected phase 的节点校验')
  assert.equal(expectedStep.op, 'request')
  assert.equal(expectedStep.ok, true)
  assert.equal(expectedStep.label, '接口返回 404')

  // 默认参数（statusCode 200 + mock-body.json）同样通过
  writeJson(tmp, 'lib-200.json', {
    kind: 'smoke-flow', version: 1, name: 'lib-200', target: 'testbed',
    steps: [{ use: 'mock-file' }],
  })
  const passDefault = runCli(['--adapter', TESTBED_ADAPTER, '--steps', 'lib.steps.json', 'lib-200.json'], tmp)
  assert.equal(passDefault.status, 0, passDefault.stderr)

  // 同一节点切 mock 文件 + 状态码：use 条目覆盖 bodyFile（flow 级 expectedChecks 在节点 checks 之前）
  writeJson(tmp, 'lib-override.json', {
    kind: 'smoke-flow', version: 1, name: 'lib-override', target: 'testbed',
    expectedChecks: [{ op: 'assert', target: '#mock-result', text: 'data:override-title' }],
    steps: [{ use: 'mock-file', statusCode: 201, bodyFile: 'mock-body-2.json' }],
  })
  const override = runCli(['--adapter', TESTBED_ADAPTER, '--steps', 'lib.steps.json', 'lib-override.json'], tmp)
  assert.equal(override.status, 0, override.stderr)
  const overrideReport = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'lib-override.json'), 'utf8'))
  assert.deepEqual(overrideReport.expectedChecks.map((c) => c.op), ['assert', 'request'])
  assert.equal(overrideReport.expectedChecks[1].status, 201)

  // 非法值：statusCode 非数字 → 展开后校验期类型错（不是运行期莫名的失败）
  writeJson(tmp, 'lib-bad.json', {
    kind: 'smoke-flow', version: 1, name: 'lib-bad', target: 'testbed',
    steps: [{ use: 'mock-file', statusCode: 'abc' }],
  })
  const bad = runCli(['--adapter', TESTBED_ADAPTER, '--steps', 'lib.steps.json', 'lib-bad.json'], tmp)
  assert.equal(bad.status, 1)
  assert.match(bad.stderr, /status/)
  assert.match(bad.stderr, /非负整数/)
})
