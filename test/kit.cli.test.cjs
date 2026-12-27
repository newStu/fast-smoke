'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { buildKit } = require('../dist/src/kit/buildKit.cjs')

const KIT_BIN = path.join(__dirname, '..', 'dist', 'bin', 'kit.cjs')
const RUN_BIN = path.join(__dirname, '..', 'dist', 'bin', 'run.cjs')
const PKG_VERSION = require('../package.json').version

// 本地日期戳（与 buildKit 的 localDateStamp 同口径；不能用 UTC ISO——晚八点后差一天会假红）
function localDateStamp() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return '' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate())
}

/** 进程内调 bin/kit.cjs 的 main，捕获 stdout/stderr（kit 不走 testbed，无需 cliHarness） */
const kitModule = require(KIT_BIN)
function runKit(args, cwd) {
  const chunks = []
  const origOut = process.stdout.write
  const origErr = process.stderr.write
  const origCwd = process.cwd()
  process.stdout.write = (s) => { chunks.push(String(s)); return true }
  process.stderr.write = (s) => { chunks.push(String(s)); return true }
  process.chdir(cwd)
  // cwd 在 main 同步段读取、buildKit 显式接收；流恢复必须等 main 结束（否则捕获丢失）
  return kitModule.main(args).finally(() => {
    process.stdout.write = origOut
    process.stderr.write = origErr
    process.chdir(origCwd)
  }).then((status) => ({ status, output: chunks.join('') }))
}

function writeFixtureProject(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-kit-cli-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo-app', version: '1.0.0' }))
  fs.mkdirSync(path.join(dir, 'scripts', 'steps'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'scripts', 'steps', 'auth.steps.json'), JSON.stringify({
    kind: 'smoke-steps',
    version: 1,
    name: 'auth',
    description: '登录节点',
    steps: {
      'login-form': {
        description: '打开登录页并提交表单',
        params: { username: null, password: null },
        steps: [
          { op: 'goto', path: '/login' },
          { op: 'input', target: '#user', value: '${username}' },
          { op: 'input', target: '#pass', value: '${password}' },
        ],
      },
    },
  }, null, 2))
  fs.writeFileSync(path.join(dir, 'smoke-env.json'), JSON.stringify({
    baseUrl: 'https://demo.example.com',
    headers: { Authorization: 'Bearer real-token-abcdef0123456789' },
    params: { keyword: '手机' },
  }))
  fs.mkdirSync(path.join(dir, 'scripts', 'flows'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'scripts', 'flows', 'login.json'), JSON.stringify({
    kind: 'smoke-flow',
    version: 1,
    name: 'login',
    description: '登录冒烟',
    expected: '登录成功',
    expectedChecks: [{ op: 'request', urlPattern: '**', status: 200, atLeast: 1 }],
    steps: [{ use: 'login-form', username: 'tester', password: 'secret123' }],
  }, null, 2))
  fs.writeFileSync(path.join(dir, 'scripts', 'flows', 'big-one.json'), JSON.stringify({
    kind: 'smoke-flow',
    version: 1,
    name: 'big-one',
    expected: 'x',
    expectedChecks: [{ op: 'request', urlPattern: '**', status: 200, atLeast: 1 }],
    steps: [{ op: 'goto', path: '/' }, { op: 'wait', state: 'load' }, { op: 'assert', target: 'body', exists: true }],
  }))
  return dir
}

test('smoke-kit CLI：默认导出 zip + 完整包内容，脱敏零真实值', async (t) => {
  const project = writeFixtureProject(t)
  const result = await runKit([], project)
  assert.equal(result.status, 0, result.output)
  const base = 'demo-app-smoke-kit-' + localDateStamp()
  const zipPath = path.join(project, 'smoke-out', 'kit', base + '.zip')
  assert.ok(fs.existsSync(zipPath), 'zip 落在 smoke-out/kit/：<name>.zip')
  assert.equal(fs.readFileSync(zipPath).slice(0, 2).toString(), 'PK', 'zip 魔数')
  const kitDir = path.join(project, 'smoke-out', 'kit', base)
  for (const rel of ['README.md', 'NODES.md', 'smoke-env.example.json', '.env.example', '.gitignore', 'package.json', 'manifest.json', 'scripts/steps/auth.steps.json', 'scripts/flows/login.json']) {
    assert.ok(fs.existsSync(path.join(kitDir, rel)), '包内含 ' + rel)
  }
  // 示例 flow：自动挑选取前 2 条，含 use 的 login 排最前
  const flowFiles = fs.readdirSync(path.join(kitDir, 'scripts', 'flows')).sort()
  assert.deepEqual(flowFiles, ['big-one.json', 'login.json'])
  // 脱敏：真实 baseUrl / 头值 / 参数值一个都不在
  const example = fs.readFileSync(path.join(kitDir, 'smoke-env.example.json'), 'utf8')
  assert.ok(!example.includes('demo.example.com'))
  assert.ok(!example.includes('real-token-abcdef0123456789'))
  assert.ok(!example.includes('手机'))
  assert.ok(example.includes('env:SMOKE_HEADER_AUTHORIZATION'))
  const manifest = JSON.parse(fs.readFileSync(path.join(kitDir, 'manifest.json'), 'utf8'))
  // 示例 flow 脱敏：use 条目里的敏感名参数被移除（user 命中 username、pass 命中 password），
  // 改走 SMOKE_PARAM_* 待填变量——交接包不携带项目的测试账号
  const exportedFlowText = fs.readFileSync(path.join(kitDir, 'scripts', 'flows', 'login.json'), 'utf8')
  const exportedFlow = JSON.parse(exportedFlowText)
  assert.ok(!('username' in exportedFlow.steps[0]), 'username（含 user 敏感词）已移除')
  assert.ok(!('password' in exportedFlow.steps[0]), 'password（含 pass 敏感词）已移除')
  assert.equal(exportedFlow.steps[0].use, 'login-form')
  assert.ok(!exportedFlowText.includes('tester'))
  assert.ok(!exportedFlowText.includes('secret123'))
  assert.ok(manifest.pendingVars.includes('SMOKE_PARAM_PASSWORD'), '移除的参数自动进待填清单')
  assert.ok(manifest.pendingVars.includes('SMOKE_PARAM_USERNAME'))
  assert.equal(manifest.pendingVars.filter((v) => v === 'SMOKE_PARAM_PASSWORD').length, 1, '待填清单去重')
  const exampleProfile = JSON.parse(fs.readFileSync(path.join(kitDir, 'smoke-env.example.json'), 'utf8'))
  assert.equal(exampleProfile.params.password, 'env:SMOKE_PARAM_PASSWORD', '模板 params 补 env 引用（填了 .env 就能到节点）')
  assert.equal(exampleProfile.params.username, 'env:SMOKE_PARAM_USERNAME')
  assert.equal(manifest.kind, 'smoke-kit')
  assert.equal(manifest.nodeCount, 1)
  assert.equal(manifest.fastSmokeVersion, PKG_VERSION)
  assert.ok(manifest.pendingVars.includes('SMOKE_BASE_URL'))
  assert.ok(manifest.pendingVars.includes('SMOKE_PARAM_KEYWORD'))
  // 交接包 package.json：脚本齐全 + fast-smoke 依赖
  const kitPkg = JSON.parse(fs.readFileSync(path.join(kitDir, 'package.json'), 'utf8'))
  assert.equal(kitPkg.dependencies['fast-smoke'], PKG_VERSION)
  for (const script of ['smoke', 'dry-run', 'report', 'probe', 'list-steps']) {
    assert.ok(kitPkg.scripts[script], 'npm run ' + script + ' 可用')
  }
  // NODES.md 与节点库同源
  const nodes = fs.readFileSync(path.join(kitDir, 'NODES.md'), 'utf8')
  assert.ok(nodes.includes('`login-form`'))
  assert.ok(nodes.includes('SMOKE_PARAM_USERNAME'))
})

test('smoke-kit CLI：--no-zip 只出目录（AI 先补写业务说明的协作口径）', async (t) => {
  const project = writeFixtureProject(t)
  const result = await runKit(['--no-zip', '--name', 'my-kit'], project)
  assert.equal(result.status, 0, result.output)
  assert.ok(fs.existsSync(path.join(project, 'smoke-out', 'kit', 'my-kit', 'README.md')))
  assert.ok(!fs.existsSync(path.join(project, 'smoke-out', 'kit', 'my-kit.zip')), '不产 zip')
})

test('smoke-kit CLI：无项目上下文（空目录）也能出最小交接包', async (t) => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-kit-empty-'))
  t.after(() => fs.rmSync(empty, { recursive: true, force: true }))
  const result = await runKit(['--no-zip'], empty)
  assert.equal(result.status, 0, result.output)
  const kitRoot = path.join(empty, 'smoke-out', 'kit')
  const kitDir = path.join(kitRoot, fs.readdirSync(kitRoot)[0])
  const example = JSON.parse(fs.readFileSync(path.join(kitDir, 'scripts', 'flows', 'example.json'), 'utf8'))
  assert.equal(example.steps[0].op, 'goto', '无节点无 flow → 最简访问流骨架')
  const nodes = fs.readFileSync(path.join(kitDir, 'NODES.md'), 'utf8')
  assert.ok(nodes.includes('npm run probe'), '空包 NODES 提示先跑 probe')
})

test('smoke-kit CLI：非法 --name / 不存在的步骤库 → exit 1', async (t) => {
  const project = writeFixtureProject(t)
  const badName = await runKit(['--name', 'bad name/'], project)
  assert.equal(badName.status, 1)
  const missing = await runKit(['--steps', 'scripts/steps/nope.steps.json'], project)
  assert.equal(missing.status, 1)
  assert.ok(missing.output.includes('不存在'))
})

test('smoke-kit 安检：--steps 命中 secret 命名文件 → 拦截 exit 1、零脏包', async (t) => {
  const project = writeFixtureProject(t)
  fs.writeFileSync(path.join(project, 'scripts', 'steps', 'tokens-secret.steps.json'), JSON.stringify({
    kind: 'smoke-steps',
    version: 1,
    steps: { 'use-secret': { steps: [{ op: 'goto', path: '/' }] } },
  }))
  const result = await runKit(['--no-zip', '--steps', 'scripts/steps/tokens-secret.steps.json'], project)
  assert.equal(result.status, 1, '安检拦截退出码 1')
  assert.ok(result.output.includes('安检拦截'), result.output)
  const kitRoot = path.join(project, 'smoke-out', 'kit')
  const leftovers = fs.readdirSync(kitRoot).filter((n) => n.includes('smoke-kit'))
  assert.equal(leftovers.length, 0, '不留脏包目录')
})

test('buildKit --url：probe 物化节点库并入导出包（注入 runProbe 假实现）', async (t) => {
  const project = writeFixtureProject(t)
  const probeLib = {
    kind: 'smoke-steps',
    version: 1,
    name: 'probe-materialized',
    description: 'probe 物化',
    steps: {
      'probe.login-form-submit-1': {
        description: '提交登录表单（probe 物化）',
        params: { caseValue: 'user1' },
        meta: { probe: { recipeId: 'login-form-submit', patternId: 'form-password', selector: '#login-btn' } },
        steps: [{ op: 'click', target: '#login-btn' }],
      },
    },
  }
  const probeStepsPath = path.join(project, 'smoke-out', 'kit', 'probe', 'demo.example.com-login.probe.steps.json')
  fs.mkdirSync(path.dirname(probeStepsPath), { recursive: true })
  fs.writeFileSync(probeStepsPath, JSON.stringify(probeLib))
  const result = await buildKit({
    cwd: project,
    noZip: true,
    urls: ['https://demo.example.com/login'],
    runProbeFn: async () => ({ ok: true, stepsPath: probeStepsPath }),
  })
  assert.ok(result.ok, result.message)
  assert.equal(result.manifest.hasProbeNodes, true)
  assert.equal(result.nodeCount, 2, '项目节点 + probe 节点都进包')
  const nodes = fs.readFileSync(path.join(result.dir, 'NODES.md'), 'utf8')
  assert.ok(nodes.includes('probe 配方 `login-form-submit`'))
})

test('buildKit --url：probe 不可达 → errorKind env（CLI 映射 exit 2）', async (t) => {
  const project = writeFixtureProject(t)
  const result = await buildKit({
    cwd: project,
    noZip: true,
    urls: ['https://down.example.com'],
    runProbeFn: async () => ({ ok: false, errorKind: 'env', message: '预检不可达' }),
  })
  assert.equal(result.ok, false)
  assert.equal(result.errorKind, 'env')
})

test('验收清单：导出目录实跑 --list-steps 直接可用（runner 识别交接包步骤库）', async (t) => {
  const project = writeFixtureProject(t)
  const result = await runKit(['--no-zip'], project)
  assert.equal(result.status, 0, result.output)
  const kitDir = path.join(project, 'smoke-out', 'kit', 'demo-app-smoke-kit-' + localDateStamp())
  const listed = spawnSync(process.execPath, [RUN_BIN, '--list-steps'], { cwd: kitDir, encoding: 'utf8' })
  assert.equal(listed.status, 0, listed.stderr)
  assert.ok(listed.stdout.includes('login-form'), '交接包节点被 runner 识别：' + listed.stdout)
})
