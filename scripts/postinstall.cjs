#!/usr/bin/env node
'use strict'
/**
 * postinstall 包装（2026-12-21，B 档 BC10 后补）：
 * - 源码 checkout 首次 `npm ci`（dist/ 尚未构建，如 CI / 开发克隆）：静默跳过，不阻断安装；
 * - 发布包（package.json files 含 dist/ 与 scripts/postinstall.cjs）与已构建仓库：照常执行
 *   dist/bin/install-skill.cjs --postinstall（把 smoke-flow skill 装进消费项目）。
 */

const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const target = path.join(__dirname, '..', 'dist', 'bin', 'install-skill.cjs')
if (!fs.existsSync(target)) process.exit(0)
const res = spawnSync(process.execPath, [target, '--postinstall'], { stdio: 'inherit' })
process.exit(res.status === null ? 0 : res.status)
