'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const poolEnvBefore = process.env.SMOKE_RUNNER_TESTBED_POOL
const { createCliHarness } = require('../test-support/cliHarness.cjs')

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-cli-harness-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeBin(t, source) {
  const dir = tempDir(t)
  const file = path.join(dir, 'fake-cli.cjs')
  fs.writeFileSync(file, source, 'utf8')
  return file
}

test('cliHarness：加载后不改动 worker 的 SMOKE_RUNNER_TESTBED_POOL（真 spawn 子进程不继承池化）', () => {
  assert.equal(process.env.SMOKE_RUNNER_TESTBED_POOL, poolEnvBefore)
})

test('cliHarness：同进程直调 async main——捕获 stdout/stderr、传 argv、返回退出码，cwd 与 env 调用后复位', async (t) => {
  const bin = writeBin(t, [
    "'use strict'",
    'exports.main = async function main(argv) {',
    "  process.stdout.write('out:' + argv.join(',') + '\\n')",
    "  process.stderr.write('[fake] ' + (process.env.SMOKE_HARNESS_ENV || 'unset') + '\\n')",
    "  process.stdout.write('cwd:' + process.cwd() + '\\n')",
    "  return argv[0] === 'fail' ? 1 : 0",
    '}',
  ].join('\n'))
  const work = tempDir(t)
  const beforeCwd = process.cwd()
  const beforeEnv = process.env.SMOKE_HARNESS_ENV
  const run = createCliHarness(bin)

  const pass = await run(['a', 'b'], work, { env: { SMOKE_HARNESS_ENV: 'v1' } })
  assert.equal(pass.status, 0)
  assert.equal(pass.stdout.startsWith('out:a,b\n'), true)
  assert.equal(pass.stdout.split('\n')[1].startsWith('cwd:'), true)
  assert.notEqual(pass.stdout.split('\n')[1], 'cwd:' + beforeCwd)
  assert.equal(pass.stderr, '[fake] v1\n')
  assert.equal(process.cwd(), beforeCwd)
  assert.equal(process.env.SMOKE_HARNESS_ENV, beforeEnv)

  const fail = await run(['fail'], work)
  assert.equal(fail.status, 1)
  assert.equal(fail.stdout.startsWith('out:fail\n'), true)
  assert.equal(fail.stderr, '[fake] unset\n')
})

test('cliHarness：同步 main 与抛错路径——返回值即退出码，异常后仍复位 cwd / env / process.exitCode', async (t) => {
  const bin = writeBin(t, [
    "'use strict'",
    'exports.main = function main(argv) {',
    "  process.stdout.write('sync:' + argv[0] + '\\n')",
    "  process.stderr.write('err:' + argv[0] + '\\n')",
    '  process.exitCode = 7',
    "  if (argv[0] === 'throw') throw new Error('boom')",
    '  return 2',
    '}',
  ].join('\n'))
  const work = tempDir(t)
  const beforeCwd = process.cwd()
  const beforeExitCode = process.exitCode
  const run = createCliHarness(bin)

  const result = await run(['ok'], work, { env: { SMOKE_HARNESS_ENV: 'v2' } })
  assert.deepEqual(result, { status: 2, stdout: 'sync:ok\n', stderr: 'err:ok\n' })
  assert.equal(process.cwd(), beforeCwd)
  assert.equal(process.exitCode, beforeExitCode)
  assert.equal(process.env.SMOKE_HARNESS_ENV, undefined)

  await assert.rejects(() => run(['throw'], work, { env: { SMOKE_HARNESS_ENV: 'v3' } }), /boom/)
  assert.equal(process.cwd(), beforeCwd)
  assert.equal(process.exitCode, beforeExitCode)
  assert.equal(process.env.SMOKE_HARNESS_ENV, undefined)
})
