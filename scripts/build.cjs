#!/usr/bin/env node
'use strict'
/**
 * 构建脚本（类型面方案 B 档，Q1=B：包发编译产物 dist/，2026-12-21）：
 * 1. bin/ + src/ 里的 .cjs / 资产（.json / .html）→ **逐字节拷贝**到 dist/ 镜像结构
 *    （未迁移模块零改动零风险；改源码后必须重跑 npm run build，test 的 pretest 会自动跑）；
 * 2. .ts / .cts 源（迁移批次逐步增加）→ tsc -p tsconfig.build.json 编译出 dist 下对应 .cjs + .d.ts。
 * dist 即发布物（package.json files=dist/）；skills/ / types/ / LICENSE / README 由 files 字段直发不走构建。
 */

const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const DIST = path.join(ROOT, 'dist')
const COPY_DIRS = ['bin', 'src']
const COPY_EXT = new Set(['.cjs', '.json', '.html'])
const TS_EXT = new Set(['.ts', '.cts'])

function walk(dir, fn) {
  if (!fs.existsSync(dir)) return
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, fn)
    else fn(full)
  }
}

function main() {
  const t0 = Date.now()
  fs.rmSync(DIST, { recursive: true, force: true })
  let copied = 0
  const tsFiles = []
  for (const dir of COPY_DIRS) {
    walk(path.join(ROOT, dir), (file) => {
      const ext = path.extname(file)
      const rel = path.relative(ROOT, file)
      if (TS_EXT.has(ext)) {
        tsFiles.push(rel)
        return
      }
      if (!COPY_EXT.has(ext)) return
      const out = path.join(DIST, rel)
      fs.mkdirSync(path.dirname(out), { recursive: true })
      fs.copyFileSync(file, out)
      copied += 1
    })
  }
  if (tsFiles.length) {
    const tsc = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc')
    const res = spawnSync(process.execPath, [tsc, '-p', 'tsconfig.build.json'], { cwd: ROOT, stdio: 'inherit' })
    if (res.status !== 0) {
      process.stderr.write('[build] tsc 编译失败\n')
      process.exit(res.status || 1)
    }
  }
  console.log('[build] dist/ ready: ' + copied + ' files copied' + (tsFiles.length ? ', ' + tsFiles.length + ' ts compiled' : '') + ' (' + (Date.now() - t0) + 'ms)')
}

if (require.main === module) main()
module.exports = { COPY_DIRS, COPY_EXT, TS_EXT }
