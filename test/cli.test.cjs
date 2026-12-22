'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { parseArgs } = require('../dist/bin/run.cjs')
const { resolvePlaywrightFfmpeg } = require('../dist/src/export.cjs')

const RUNNER_BIN = path.join(__dirname, '..', 'dist', 'bin', 'run.cjs')
const TESTBED_ADAPTER = path.join(__dirname, '..', 'dist', 'src', 'testbed', 'adapter.cjs')
const FLOWS_DIR = path.join(__dirname, '..', 'dist', 'src', 'testbed', 'flows')
const EXPORT_PATH = path.join(__dirname, '..', 'dist', 'src', 'export.cjs')

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-cli-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function runCli(args, cwd) {
  // H4（2026-12-21）：并发负载下 Edge 启动 / --repeat 3 可能接近 60s，放宽到 120s
  return spawnSync(process.execPath, [RUNNER_BIN, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 120000,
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
  // 远程线（V2）：缺 --adapter 不再是语法错误（main 里按 flow.baseUrl 回退），--url 校验与互斥。
  assert.equal(parseArgs(['flow.json']).error, undefined)
  const remote = parseArgs(['--url', 'https://test-env.example.com', 'f.json'])
  assert.equal(remote.error, undefined)
  assert.equal(remote.url, 'https://test-env.example.com')
  assert.equal(parseArgs(['--url=https://test-env.example.com', 'f.json']).url, 'https://test-env.example.com')
  assert.match(parseArgs(['--url', 'test-env.example.com', 'f.json']).error, /绝对 URL/)
  assert.match(parseArgs(['--url', '', 'f.json']).error, /需要一个带协议的绝对 URL/)
  assert.match(parseArgs(['--adapter', 'a.cjs', '--url', 'https://x.example.com', 'f.json']).error, /不能同时使用/)
  assert.match(parseArgs(['--adapter', 'a.cjs']).error, /缺少 <flow.json>/)
  assert.match(parseArgs(['--adapter', 'a.cjs', 'f.json', '--repeat', '0']).error, /--repeat/)
  assert.equal(parseArgs(['--adapter', 'a.cjs', 'f.json', '--step-interval', '300']).stepInterval, 300)
  assert.equal(parseArgs(['--adapter', 'a.cjs', 'f.json', '--step-interval=0']).stepInterval, 0)
  assert.match(parseArgs(['--adapter', 'a.cjs', 'f.json', '--step-interval', '-1']).error, /--step-interval/)
  assert.match(parseArgs(['--adapter', 'a.cjs', 'f.json', '--step-interval', 'abc']).error, /--step-interval/)
  assert.match(parseArgs(['--adapter', 'a.cjs', 'f.json', '--nope']).error, /未知参数/)
  const state = parseArgs(['--url', 'https://x.example.com', '--storage-state', 'a.json', '--save-state', 'b.json', 'f.json'])
  assert.equal(state.storageState, 'a.json')
  assert.equal(state.saveState, 'b.json')
  assert.equal(parseArgs(['--url', 'https://x.example.com', '--storage-state=a.json', 'f.json']).storageState, 'a.json')
  assert.match(parseArgs(['--url', 'https://x.example.com', 'f.json', '--storage-state']).error, /--storage-state/)
  assert.match(parseArgs(['--url', 'https://x.example.com', 'f.json', '--save-state']).error, /--save-state/)
})

/** 远程线 e2e 用本地 http 服务假扮测试环境（托管 testbed fixture，与真远程 URL 同一条代码路径）。 */
function startRemoteEnv(t) {
  const http = require('node:http')
  const fixturePath = path.join(__dirname, '..', 'dist', 'src', 'testbed', 'fixture.html')
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(fs.readFileSync(fixturePath, 'utf8'))
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const base = 'http://127.0.0.1:' + server.address().port
      t.after(() => new Promise((done) => server.close(done)))
      resolve(base)
    })
  })
}

/**
 * 远程线 e2e 专用：异步 spawn 跑 CLI。
 * 不能用 runCli（spawnSync）——spawnSync 会阻塞本测试进程的事件循环，父进程里的假环境服务
 * 无法响应子进程的 preflight fetch，必超时（remote.reachable 假失败）。
 */
function runCliAsync(args, cwd) {
  const { spawn } = require('node:child_process')
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [RUNNER_BIN, ...args], { cwd })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    child.on('error', reject)
    child.on('close', (status) => resolve({ status, stdout, stderr }))
  })
}

test('CLI 远程线：--url 直连测试环境跑通（无 --adapter，退出 0）', async (t) => {
  const base = await startRemoteEnv(t)
  const tmp = tempDir(t)
  fs.writeFileSync(path.join(tmp, 'flow.json'), JSON.stringify({
    kind: 'smoke-flow',
    version: 1,
    name: 'remote-pass',
    // 任意项目的 flow 都能用远程线跑：target 不参与适配器一致性校验（anyTarget）
    target: 'some-app',
    steps: [
      { op: 'goto', 'path': '/fixture.html' },
      { op: 'assert', target: '#title', text: 'Testbed Fixture' },
    ],
  }))
  const result = await runCliAsync(['--url', base, 'flow.json'], tmp)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /remote-pass PASS exit=0/)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'remote-pass.json'), 'utf8'))
  assert.equal(report.pass, true)
  assert.equal(report.env, false)
})

test('CLI 远程线：flow.baseUrl 回退（无 --adapter 无 --url）与 --url 覆盖提示', async (t) => {
  const base = await startRemoteEnv(t)
  const tmp = tempDir(t)
  fs.writeFileSync(path.join(tmp, 'flow.json'), JSON.stringify({
    kind: 'smoke-flow',
    version: 1,
    name: 'remote-fallback',
    baseUrl: base,
    steps: [{ op: 'goto', 'path': '/fixture.html' }],
  }))
  const result = await runCliAsync(['flow.json'], tmp)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /remote-fallback PASS exit=0/)

  // --url 与 flow.baseUrl 同时存在：--url 胜出，stderr 提示覆盖发生
  const other = await startRemoteEnv(t)
  const tmp2 = tempDir(t)
  fs.writeFileSync(path.join(tmp2, 'flow.json'), JSON.stringify({
    kind: 'smoke-flow',
    version: 1,
    name: 'remote-override',
    baseUrl: base,
    steps: [{ op: 'goto', 'path': '/fixture.html' }],
  }))
  const result2 = await runCliAsync(['--url', other, 'flow.json'], tmp2)
  assert.equal(result2.status, 0, result2.stderr)
  assert.match(result2.stderr, new RegExp('--url 覆盖 flow\\.baseUrl'))
})

test('CLI 远程线：环境不可达退出 2（remote.reachable envChecks）', async (t) => {
  // 不起服务：连接被拒 = 环境不可达，应走 env 管道而不是功能失败
  const tmp = tempDir(t)
  fs.writeFileSync(path.join(tmp, 'flow.json'), JSON.stringify({
    kind: 'smoke-flow',
    version: 1,
    name: 'remote-env-fail',
    steps: [{ op: 'goto', 'path': '/' }],
  }))
  const deadPort = await findClosedPort()
  const result = runCli(['--url', 'http://127.0.0.1:' + deadPort, 'flow.json'], tmp)
  assert.equal(result.status, 2, result.stderr)
  assert.match(result.stderr, /remote-env-fail ENV-ERROR exit=2/)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'remote-env-fail.json'), 'utf8'))
  assert.equal(report.env, true)
  assert.equal(report.pass, false)
  assert.equal(report.envChecks[0].check, 'remote.reachable')
  assert.equal(report.envChecks[0].ok, false)
})

test('CLI 远程线：--storage-state 注入登录态 / --save-state 存出登录态（V2）', async (t) => {
  // 假测试环境：带 auth=1 cookie 才显示登录后页面（模拟登录阻拦）
  const http = require('node:http')
  const server = http.createServer((req, res) => {
    const logged = /(?:^|;\s*)auth=1(?:;|$)/.test(req.headers.cookie || '')
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(logged
      ? '<html><body><h1 id="who">欢迎回来</h1></body></html>'
      : '<html><body><h1 id="who">请登录</h1></body></html>')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((done) => server.close(done)))
  const base = 'http://127.0.0.1:' + server.address().port

  const tmp = tempDir(t)
  // 1) 已有登录态文件注入 → 直接看到登录后页面
  fs.writeFileSync(path.join(tmp, 'state.json'), JSON.stringify({
    cookies: [{ name: 'auth', value: '1', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }],
    origins: [],
  }))
  fs.writeFileSync(path.join(tmp, 'flow-auth.json'), JSON.stringify({
    kind: 'smoke-flow', version: 1, name: 'remote-auth',
    steps: [{ op: 'goto', path: '/' }, { op: 'assert', target: '#who', text: '欢迎回来' }],
  }))
  const withState = await runCliAsync(['--url', base, '--storage-state', 'state.json', 'flow-auth.json'], tmp)
  assert.equal(withState.status, 0, withState.stderr)

  // 2) 对照组：不注入登录态 → 登录拦截页
  fs.writeFileSync(path.join(tmp, 'flow-anon.json'), JSON.stringify({
    kind: 'smoke-flow', version: 1, name: 'remote-anon',
    steps: [{ op: 'goto', path: '/' }, { op: 'assert', target: '#who', text: '请登录' }],
  }))
  const anon = await runCliAsync(['--url', base, 'flow-anon.json'], tmp)
  assert.equal(anon.status, 0, anon.stderr)

  // 3) --save-state：登录 flow 用 setup 设 cookie 后存盘，再注入复用
  fs.writeFileSync(path.join(tmp, 'flow-login.json'), JSON.stringify({
    kind: 'smoke-flow', version: 1, name: 'remote-login',
    setup: [
      { op: 'goto', path: '/' },
      { op: 'evaluate', js: "document.cookie = 'auth=1; path/'" },
    ],
    steps: [{ op: 'goto', path: '/' }, { op: 'assert', target: '#who', text: '欢迎回来' }],
  }))
  const saved = await runCliAsync(['--url', base, '--save-state', 'out/saved.json', 'flow-login.json'], tmp)
  assert.equal(saved.status, 0, saved.stderr)
  const savedRaw = fs.readFileSync(path.join(tmp, 'out', 'saved.json'), 'utf8')
  assert.match(savedRaw, /"name":\s*"auth"/)
  const reuse = await runCliAsync(['--url', base, '--storage-state', 'out/saved.json', 'flow-auth.json'], tmp)
  assert.equal(reuse.status, 0, reuse.stderr)

  // 4) --storage-state 文件不存在 → 启动失败走 env 管道（exit 2）
  const missing = await runCliAsync(['--url', base, '--storage-state', 'nope.json', 'flow-auth.json'], tmp)
  assert.equal(missing.status, 2, missing.stderr)
  assert.match(missing.stderr, /ENV-ERROR exit=2/)
})

/** 找一个当前没人监听的端口（起完即关），用于构造「连接被拒」。 */
async function findClosedPort() {
  const http = require('node:http')
  return new Promise((resolve) => {
    const probe = http.createServer(() => {})
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port
      probe.close(() => resolve(port))
    })
  })
}

test('CLI：smoke-pass 跑通退出 0，stdout 为 JSONL 事件流，报告与截图落 smoke-out', (t) => {
  const tmp = tempDir(t)
  const flowPath = path.join(FLOWS_DIR, 'smoke-pass.json')
  const result = runCli(['--adapter', TESTBED_ADAPTER, flowPath], tmp)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /\[smoke-run\] smoke-pass PASS exit=0/)
  assert.match(result.stderr, /未生成 HTML 报告：.*--report/)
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
  // 录制前置：Playwright 自己 revision 的 ffmpeg（browsers.json 钉版本，旧目录不算数）
  const ffmpegCheck = resolvePlaywrightFfmpeg()
  if (!ffmpegCheck.ok) t.skip(ffmpegCheck.hint + '；跳过录制断言')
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
  assert.doesNotMatch(result.stderr, /未生成 HTML 报告/)
  const htmlPath = path.join(tmp, 'smoke-out', 'smoke-pass.report.html')
  assert.ok(fs.existsSync(htmlPath))
  const html = fs.readFileSync(htmlPath, 'utf8')
  assert.match(html, /smoke-pass 冒烟报告/)
  assert.match(html, /data-verdict="pass"/)
  assert.match(html, /verdict-label">通过</)
  assert.match(html, /data:image\/png;base64,/)
  assert.match(html, /冒烟场景表格/)
  assert.match(html, /待确定点/)
})

test('CLI：步骤库自动发现 scripts/steps/*.steps.json（use flow 免 --steps；--list-steps 自动扫描）', (t) => {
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

  const listed = runCli(['--list-steps'], tmp)
  assert.equal(listed.status, 0, listed.stderr)
  assert.match(listed.stdout, /log-hello/)
  assert.match(listed.stdout, /演示步骤/)

  const result = runCli(['--adapter', TESTBED_ADAPTER, 'scripts/flows/auto-steps.json'], tmp)
  assert.equal(result.status, 0, result.stderr)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'auto-steps.json'), 'utf8'))
  assert.equal(report.pass, true)
  assert.equal(report.steps.length, 1)
  assert.equal(report.steps[0].op, 'log')

  // 没有任何步骤库时 --list-steps 给明确提示（不是空输出）
  const empty = tempDir(t)
  const none = runCli(['--list-steps'], empty)
  assert.equal(none.status, 1)
  assert.match(none.stderr, /未找到步骤库/)
})

test('CLI：--require-steps 测试场景护栏（必须有步骤库，flow 只允许 use + screenshot/log，不允许裸 op）', (t) => {
  const tmp = tempDir(t)
  fs.mkdirSync(path.join(tmp, 'scripts', 'flows'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'scripts', 'flows', 'raw.json'), JSON.stringify({
    kind: 'smoke-flow', version: 1, name: 'raw', target: 'testbed',
    steps: [{ op: 'log', message: 'raw only' }],
  }))
  const noLib = runCli(['--adapter', TESTBED_ADAPTER, '--require-steps', 'scripts/flows/raw.json'], tmp)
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
  const mixed = runCli(['--adapter', TESTBED_ADAPTER, '--require-steps', 'scripts/flows/mixed.json'], tmp)
  assert.equal(mixed.status, 1)
  assert.match(mixed.stderr, /--require-steps 校验失败/)
  assert.match(mixed.stderr, /steps\[1\]: 测试场景只允许步骤库节点/)
  assert.match(mixed.stderr, /不允许裸 op "click"/)

  fs.writeFileSync(path.join(tmp, 'scripts', 'flows', 'test-ok.json'), JSON.stringify({
    kind: 'smoke-flow', version: 1, name: 'test-ok', target: 'testbed',
    steps: [{ use: 'log-hello' }, { op: 'screenshot', name: 'key-node' }, { op: 'log', message: 'done' }],
  }))
  const ok = runCli(['--adapter', TESTBED_ADAPTER, '--require-steps', 'scripts/flows/test-ok.json'], tmp)
  assert.equal(ok.status, 0, ok.stderr)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'test-ok.json'), 'utf8'))
  assert.equal(report.pass, true)

  // 只有裸 op、没 use：即便有步骤库也不允许
  fs.writeFileSync(path.join(tmp, 'scripts', 'flows', 'no-use.json'), JSON.stringify({
    kind: 'smoke-flow', version: 1, name: 'no-use', target: 'testbed',
    steps: [{ op: 'log', message: 'no use' }],
  }))
  const noUse = runCli(['--adapter', TESTBED_ADAPTER, '--require-steps', 'scripts/flows/no-use.json'], tmp)
  assert.equal(noUse.status, 1)
  assert.match(noUse.stderr, /没有任何步骤库节点/)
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

// ---------- V3 单C R6：--report-name / --out-dir / --env-label ----------

test('parseArgs：报告环境标识三参数（等号与空格两种写法）与非法值', () => {
  const ok = parseArgs(['--adapter', 'a.cjs', 'f.json', '--report-name', 'login-prod', '--out-dir', 'smoke-out/prod', '--env-label', 'test'])
  assert.equal(ok.error, undefined)
  assert.equal(ok.reportName, 'login-prod')
  assert.equal(ok.outDir, 'smoke-out/prod')
  assert.equal(ok.envLabel, 'test')
  const eq = parseArgs(['--report-name=x.json', 'f.json'])
  assert.equal(eq.reportName, 'x.json')
  assert.match(String(parseArgs(['f.json', '--report-name', '-bad']).error || ''), /安全文件名/)
  assert.match(String(parseArgs(['f.json', '--report-name']).error || ''), /安全文件名/)
  assert.match(String(parseArgs(['f.json', '--out-dir']).error || ''), /目录路径/)
  assert.match(String(parseArgs(['f.json', '--env-label', '  ']).error || ''), /非空标签/)
})

test('CLI：收尾后残留句柄时看门狗强制退出（结果码 + 提示，不无限挂住）', (t) => {
  const tmp = tempDir(t)
  const wrapper = path.join(tmp, 'lingering-adapter.cjs')
  fs.writeFileSync(wrapper, [
    `const base = require(${JSON.stringify(TESTBED_ADAPTER)})`,
    'module.exports = {',
    '  ...base,',
    '  async launch(opts) {',
    '    const h = await base.launch(opts)',
    '    return {',
    '      ...h,',
    '      async close() {',
    '        await h.close()',
    '        // 模拟 Electron / Playwright 收尾残留管道：活跃句柄把事件循环撑住不退出',
    '        setInterval(() => {}, 1000)',
    '      },',
    '    }',
    '  },',
    '}',
  ].join('\n'))
  fs.writeFileSync(path.join(tmp, 'flow.json'), JSON.stringify({
    kind: 'smoke-flow',
    version: 1,
    name: 'lingering-pass',
    target: 'testbed',
    steps: [
      { op: 'goto', path: '/fixture.html' },
      { op: 'assert', target: '#title', text: 'Testbed Fixture' },
    ],
  }))
  const result = runCli(['--adapter', wrapper, 'flow.json'], tmp)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /lingering-pass PASS exit=0/)
  assert.match(result.stderr, /残留句柄，强制退出/)
})
