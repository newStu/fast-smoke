'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { describeDryRunSpawnFailure, dryRunFlow } = require('../dist/src/mcp/tools.cjs')

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-mcp-dry-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** H3（2026-12-21）：spawnSync 超时（result.error=ETIMEDOUT / signal）与启动失败分开报。 */
test('describeDryRunSpawnFailure：超时被杀不再误报为「子进程启动失败」', () => {
  const timeoutErr = Object.assign(new Error('spawnSync ... ETIMEDOUT'), { code: 'ETIMEDOUT' })
  const timedOut = describeDryRunSpawnFailure({ error: timeoutErr, signal: 'SIGTERM' }, 1200)
  assert.match(timedOut, /dry-run 超过 1200ms 被终止/)
  assert.doesNotMatch(timedOut, /启动失败/)

  const bySignal = describeDryRunSpawnFailure({ signal: 'SIGTERM' }, 2000)
  assert.match(bySignal, /超过 2000ms 被终止（signal=SIGTERM）/)

  const startErr = Object.assign(new Error('spawnSync node ENOENT'), { code: 'ENOENT' })
  const failed = describeDryRunSpawnFailure({ error: startErr }, 1000)
  assert.match(failed, /dry-run 子进程启动失败/)
  assert.match(failed, /ENOENT/)

  assert.equal(describeDryRunSpawnFailure({ status: 0, signal: null, error: undefined }, 1000), null)
})

test('smoke_dry_run 端到端：子进程超时 → 报「超过 timeoutMs 被终止」而非启动失败', async (t) => {
  const cwd = tempDir(t)
  const exportPath = path.join(__dirname, '..', 'dist', 'src', 'export.cjs')
  fs.mkdirSync(path.join(cwd, 'scripts', 'flows'), { recursive: true })
  fs.writeFileSync(path.join(cwd, 'scripts', 'smoke-adapter.cjs'), [
    "'use strict'",
    "const { defineAdapter } = require(" + JSON.stringify(exportPath) + ')',
    "module.exports = defineAdapter({ name: 'slow', async launch() { await new Promise((resolve) => setTimeout(resolve, 60000)); return { page: {}, close() {} } } })",
  ].join('\n'))
  fs.writeFileSync(path.join(cwd, 'scripts', 'flows', 'slow.json'), JSON.stringify({
    kind: 'smoke-flow',
    version: 1,
    name: 'slow',
    target: 'slow',
    steps: [{ op: 'log', message: 'hang' }],
  }))
  await assert.rejects(
    () => dryRunFlow({ flow: 'slow', timeoutMs: 1000 }, { cwd }),
    (err) => /dry-run 超过 1000ms 被终止/.test(err.message) && !/启动失败/.test(err.message),
  )
})
