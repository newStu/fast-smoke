'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { buildKit, securityScan } = require('../dist/src/kit/buildKit.cjs')

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-kit-safety-'))
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  function write(rel, content) {
    const file = path.join(cwd, rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(content))
    return file
  }
  const lib = (name = 'login') => ({
    kind: 'smoke-steps', version: 1, steps: {
      [name]: { params: {username: 'SYNTH_USER_001', password: 'SYNTH_PASS_002'}, steps: [
        {op:'goto', path:'/login'}, {op:'input', target:'#username', value:'${username}'},
        {op:'input', target:'#password', value:'${password}'}
      ] }
    }
  })
  const flow = {kind:'smoke-flow',version:1,name:'login',baseUrl:'https://fixture.invalid/?token=SYNTH_QUERY_003',
    steps:[{use:'login',username:'SYNTH_USER_004',password:'SYNTH_PASS_005'}]}
  write('scripts/steps/login.steps.json', lib())
  write('scripts/flows/login.json', flow)
  return {cwd, write, lib, flow}
}

test('kit safety: sensitive defaults/use overrides/baseUrl are absent from output and NODES', async t => {
  const {cwd} = fixture(t)
  const result = await buildKit({cwd,name:'safe-kit'})
  assert.equal(result.ok,true,result.message)
  const library = JSON.parse(fs.readFileSync(path.join(result.dir,'scripts/steps/login.steps.json'),'utf8'))
  assert.deepEqual(library.steps.login.params,{username:null,password:null})
  const text = fs.readFileSync(path.join(result.dir,'NODES.md'),'utf8')
  assert.ok(text.includes('SMOKE_PARAM_PASSWORD') && !text.includes('SYNTH_'))
  assert.ok(!fs.readFileSync(path.join(result.dir,'scripts/flows/login.json'),'utf8').includes('SYNTH_'))
  const template = JSON.parse(fs.readFileSync(path.join(result.dir,'smoke-env.example.json'),'utf8'))
  assert.equal(template.params.username,'env:SMOKE_PARAM_USERNAME')
  assert.equal(template.params.password,'env:SMOKE_PARAM_PASSWORD')
  assert.ok(result.pendingVars.includes('SMOKE_PARAM_PASSWORD'))
  assert.equal(securityScan(result.dir).length,0)
})

test('kit safety: failed re-export preserves prior directory and ZIP, good re-export replaces pair', async t => {
  const {cwd,write,lib} = fixture(t)
  const first = await buildKit({cwd,name:'same'})
  assert.equal(first.ok,true,first.message)
  const prior = fs.readFileSync(first.zipPath)
  const priorManifest = fs.readFileSync(path.join(first.dir,'manifest.json'))
  const leaked = lib()
  leaked.steps.login.description = 'Bearer ABCDEF0123456789012345'
  write('scripts/steps/login.steps.json',leaked)
  const failed = await buildKit({cwd,name:'same'})
  assert.equal(failed.ok,false)
  assert.match(failed.message,/安检拦截/)
  assert.deepEqual(fs.readFileSync(first.zipPath),prior)
  assert.deepEqual(fs.readFileSync(path.join(first.dir,'manifest.json')),priorManifest)
  write('scripts/steps/login.steps.json',lib())
  const revised = await buildKit({cwd,name:'same',noZip:true})
  assert.equal(revised.ok,true,revised.message)
  assert.equal(fs.existsSync(first.zipPath),false,'no stale ZIP after successful directory-only replacement')
  assert.equal(fs.readdirSync(path.dirname(first.dir)).some(n=>n.startsWith('.same')),false,'no staging/lock leftovers')
})

test('kit safety: never replace unknown or user-edited output directories', async t => {
  const {cwd} = fixture(t)
  const out = path.join(cwd,'smoke-out','kit')
  fs.mkdirSync(path.join(out,'unknown'),{recursive:true})
  const marker = path.join(out,'unknown','keep.txt')
  fs.writeFileSync(marker,'not a generated handoff')
  const bad = await buildKit({cwd,name:'unknown'})
  assert.equal(bad.ok,false)
  assert.equal(fs.readFileSync(marker,'utf8'),'not a generated handoff')
  const first = await buildKit({cwd,name:'edited'})
  assert.equal(first.ok,true,first.message)
  fs.writeFileSync(path.join(first.dir,'.env'),'SYNTH_ONLY=local')
  const zip = fs.readFileSync(first.zipPath)
  const reject = await buildKit({cwd,name:'edited'})
  assert.equal(reject.ok,false)
  assert.equal(fs.readFileSync(path.join(first.dir,'.env'),'utf8'),'SYNTH_ONLY=local')
  assert.deepEqual(fs.readFileSync(first.zipPath),zip)
})

test('kit safety: reject basename and node collisions and unsupported use dependency', async t => {
  const {cwd,write,lib,flow} = fixture(t)
  const first = path.join(cwd,'scripts','steps','login.steps.json')
  const sameBase = write('other/login.steps.json',lib('different'))
  const collision = await buildKit({cwd,steps:[first,sameBase]})
  assert.equal(collision.ok,false)
  assert.match(collision.message,/文件名冲突/)
  const duplicatedNode = write('other/other.steps.json',lib())
  const repeated = await buildKit({cwd,steps:[first,duplicatedNode]})
  assert.equal(repeated.ok,false)
  assert.match(repeated.message,/重复定义/)
  const otherFlow = write('other/login.json',flow)
  const flowCollision = await buildKit({cwd,flows:['scripts/flows/login.json',otherFlow]})
  assert.equal(flowCollision.ok,false)
  assert.match(flowCollision.message,/文件名冲突/)
  const missing = await buildKit({cwd,steps:[sameBase],flows:['scripts/flows/login.json']})
  assert.equal(missing.ok,false)
  assert.match(missing.message,/缺失步骤库节点/)
  assert.equal(fs.existsSync(path.join(cwd,'smoke-out','kit')),false,'no final output')
})

test('kit safety: scanner fails closed on oversize and structured literal credentials', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(),'smoke-kit-scan-'))
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}))
  fs.writeFileSync(path.join(cwd,'over.md'),Buffer.alloc(2*1024*1024+1,65))
  assert.ok(securityScan(cwd).length)
  fs.unlinkSync(path.join(cwd,'over.md'))
  fs.writeFileSync(path.join(cwd,'flow.json'),JSON.stringify({steps:[{op:'input',target:'#password',value:'SYNTH_LITERAL'}]}))
  assert.ok(securityScan(cwd).some(s=>s.includes('敏感输入')))
  fs.writeFileSync(path.join(cwd,'flow.json'),JSON.stringify({steps:[{op:'input',target:'#password',value:'${password}'}]}))
  assert.deepEqual(securityScan(cwd),[])
})
