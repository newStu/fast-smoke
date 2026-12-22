'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { parseArgs } = require('../dist/bin/run.cjs')

const RUNNER_BIN = path.join(__dirname, '..', 'dist', 'bin', 'run.cjs')
const TESTBED_ADAPTER = path.join(__dirname, '..', 'dist', 'src', 'testbed', 'adapter.cjs')

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-envcfg-cli-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function write(dir, name, content) {
  const file = path.join(dir, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2))
  return file
}

function runCli(args, cwd, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [RUNNER_BIN, ...args], { cwd, env: { ...process.env, ...extraEnv } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    child.on('error', reject)
    child.on('close', (status) => resolve({ status, stdout, stderr }))
  })
}

function headerEchoFlow(name, expectedText, extraSteps = []) {
  return {
    kind: 'smoke-flow', version: 1, name, target: 'testbed',
    steps: [
      { op: 'goto', path: '/fixture.html' },
      { op: 'evaluate', js: "async () => { const r = await fetch('/api/headers'); const j = await r.json(); document.querySelector('#title').textContent = (j.headers['authorization'] || 'none') + '|' + (j.headers['x-smoke-test'] || 'none') }" },
      { op: 'assert', target: '#title', text: expectedText },
      ...extraSteps,
    ],
  }
}

test('R15 parseArgs：--env / --env-file（可多次）/ --no-env / --url env:<名> / 互斥', () => {
  const ok = parseArgs(['--adapter', 'a.cjs', 'f.json', '--env', 'smoke-env.json', '--env-file', '.env.test', '--env-file=.env.local'])
  assert.equal(ok.error, undefined)
  assert.equal(ok.envProfile, 'smoke-env.json')
  assert.deepEqual(ok.envFiles, ['.env.test', '.env.local'])
  assert.equal(ok.noEnv, false)
  assert.equal(parseArgs(['--adapter', 'a.cjs', 'f.json', '--no-env']).noEnv, true)
  assert.match(parseArgs(['--adapter', 'a.cjs', 'f.json', '--env', 'x.json', '--no-env']).error, /不能同时使用/)
  assert.match(parseArgs(['--adapter', 'a.cjs', 'f.json', '--env']).error, /--env/)
  assert.match(parseArgs(['--adapter', 'a.cjs', 'f.json', '--env-file']).error, /--env-file/)
  assert.equal(parseArgs(['--url', 'env:SMOKE_BASE', 'f.json']).url, 'env:SMOKE_BASE')
  assert.match(parseArgs(['--url', 'not-a-url', 'f.json']).error, /绝对 URL/)
})

test('R15 e2e：自动发现 smoke-env.json + envFiles 复用 .env.test + env: 引用（headers / params / 截图名）', async (t) => {
  const tmp = tempDir(t)
  write(tmp, '.env.test', [
    'SMOKE_TOKEN=token-from-dotenv',
    'SMOKE_HDR=hdr-from-dotenv',
    'SMOKE_API=/api/echo',
  ].join('\n'))
  write(tmp, 'smoke-env.json', {
    envFiles: ['.env.test'],
    headers: { Authorization: 'Bearer env:SMOKE_TOKEN', 'X-Smoke-Test': 'env:SMOKE_HDR' },
    params: { shotName: 'profile-shot', apiPattern: 'env:SMOKE_API' },
  })
  write(tmp, 'env-profile.json', headerEchoFlow('env-profile', 'Bearer token-from-dotenv|hdr-from-dotenv', [
    { op: 'click', target: '#fetch-btn' },
    { op: 'request', urlPattern: '${apiPattern}', status: 200 },
    { op: 'screenshot', name: '${shotName}' },
  ]))
  const result = await runCli(['--adapter', TESTBED_ADAPTER, 'env-profile.json'], tmp)
  assert.equal(result.status, 0, result.stderr)
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out', 'env-profile', 'profile-shot.png')), 'profile params 应提供 screenshot.name')
  const reportRaw = fs.readFileSync(path.join(tmp, 'smoke-out', 'env-profile.json'), 'utf8')
  const liveRaw = fs.readFileSync(path.join(tmp, 'smoke-out', 'env-profile.live.jsonl'), 'utf8')
  const report = JSON.parse(reportRaw)
  assert.deepEqual(report.extraHeaders, [
    { name: 'Authorization', value: '***' },
    { name: 'X-Smoke-Test', value: '***' },
  ])
  for (const secret of ['token-from-dotenv', 'hdr-from-dotenv']) {
    for (const [label, text] of [['report', reportRaw], ['live', liveRaw], ['stderr', result.stderr]]) {
      assert.equal(text.includes(secret), false, label + ' 不得出现明文值 ' + secret)
    }
  }
})

test('R15 e2e：进程环境变量优先于 env 文件（本地环境最高）', async (t) => {
  const tmp = tempDir(t)
  write(tmp, '.env.test', 'SMOKE_TOKEN=token-from-dotenv\nSMOKE_HDR=hdr-from-dotenv\n')
  write(tmp, 'smoke-env.json', {
    envFiles: ['.env.test'],
    headers: { Authorization: 'Bearer env:SMOKE_TOKEN', 'X-Smoke-Test': 'env:SMOKE_HDR' },
  })
  write(tmp, 'env-proc.json', headerEchoFlow('env-proc', 'Bearer token-from-process|hdr-from-process'))
  const result = await runCli(['--adapter', TESTBED_ADAPTER, 'env-proc.json'], tmp, {
    SMOKE_TOKEN: 'token-from-process',
    SMOKE_HDR: 'hdr-from-process',
  })
  assert.equal(result.status, 0, result.stderr)
  const reportRaw = fs.readFileSync(path.join(tmp, 'smoke-out', 'env-proc.json'), 'utf8')
  assert.equal(reportRaw.includes('token-from-process'), false)
  assert.equal(reportRaw.includes('hdr-from-process'), false)
  assert.deepEqual(JSON.parse(reportRaw).extraHeaders.map((h) => h.value), ['***', '***'])
})

test('R15 e2e：smoke-env.local.json 本地覆盖基础 profile（headers 大小写不敏感 / params / 截图名）', async (t) => {
  const tmp = tempDir(t)
  write(tmp, '.env.test', 'SMOKE_HDR=hdr-from-dotenv\n')
  write(tmp, 'smoke-env.json', {
    envFiles: ['.env.test'],
    headers: { Authorization: 'Bearer env:SMOKE_HDR', 'X-Smoke-Test': 'base-hdr' },
    params: { shotName: 'base-shot' },
  })
  write(tmp, 'smoke-env.local.json', {
    headers: { authorization: 'local-hdr' },
    params: { shotName: 'local-shot' },
  })
  write(tmp, 'env-local.json', headerEchoFlow('env-local', 'local-hdr|base-hdr', [
    { op: 'screenshot', name: '${shotName}' },
  ]))
  const result = await runCli(['--adapter', TESTBED_ADAPTER, 'env-local.json'], tmp)
  assert.equal(result.status, 0, result.stderr)
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out', 'env-local', 'local-shot.png')), 'local profile 的 shotName 应覆盖基础 profile')
})

test('R15 e2e：--env 显式指定替换自动发现；--no-env 关闭自动发现；缺失环境变量明确报错', async (t) => {
  const tmp = tempDir(t)
  write(tmp, '.env.test', 'SMOKE_API=/api/echo\n')
  write(tmp, 'smoke-env.json', { params: { shotName: 'base-shot', apiPattern: 'env:SMOKE_API' } })
  write(tmp, 'envs/pre.json', { envFiles: ['.env.test'], params: { shotName: 'explicit-shot', apiPattern: 'env:SMOKE_API' } })
  write(tmp, 'env-param.json', headerEchoFlow('env-param', 'none|none', [
    { op: 'click', target: '#fetch-btn' },
    { op: 'request', urlPattern: '${apiPattern}', status: 200 },
    { op: 'screenshot', name: '${shotName}' },
  ]))

  // --env 显式 profile 替换自动发现（用 explicit-shot 而不是 base-shot）
  const explicit = await runCli(['--adapter', TESTBED_ADAPTER, '--env', 'envs/pre.json', 'env-param.json'], tmp)
  assert.equal(explicit.status, 0, explicit.stderr)
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out', 'env-param', 'explicit-shot.png')))
  assert.equal(fs.existsSync(path.join(tmp, 'smoke-out', 'env-param', 'base-shot.png')), false)

  // --no-env：profile 不加载 → ${apiPattern} 未定义，校验期拒绝
  const noEnv = await runCli(['--adapter', TESTBED_ADAPTER, '--no-env', 'env-param.json'], tmp)
  assert.equal(noEnv.status, 1)
  assert.match(noEnv.stderr, /\$\{apiPattern\}/)

  // --no-env + CLI 参数补齐 → 通过
  const withParams = await runCli([
    '--adapter', TESTBED_ADAPTER, '--no-env',
    '--param', 'apiPattern=/api/echo', '--param', 'shotName=cli-shot',
    'env-param.json',
  ], tmp)
  assert.equal(withParams.status, 0, withParams.stderr)
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out', 'env-param', 'cli-shot.png')))

  // 缺失环境变量：报变量名与已加载的环境文件
  write(tmp, 'broken.json', { envFiles: ['.env.test'], headers: { Authorization: 'Bearer env:NOT_SET_TOKEN' } })
  write(tmp, 'env-broken.json', headerEchoFlow('env-broken', 'x|none'))
  const broken = await runCli(['--adapter', TESTBED_ADAPTER, '--env', 'broken.json', 'env-broken.json'], tmp)
  assert.equal(broken.status, 1)
  assert.match(broken.stderr, /环境变量 NOT_SET_TOKEN 未定义/)
  assert.match(broken.stderr, /已加载的环境文件: \.env\.test/)
})

test('R15 e2e：CLI --env-file + --header env: / --param env: 引用（不建 profile 也不新建文件）', async (t) => {
  const tmp = tempDir(t)
  write(tmp, '.env.cli', [
    'CLI_AUTH=Bearer token-from-cli-file',
    'CLI_HDR=hdr-from-cli-file',
    'CLI_SHOT=cli-env-shot',
  ].join('\n'))
  write(tmp, 'env-cli.json', headerEchoFlow('env-cli', 'Bearer token-from-cli-file|hdr-from-cli-file', [
    { op: 'screenshot', name: '${shotName}' },
  ]))
  const result = await runCli([
    '--adapter', TESTBED_ADAPTER,
    '--env-file', '.env.cli',
    '--header', 'Authorization: env:CLI_AUTH',
    '--header', 'X-Smoke-Test: env:CLI_HDR',
    '--param', 'shotName=env:CLI_SHOT',
    'env-cli.json',
  ], tmp)
  assert.equal(result.status, 0, result.stderr)
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out', 'env-cli', 'cli-env-shot.png')))
  const reportRaw = fs.readFileSync(path.join(tmp, 'smoke-out', 'env-cli.json'), 'utf8')
  assert.equal(reportRaw.includes('token-from-cli-file'), false)
  assert.equal(reportRaw.includes('hdr-from-cli-file'), false)
})

/** 远程线用本地假环境：按路径返回不同页面，用来验证 baseUrl 优先级。 */
async function startPageServer(t, text) {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end('<!doctype html><html><body><h1 id="who">' + text + '</h1></body></html>')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((done) => server.close(done)))
  return 'http://127.0.0.1:' + server.address().port
}

test('R15 e2e 远程线：profile baseUrl（env 引用）覆盖 flow.baseUrl；--url env:<名> 与 CLI 覆盖 profile', async (t) => {
  const baseA = await startPageServer(t, '页面A')
  const baseB = await startPageServer(t, '页面B')
  const tmp = tempDir(t)
  write(tmp, '.env.test', 'SMOKE_BASE=' + baseA + '\n')
  write(tmp, 'smoke-env.json', { envFiles: ['.env.test'], baseUrl: 'env:SMOKE_BASE' })
  // flow 里写了一个不可用地址：profile baseUrl 应覆盖它
  write(tmp, 'remote-a.json', {
    kind: 'smoke-flow', version: 1, name: 'remote-a', target: 'any-app',
    baseUrl: 'http://127.0.0.1:9',
    steps: [
      { op: 'goto', path: '/' },
      { op: 'assert', target: '#who', text: '页面A' },
    ],
  })
  const fromProfile = await runCli(['remote-a.json'], tmp)
  assert.equal(fromProfile.status, 0, fromProfile.stderr)
  assert.match(fromProfile.stderr, /环境配置 baseUrl 覆盖 flow\.baseUrl/)
  const reportA = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'remote-a.json'), 'utf8'))
  assert.equal(reportA.baseUrl, baseA)

  // CLI --url 覆盖 profile baseUrl
  write(tmp, 'remote-b.json', {
    kind: 'smoke-flow', version: 1, name: 'remote-b', target: 'any-app',
    steps: [
      { op: 'goto', path: '/' },
      { op: 'assert', target: '#who', text: '页面B' },
    ],
  })
  const fromCliUrl = await runCli(['--url', baseB, 'remote-b.json'], tmp)
  assert.equal(fromCliUrl.status, 0, fromCliUrl.stderr)
  assert.match(fromCliUrl.stderr, /--url 覆盖环境配置 baseUrl/)

  // --no-env + --env-file + --url env:<名>
  const fromEnvRef = await runCli(['--no-env', '--env-file', '.env.test', '--url', 'env:SMOKE_BASE', 'remote-b.json'], tmp)
  assert.equal(fromEnvRef.status, 1, '页面B 断言在页面A 环境应失败（证明 URL 用的是 env 文件里的 baseA）')
  assert.match(fromEnvRef.stderr, /remote-b FAIL/)
  // 用 A 页面 flow 验证 --url env:<名> 解析成功
  const fromEnvRefA = await runCli(['--no-env', '--env-file', '.env.test', '--url', 'env:SMOKE_BASE', 'remote-a.json'], tmp)
  assert.equal(fromEnvRefA.status, 0, fromEnvRefA.stderr)
})
