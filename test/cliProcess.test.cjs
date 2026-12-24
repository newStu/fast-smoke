'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { parseArgs } = require('../dist/bin/run.cjs')

const RUNNER_BIN = path.join(__dirname, '..', 'dist', 'bin', 'run.cjs')
const TESTBED_ADAPTER = path.join(__dirname, '..', 'dist', 'src', 'testbed', 'adapter.cjs')
const EXPORT_PATH = path.join(__dirname, '..', 'dist', 'src', 'export.cjs')

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-cli-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** 真进程语义保留（退出码全链路 / 看门狗强退）：spawnSync 跑子进程。 */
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
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'env-fail', 'env-fail.json'), 'utf8'))
  assert.equal(report.env, true)
  assert.equal(report.pass, false)
  assert.equal(report.envChecks[0].ok, false)
  assert.match(report.envChecks[0].hint, /edge not available/)
})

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
