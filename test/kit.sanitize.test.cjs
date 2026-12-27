'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {
  sanitizeEnvProfile,
  renderEnvExampleJson,
  renderEnvExampleDotenv,
  SENSITIVE_PARAM_RE,
} = require('../dist/src/kit/sanitizeEnv.cjs')
const { securityScan } = require('../dist/src/kit/buildKit.cjs')

function tempProject(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-kit-sanitize-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('sanitizeEnvProfile：baseUrl 真实地址 → env:SMOKE_BASE_URL；env 引用保留', () => {
  const replaced = sanitizeEnvProfile({ baseUrl: 'https://intranet.example.com:8443/app' })
  assert.equal(replaced.example.baseUrl, 'env:SMOKE_BASE_URL')
  assert.ok(replaced.envVars.some((v) => v.name === 'SMOKE_BASE_URL'))
  // 已是 env 引用的原样保留，不再重复登记变量
  const kept = sanitizeEnvProfile({ baseUrl: 'env:SMOKE_BASE_URL' })
  assert.equal(kept.example.baseUrl, 'env:SMOKE_BASE_URL')
  assert.equal(kept.envVars.filter((v) => v.name === 'SMOKE_BASE_URL').length, 1)
})

test('sanitizeEnvProfile：headers 值一律脱敏；Bearer env:X 形态保留', () => {
  const result = sanitizeEnvProfile({
    headers: {
      Authorization: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.real.signature',
      'X-Api-Key': 'sk-live-0123456789abcdef',
      'X-Custom': 'Bearer env:SMOKE_AUTH_TOKEN',
    },
  })
  assert.equal(result.example.headers.Authorization, 'env:SMOKE_HEADER_AUTHORIZATION')
  assert.equal(result.example.headers['X-Api-Key'], 'env:SMOKE_HEADER_X_API_KEY')
  // 头名里的 - 折成 _，仍能作环境变量名
  assert.ok(result.envVars.some((v) => v.name === 'SMOKE_HEADER_X_API_KEY'))
  // 既有 env 引用形态保留、不登记新变量
  assert.equal(result.example.headers['X-Custom'], 'Bearer env:SMOKE_AUTH_TOKEN')
  assert.ok(!result.envVars.some((v) => v.name.includes('CUSTOM')))
  // 整包任何地方都不留真实头值
  const json = renderEnvExampleJson(result)
  assert.ok(!json.includes('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'))
  assert.ok(!json.includes('sk-live-0123456789abcdef'))
})

test('sanitizeEnvProfile：storageState 文件路径不入模板；env 引用保留（内容语义）', () => {
  // 源是文件路径 → 模板直接省略 storageState（不强转 env: 占位逼测试把路径当内容填）
  const omitted = sanitizeEnvProfile({ storageState: 'C:/demo-fixture/auth/storageState.json' })
  assert.equal(omitted.example.storageState, undefined)
  assert.ok(!omitted.envVars.some((v) => v.name === 'SMOKE_STORAGE_STATE'))
  // 源是 env 引用 → 保留；语义是环境变量里放 storageState JSON 内容
  const kept = sanitizeEnvProfile({ storageState: 'env:MY_STATE' })
  assert.equal(kept.example.storageState, 'env:MY_STATE')
  assert.ok(kept.envVars.some((v) => v.name === 'MY_STATE'))
})

test('sanitizeEnvProfile：敏感参数名 / 非空值一律占位；非敏感空串保留；env 引用保留', () => {
  const result = sanitizeEnvProfile({
    params: {
      password: 'hunter2',
      keyword: '手机',
      note: '',
      mode: 'env:SMOKE_PARAM_MODE',
    },
  })
  assert.equal(result.example.params.password, 'env:SMOKE_PARAM_PASSWORD')
  assert.equal(result.example.params.keyword, 'env:SMOKE_PARAM_KEYWORD')
  assert.equal(result.example.params.note, '')
  assert.equal(result.example.params.mode, 'env:SMOKE_PARAM_MODE')
  assert.ok(result.envVars.some((v) => v.name === 'SMOKE_PARAM_PASSWORD'))
  assert.ok(!JSON.stringify(result.example).includes('hunter2'))
})

test('sanitizeEnvProfile：空 / 缺省 profile → 最小模板（envFiles 只引 .env，不复制真实 envFiles 内容）', () => {
  const minimal = sanitizeEnvProfile(null)
  assert.deepEqual(minimal.example.envFiles, ['.env'])
  assert.equal(minimal.example.baseUrl, 'env:SMOKE_BASE_URL')
  // 原项目 envFiles 指向真实 .env 也不复制，统一写模板引用
  const replaced = sanitizeEnvProfile({ envFiles: ['../secrets/.env.production'] })
  assert.deepEqual(replaced.example.envFiles, ['.env'])
  assert.ok(!JSON.stringify(replaced.example).includes('.env.production'))
})

test('SENSITIVE_PARAM_RE：方案词汇表全覆盖', () => {
  for (const word of ['password', 'pwd', 'clientSecret', 'accessToken', 'apiKey', 'authCode', 'cookie', 'username', 'account', 'phone', 'email']) {
    assert.ok(SENSITIVE_PARAM_RE.test(word), word + ' 应命中敏感词')
  }
  assert.ok(!SENSITIVE_PARAM_RE.test('timeout'))
})

test('renderEnvExampleDotenv：每个待填变量带用途注释，值留空', () => {
  const result = sanitizeEnvProfile({ baseUrl: 'https://x.example.com', params: { token: 't' } })
  const text = renderEnvExampleDotenv(result)
  assert.ok(text.includes('SMOKE_BASE_URL='))
  assert.ok(text.includes('SMOKE_PARAM_TOKEN='))
  assert.ok(!text.includes('https://x.example.com'))
  assert.ok(!text.includes('t\n'))
})

test('renderEnvExampleDotenv：按需开启区默认提供注释行，未声明变量不进待填清单', () => {
  const result = sanitizeEnvProfile(null)
  const text = renderEnvExampleDotenv(result)
  // 默认提供（先注释）：token 与 storageState 两行都在，且是注释形态
  assert.ok(text.includes('# SMOKE_API_TOKEN='))
  assert.ok(text.includes('# SMOKE_STORAGE_STATE='))
  assert.ok(text.includes('按需开启'))
  assert.ok(text.includes('"headers": { "Authorization": "Bearer env:SMOKE_API_TOKEN" }'))
  // 注释形态不进 envVars：待填清单仍然只有 SMOKE_BASE_URL
  assert.deepEqual(result.envVars.map((v) => v.name), ['SMOKE_BASE_URL'])
  // 已声明去重：profile 已引用的变量不重复出现在按需开启区
  const referenced = sanitizeEnvProfile({ headers: { Authorization: 'Bearer env:SMOKE_API_TOKEN' } })
  const refText = renderEnvExampleDotenv(referenced)
  assert.ok(refText.includes('\nSMOKE_API_TOKEN='))
  assert.ok(!refText.includes('# SMOKE_API_TOKEN='))
  assert.ok(refText.includes('# SMOKE_STORAGE_STATE='))
})

test('securityScan：真实凭据文件名与明文 Bearer token 全部拦下，.env.example 放行', (t) => {
  const dir = tempProject(t)
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.env'), 'TOKEN=abc')
  fs.writeFileSync(path.join(dir, '.env.example'), 'SMOKE_BASE_URL=\n')
  fs.writeFileSync(path.join(dir, 'smoke-env.local.json'), '{}')
  fs.writeFileSync(path.join(dir, 'storageState.json'), '{}')
  fs.writeFileSync(path.join(dir, 'my-secret.txt'), 'x')
  fs.writeFileSync(path.join(dir, 'clean.md'), '干净文档\n')
  fs.writeFileSync(path.join(dir, 'leak.md'), 'curl -H "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6.eyJzdWIi.abcd" \n')
  const hits = securityScan(dir)
  const joined = hits.join('\n')
  assert.ok(joined.includes('.env（真实凭据文件名）'), joined)
  assert.ok(joined.includes('smoke-env.local.json'), joined)
  assert.ok(joined.includes('storageState'), joined)
  assert.ok(joined.includes('secret'), joined)
  assert.ok(joined.includes('leak.md'), joined)
  assert.ok(!joined.includes('clean.md'), joined)
  assert.ok(!joined.includes('.env.example'), joined)
})

test('securityScan：干净目录零命中', (t) => {
  const dir = tempProject(t)
  fs.writeFileSync(path.join(dir, 'README.md'), '# kit\nBearer env:SMOKE_AUTH_TOKEN 形态不是明文\n')
  assert.deepEqual(securityScan(dir), [])
})
