'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const zlib = require('node:zlib')
const { renderNodesMd } = require('../dist/src/kit/renderNodesMd.cjs')
const { renderReadme } = require('../dist/src/kit/renderReadme.cjs')
const { createZip, crc32, normalizeZipName } = require('../dist/src/kit/zip.cjs')

function makeLib() {
  return {
    kind: 'smoke-steps',
    version: 1,
    name: 'auth',
    description: '登录节点库',
    steps: {
      'login-form': {
        description: '打开登录页并提交表单',
        params: { username: null, password: null, wait: '800' },
        requires: [],
        steps: [
          { op: 'goto', path: '/login' },
          { op: 'input', target: '#user', value: '${username}' },
          { op: 'input', target: '#pass', value: '${password}' },
          { op: 'wait', target: '#dashboard', timeout: '${wait}' },
        ],
      },
    },
  }
}

function makeProbeLib() {
  return {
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
}

test('renderNodesMd：参数表 / requires / 来源徽标 / SMOKE_PARAM 覆盖名齐全', () => {
  const md = renderNodesMd([{ path: 'scripts/steps/auth.steps.json', lib: makeLib() }])
  assert.ok(md.includes('# 节点速查表（NODES）'))
  assert.ok(md.includes('### `login-form`'))
  assert.ok(md.includes('打开登录页并提交表单'))
  assert.ok(md.includes('| `username` | 是 | — | `SMOKE_PARAM_USERNAME` |'))
  assert.ok(md.includes('| `wait` | 否 | 800 | `SMOKE_PARAM_WAIT` |'))
  assert.ok(md.includes('来源：项目沉淀'))
  assert.ok(md.includes('共 1 个节点库 / 1 个节点'))
  // probe 节点带配方徽标与 use 粘贴示例
  const probeMd = renderNodesMd([{ path: 'scripts/steps/probe.steps.json', lib: makeProbeLib() }])
  assert.ok(probeMd.includes('probe 配方 `login-form-submit`'))
  assert.ok(probeMd.includes('"use": "probe.login-form-submit-1"'))
  assert.ok(probeMd.includes('<待填>'))
})

test('renderNodesMd：空库产出可用骨架提示', () => {
  const md = renderNodesMd([])
  assert.ok(md.includes('npm run probe'))
  assert.ok(!md.includes('undefined'))
})

test('renderReadme：三步流程 / 待填清单 / 内网离线 / 退出码齐全，零真实值', () => {
  const md = renderReadme({
    name: 'demo-smoke-kit-20261227',
    date: '2026-12-27',
    fastSmokeVersion: '0.12.0',
    stepLibraries: ['scripts/steps/auth.steps.json'],
    nodeCount: 1,
    hasProbeNodes: false,
    flows: ['scripts/flows/example.json'],
    envVars: [{ name: 'SMOKE_BASE_URL', purpose: '测试环境地址' }],
  })
  assert.ok(md.includes('# 冒烟测试交接包：demo-smoke-kit-20261227'))
  assert.ok(md.includes('## 第 1 步：装环境'))
  assert.ok(md.includes('## 第 2 步：填你自己的测试账号与环境'))
  assert.ok(md.includes('smoke-env.local.json'))
  assert.ok(md.includes('| `SMOKE_BASE_URL` | 测试环境地址 |'))
  assert.ok(md.includes('各自独立的测试账号'))
  assert.ok(md.includes('## 内网 / 离线环境'))
  assert.ok(md.includes('file:./fast-smoke-<版本>.tgz'))
  assert.ok(md.includes('`0` 全部通过 / `1` 用例失败或用法错误 / `2` 环境问题'))
  assert.ok(md.includes('npm run dry-run -- scripts/flows/example.json'))
  assert.ok(md.includes('[NODES.md](NODES.md)'))
})

// ---- zip 写入器：自解析校验（无第三方解压依赖，直接按 ZIP 结构走 central directory 回读） ----

/** 极简 ZIP 回读：EOCD → central directory → 逐条 inflateRaw 比对 */
function readZipEntries(buf) {
  // EOCD 签名固定从尾部 22 字节内找（无 comment）
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 256); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  assert.ok(eocd >= 0, 'EOCD 签名存在')
  const count = buf.readUInt16LE(eocd + 8)
  const centralStart = buf.readUInt32LE(eocd + 16)
  const entries = []
  let ptr = centralStart
  for (let i = 0; i < count; i += 1) {
    assert.equal(buf.readUInt32LE(ptr), 0x02014b50, 'central 签名')
    const flags = buf.readUInt16LE(ptr + 8)
    const method = buf.readUInt16LE(ptr + 10)
    const crc = buf.readUInt32LE(ptr + 16)
    const csize = buf.readUInt32LE(ptr + 20)
    const usize = buf.readUInt32LE(ptr + 24)
    const nameLen = buf.readUInt16LE(ptr + 28)
    const localOffset = buf.readUInt32LE(ptr + 42)
    const name = buf.slice(ptr + 46, ptr + 46 + nameLen).toString('utf8')
    assert.equal(flags & 0x800, 0x800, 'UTF-8 名字标志（' + name + '）')
    // local header 偏移与数据回读
    assert.equal(buf.readUInt32LE(localOffset), 0x04034b50, 'local 签名')
    const localNameLen = buf.readUInt16LE(localOffset + 26)
    const localExtraLen = buf.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const data = buf.slice(dataStart, dataStart + csize)
    const raw = method === 8 ? zlib.inflateRawSync(data) : data
    assert.equal(raw.length, usize, name + ' 解压后长度一致')
    assert.equal(crc32(raw), crc, name + ' CRC-32 一致')
    entries.push({ name, method, data: raw })
    ptr += 46 + nameLen
  }
  return entries
}

test('createZip：多文件 / 目录条目 / 中文文件名 roundtrip', () => {
  const entries = [
    { name: 'README.md', data: Buffer.from('# kit 手册\n\n内容行\n', 'utf8') },
    { name: 'scripts/steps/auth.steps.json', data: Buffer.from(JSON.stringify({ kind: 'smoke-steps', version: 1, steps: {} }), 'utf8') },
    { name: 'scripts/steps/', data: Buffer.alloc(0) },
    { name: '附件/说明-中文.txt', data: Buffer.from('中文名称条目', 'utf8') },
    { name: 'empty.txt', data: Buffer.alloc(0) },
  ]
  const zip = createZip(entries)
  const readBack = readZipEntries(zip)
  assert.equal(readBack.length, entries.length)
  for (let i = 0; i < entries.length; i += 1) {
    assert.equal(readBack[i].name, normalizeZipName(entries[i].name))
    assert.deepEqual(readBack[i].data, entries[i].data)
  }
})

test('createZip：确定性——同输入同输出（交接包重导出可 diff）', () => {
  const entries = [{ name: 'a.txt', data: Buffer.from('hello world hello world hello world', 'utf8') }]
  assert.deepEqual(createZip(entries), createZip(entries))
})

test('createZip：大文件压缩生效（method=8 且体积变小）', () => {
  const big = Buffer.from('smoke'.repeat(10000), 'utf8')
  const zip = createZip([{ name: 'big.txt', data: big }])
  const entries = readZipEntries(zip)
  assert.equal(entries[0].method, 8)
  assert.ok(zip.length < big.length, '压缩后应小于原体积')
})
