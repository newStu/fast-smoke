'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {
  parseEnvFile,
  parseEnvProfile,
  mergeEnvProfiles,
  buildEnvLookup,
  expandEnvRefs,
  wholeEnvRefName,
  discoverEnvProfileFiles,
  loadEnvConfig,
  mergeHeaderEntries,
  DEFAULT_ENV_PROFILE,
  LOCAL_ENV_PROFILE,
} = require('../dist/src/lib/envConfig.cjs')
const { expandFlowSteps } = require('../dist/src/lib/stepLibrary.cjs')

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-envconfig-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function write(dir, name, content) {
  const file = path.join(dir, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2))
  return file
}

test('R15 parseEnvFile：dotenv 语法（注释 / export / 引号 / 行尾注释 / 转义 / 行号报错）', () => {
  const parsed = parseEnvFile([
    '# full-line comment',
    '',
    'SMOKE_TOKEN = token-abc',
    'export SMOKE_BASE="https://example.com/api"',
    "SINGLE='value with # hash'",
    'WITH_EQUALS=a=b=c',
    'INLINE_COMMENT=plain-value # trailing comment',
    'DOUBLE_ESCAPE="line1\\nline2"',
    'DUP=first',
    'DUP=second',
  ].join('\r\n'))
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.errors, [])
  assert.equal(parsed.values.SMOKE_TOKEN, 'token-abc')
  assert.equal(parsed.values.SMOKE_BASE, 'https://example.com/api')
  assert.equal(parsed.values.SINGLE, 'value with # hash')
  assert.equal(parsed.values.WITH_EQUALS, 'a=b=c')
  assert.equal(parsed.values.INLINE_COMMENT, 'plain-value')
  assert.equal(parsed.values.DOUBLE_ESCAPE, 'line1\nline2')
  assert.equal(parsed.values.DUP, 'second')

  const bad = parseEnvFile('OK=1\nnot-a-pair\n1BAD=2\n')
  assert.equal(bad.ok, false)
  assert.deepEqual(bad.errors.map((e) => e.line), [2, 3])
  assert.match(bad.errors[0].message, /KEY=VALUE/)
  assert.match(bad.errors[1].message, /变量名非法/)
})

test('R15 parseEnvProfile：字段校验（未知字段 / 类型 / 头名 / params 值）', () => {
  const ok = parseEnvProfile({
    envFiles: ['.env.test'],
    baseUrl: 'https://test-env.example.com',
    headers: { Authorization: 'Bearer env:SMOKE_TOKEN' },
    storageState: 'env:SMOKE_STATE',
    params: { tenant: 'test', retries: 2, retryAnyway: true },
  })
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.profile, {
    envFiles: ['.env.test'],
    baseUrl: 'https://test-env.example.com',
    headers: { Authorization: 'Bearer env:SMOKE_TOKEN' },
    storageState: 'env:SMOKE_STATE',
    params: { tenant: 'test', retries: 2, retryAnyway: true },
  })

  const bad = parseEnvProfile({
    envFiles: [],
    baseUrl: '',
    headers: { 'Bad Name': 'x', Empty: '' },
    storageState: 123,
    params: { '1bad': 'x', obj: { a: 1 }, ok: 'v' },
    unknownField: true,
  }, 'p')
  assert.equal(bad.ok, false)
  const paths = bad.errors.map((e) => e.path)
  for (const expected of ['p.unknownField', 'p.envFiles', 'p.baseUrl', 'p.storageState', 'p.headers.Bad Name', 'p.headers.Empty', 'p.params.1bad', 'p.params.obj']) {
    assert.ok(paths.includes(expected), '缺少校验错误: ' + expected + ' in ' + JSON.stringify(paths))
  }
  const notObject = parseEnvProfile([])
  assert.equal(notObject.ok, false)
  assert.match(notObject.errors[0].message, /JSON 对象/)
})

test('R15 mergeEnvProfiles：.local 覆盖（headers 大小写不敏感、params 合并、envFiles 拼接）', () => {
  const base = {
    envFiles: ['.env', '.env.shared'],
    baseUrl: 'https://base.example.com',
    headers: { Authorization: 'Bearer base', 'X-Trace': 't1' },
    storageState: 'base-state.json',
    params: { tenant: 'base', shot: 'base-shot' },
  }
  const local = {
    envFiles: ['.env.local'],
    baseUrl: 'https://local.example.com',
    headers: { authorization: 'Bearer local' },
    params: { tenant: 'local' },
  }
  const merged = mergeEnvProfiles(base, local)
  assert.deepEqual(merged.envFiles, ['.env', '.env.shared', '.env.local'])
  assert.equal(merged.baseUrl, 'https://local.example.com')
  assert.equal(merged.storageState, 'base-state.json')
  assert.deepEqual(merged.headers, { 'X-Trace': 't1', authorization: 'Bearer local' })
  assert.deepEqual(merged.params, { tenant: 'local', shot: 'base-shot' })
})

test('R15 expandEnvRefs：整值 / 嵌入 / 多引用 / 缺失收集 / 无引用原样', () => {
  const lookup = { TOKEN: 'abc', HOST: 'h.example.com' }
  assert.deepEqual(expandEnvRefs('env:TOKEN', lookup), { ok: true, value: 'abc', missing: [] })
  assert.deepEqual(expandEnvRefs('Bearer env:TOKEN', lookup), { ok: true, value: 'Bearer abc', missing: [] })
  assert.deepEqual(expandEnvRefs('https://env:HOST/api?t=env:TOKEN', lookup), { ok: true, value: 'https://h.example.com/api?t=abc', missing: [] })
  assert.deepEqual(expandEnvRefs('no reference', lookup), { ok: true, value: 'no reference', missing: [] })
  const missing = expandEnvRefs('Bearer env:MISSING_A + env:MISSING_B', lookup)
  assert.equal(missing.ok, false)
  assert.deepEqual(missing.missing, ['MISSING_A', 'MISSING_B'])
  // 空串环境变量视为未定义
  const empty = expandEnvRefs('env:EMPTY', { EMPTY: '' })
  assert.equal(empty.ok, false)
  assert.deepEqual(empty.missing, ['EMPTY'])
  assert.equal(wholeEnvRefName('env:STATE'), 'STATE')
  assert.equal(wholeEnvRefName('Bearer env:STATE'), null)
})

test('R15 buildEnvLookup：进程环境（非空）> CLI --env-file > profile envFiles，同级后者优先', () => {
  const lookup = buildEnvLookup({
    processEnv: { SHARED: 'from-process', ONLY_PROCESS: 'p', EMPTY_PROC: '' },
    cliEnvFiles: [{ SHARED: 'from-cli-1', CLI_A: 'c1', EMPTY_PROC: 'from-cli' }, { SHARED: 'from-cli-2', CLI_B: 'c2' }],
    profileEnvFiles: [{ SHARED: 'from-profile-1', PROFILE_A: 'f1' }, { SHARED: 'from-profile-2', PROFILE_B: 'f2' }],
  })
  assert.equal(lookup.SHARED, 'from-process')
  assert.equal(lookup.ONLY_PROCESS, 'p')
  assert.equal(lookup.CLI_A, 'c1')
  assert.equal(lookup.CLI_B, 'c2')
  assert.equal(lookup.PROFILE_A, 'f1')
  assert.equal(lookup.PROFILE_B, 'f2')
  // 进程环境空串不算设置，让位给 env 文件
  assert.equal(lookup.EMPTY_PROC, 'from-cli')

  const withoutProcess = buildEnvLookup({
    processEnv: {},
    cliEnvFiles: [{ SHARED: 'from-cli-1' }, { SHARED: 'from-cli-2' }],
    profileEnvFiles: [{ SHARED: 'from-profile' }],
  })
  assert.equal(withoutProcess.SHARED, 'from-cli-2')
})

test('R15 mergeHeaderEntries：CLI 同名（大小写不敏感）覆盖 profile', () => {
  const merged = mergeHeaderEntries(
    [{ name: 'Authorization', value: 'Bearer profile' }, { name: 'X-Trace', value: 't1' }],
    [{ name: 'authorization', value: 'Bearer cli' }],
  )
  assert.deepEqual(merged, [
    { name: 'X-Trace', value: 't1' },
    { name: 'authorization', value: 'Bearer cli' },
  ])
})

test('R15 discoverEnvProfileFiles：默认自动发现 smoke-env.json + smoke-env.local.json；--env 显式；--no-env 关闭', (t) => {
  const dir = tempDir(t)
  assert.deepEqual(discoverEnvProfileFiles(dir), [])
  write(dir, DEFAULT_ENV_PROFILE, {})
  assert.deepEqual(discoverEnvProfileFiles(dir), [path.join(dir, DEFAULT_ENV_PROFILE)])
  write(dir, LOCAL_ENV_PROFILE, {})
  assert.deepEqual(discoverEnvProfileFiles(dir), [path.join(dir, DEFAULT_ENV_PROFILE), path.join(dir, LOCAL_ENV_PROFILE)])
  assert.deepEqual(discoverEnvProfileFiles(dir, { profilePath: 'custom.json' }), [path.join(dir, 'custom.json')])
  assert.deepEqual(discoverEnvProfileFiles(dir, { noEnv: true }), [])
})

test('R15 loadEnvConfig：自动发现 + .local 本地覆盖 + envFiles 复用原项目 .env + wildcard 引用解析', (t) => {
  const dir = tempDir(t)
  write(dir, '.env.test', [
    'SMOKE_TOKEN=token-from-dotenv',
    'SMOKE_BASE=https://dotenv.example.com',
    'SMOKE_STATE={"cookies":[],"origins":[]}',
  ].join('\n'))
  write(dir, '.env.local', 'SMOKE_TOKEN=token-from-local-file\n')
  write(dir, DEFAULT_ENV_PROFILE, {
    envFiles: ['.env.test'],
    baseUrl: 'env:SMOKE_BASE',
    headers: { Authorization: 'Bearer env:SMOKE_TOKEN', 'X-Tenant': 'env:TENANT' },
    storageState: 'env:SMOKE_STATE',
    params: { shotName: 'from-profile', tenant: 'env:TENANT' },
  })
  write(dir, LOCAL_ENV_PROFILE, {
    headers: { 'x-tenant': 'local-tenant' },
    params: { shotName: 'from-local-profile' },
  })

  const loaded = loadEnvConfig({ cwd: dir, env: { TENANT: 'tenant-from-process' } })
  assert.equal(loaded.ok, true, JSON.stringify(loaded.errors))
  assert.deepEqual(loaded.profiles, [DEFAULT_ENV_PROFILE, LOCAL_ENV_PROFILE])
  assert.deepEqual(loaded.envFiles, ['.env.test'])
  assert.equal(loaded.baseUrl, 'https://dotenv.example.com')
  assert.deepEqual(loaded.headers, [
    { name: 'Authorization', value: 'Bearer token-from-dotenv' },
    { name: 'x-tenant', value: 'local-tenant' },
  ])
  // storageState 整值 env:<名> 保留语义（runFlow 用同一 lookup 解析）
  assert.equal(loaded.storageState, 'env:SMOKE_STATE')
  assert.equal(loaded.lookup.SMOKE_STATE, '{"cookies":[],"origins":[]}')
  assert.deepEqual(loaded.params, { shotName: 'from-local-profile', tenant: 'tenant-from-process' })

  // 进程环境优先于 env 文件
  const withProcessToken = loadEnvConfig({ cwd: dir, env: { TENANT: 't', SMOKE_TOKEN: 'token-from-process' } })
  assert.equal(withProcessToken.ok, true)
  assert.equal(withProcessToken.headers[0].value, 'Bearer token-from-process')

  // CLI --env-file 覆盖 profile envFiles
  write(dir, '.env.cli', 'SMOKE_TOKEN=token-from-cli-env-file\n')
  const withCliFile = loadEnvConfig({ cwd: dir, env: { TENANT: 't' }, cliEnvFiles: ['.env.test', '.env.cli'] })
  assert.equal(withCliFile.ok, true, JSON.stringify(withCliFile.errors))
  assert.equal(withCliFile.headers[0].value, 'Bearer token-from-cli-env-file')
})

test('R15 loadEnvConfig：缺失变量 / 缺失文件 / 非法 JSON / 非法 baseUrl 报明确错误', (t) => {
  const dir = tempDir(t)
  write(dir, DEFAULT_ENV_PROFILE, {
    envFiles: ['.env.missing', '.env.test'],
    baseUrl: 'env:NO_BASE',
    headers: { Authorization: 'Bearer env:NO_TOKEN' },
    storageState: 'env:NO_STATE',
    params: { shot: 'env:NO_PARAM' },
  })
  write(dir, '.env.test', 'SMOKE_OK=1\n')
  const loaded = loadEnvConfig({ cwd: dir, env: {} })
  assert.equal(loaded.ok, false)
  const messages = loaded.errors.map((e) => e.message).join('\n')
  assert.match(messages, /环境文件不存在: \.env\.missing/)
  for (const name of ['NO_BASE', 'NO_TOKEN', 'NO_STATE', 'NO_PARAM']) {
    assert.ok(messages.includes(name), '错误应点出缺失变量 ' + name + ':\n' + messages)
  }
  assert.match(messages, /环境变量 NO_TOKEN 未定义（用于 headers\.Authorization）；已加载的环境文件: \.env\.test/)
  assert.match(messages, /--env-file/)

  const badJsonDir = tempDir(t)
  write(badJsonDir, DEFAULT_ENV_PROFILE, '{ not-json')
  const badJson = loadEnvConfig({ cwd: badJsonDir, env: {} })
  assert.equal(badJson.ok, false)
  assert.match(badJson.errors[0].message, /读取环境配置失败/)
  assert.ok(badJson.errors.some((e) => /读取环境配置失败/.test(e.message)))

  const badUrlDir = tempDir(t)
  write(badUrlDir, DEFAULT_ENV_PROFILE, { baseUrl: 'not-a-url' })
  const badUrl = loadEnvConfig({ cwd: badUrlDir, env: {} })
  assert.equal(badUrl.ok, false)
  assert.ok(badUrl.errors.some((e) => e.path === 'envProfile.baseUrl' && /带协议的绝对 URL/.test(e.message)))

  const missingProfile = loadEnvConfig({ cwd: tempDir(t), env: {}, profilePath: 'nope.json' })
  assert.equal(missingProfile.ok, false)
  assert.match(missingProfile.errors[0].message, /环境配置不存在/)

  // env 文件解析错误带行号
  const badEnvDir = tempDir(t)
  write(badEnvDir, '.env.bad', 'OK=1\nbroken-line\n')
  const badEnv = loadEnvConfig({ cwd: badEnvDir, env: {}, cliEnvFiles: ['.env.bad'] })
  assert.equal(badEnv.ok, false)
  assert.ok(badEnv.errors.some((e) => e.path === '.env.bad:2' && /第 2 行/.test(e.message)))
})

test('R15 步骤库参数优先级：use 条目 > CLI --param > SMOKE_PARAM_* > profile params > 步骤库默认', (t) => {
  const dir = tempDir(t)
  write(dir, '.env.test', 'SMOKE_PARAM_OWNER=from-env-file\n')
  write(dir, DEFAULT_ENV_PROFILE, { params: { owner: 'from-profile', other: 'from-profile-other', fallback: 'from-profile-fallback' } })
  const lib = {
    kind: 'smoke-steps', version: 1,
    steps: {
      'use-node': {
        params: { owner: null, other: null, fallback: 'from-declared', onlyDefault: 'declared-only' },
        steps: [{ op: 'log', message: '${owner}|${other}|${fallback}|${onlyDefault}' }],
      },
    },
  }
  const loaded = loadEnvConfig({ cwd: dir, env: {}, cliEnvFiles: ['.env.test'] })
  assert.equal(loaded.ok, true, JSON.stringify(loaded.errors))

  // 1) env 文件里的 SMOKE_PARAM_OWNER 高于 profile params
  const fromEnv = expandFlowSteps({ kind: 'smoke-flow', version: 1, name: 'p', steps: [{ use: 'use-node' }] }, lib, {
    defaultParams: loaded.params,
    env: loaded.lookup,
  })
  assert.equal(fromEnv.ok, true, JSON.stringify(fromEnv.errors))
  assert.equal(fromEnv.flow.steps[0].message, 'from-env-file|from-profile-other|from-profile-fallback|declared-only')

  // 2) CLI --param 高于 SMOKE_PARAM_* 环境变量
  const fromCli = expandFlowSteps({ kind: 'smoke-flow', version: 1, name: 'p', steps: [{ use: 'use-node', other: 'from-use-entry' }] }, lib, {
    paramOverrides: { owner: 'from-cli' },
    defaultParams: loaded.params,
    env: loaded.lookup,
  })
  assert.equal(fromCli.ok, true, JSON.stringify(fromCli.errors))
  assert.equal(fromCli.flow.steps[0].message, 'from-cli|from-use-entry|from-profile-fallback|declared-only')

  // 3) 无 env 文件 / 无 CLI 时 profile params 高于声明默认；声明默认兜底
  const profileOnly = expandFlowSteps({ kind: 'smoke-flow', version: 1, name: 'p', steps: [{ use: 'use-node' }] }, lib, {
    defaultParams: loaded.params,
    env: {},
  })
  assert.equal(profileOnly.ok, true, JSON.stringify(profileOnly.errors))
  assert.equal(profileOnly.flow.steps[0].message, 'from-profile|from-profile-other|from-profile-fallback|declared-only')
})
