'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { killProcessTree, pidAlive, waitForPidExit } = require('../dist/src/lib/processTree.cjs')

/** H2（2026-12-21）：Electron 收尾必须杀整树——只杀主进程会留下子进程占住 stdio 管道。 */
test('killProcessTree：连同子进程一起结束（Windows taskkill /T /F）', async (t) => {
  const parent = spawn(process.execPath, ['-e', [
    "const { spawn } = require('node:child_process')",
    "const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'inherit', 'inherit'] })",
    'process.stdout.write(String(c.pid) + "\\n")',
    'setInterval(() => {}, 1000)',
  ].join('; ')], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
  t.after(() => { try { parent.kill() } catch (_err) { /* ignore */ } })
  const childPid = await new Promise((resolve, reject) => {
    let buf = ''
    const timer = setTimeout(() => reject(new Error('child pid not printed')), 10000)
    parent.stdout.on('data', (chunk) => {
      buf += String(chunk)
      const m = /(\d+)\s*\n/.exec(buf)
      if (m) { clearTimeout(timer); resolve(Number(m[1])) }
    })
    parent.on('error', reject)
  })
  assert.ok(Number.isInteger(childPid) && childPid > 0)
  assert.equal(pidAlive(parent.pid), true)
  assert.equal(pidAlive(childPid), true)

  assert.equal(killProcessTree(parent.pid), true)
  assert.equal(await waitForPidExit(parent.pid, 5000), true, 'parent should exit')
  assert.equal(await waitForPidExit(childPid, 5000), true, 'child (tree) should exit')
  assert.equal(pidAlive(parent.pid), false)
  assert.equal(pidAlive(childPid), false)
})

test('pidAlive / waitForPidExit：当前进程活着，非法 pid 恒 false', async () => {
  assert.equal(pidAlive(process.pid), true)
  assert.equal(pidAlive(0), false)
  assert.equal(pidAlive(-1), false)
  assert.equal(await waitForPidExit(process.pid, 60, 10), false)
  assert.equal(await waitForPidExit(99999999, 60, 10), true)
  assert.equal(killProcessTree(0), false)
})
