#!/usr/bin/env node
'use strict'
/**
 * Optional real hand-off acceptance, not part of fast unit tests.
 * Usage: node scripts/verify-kit-handoff.cjs <local fast-smoke-0.12.0.tgz>
 * Requires an installed npm beside node, offline npm cache and Edge; tar CLI for ZIP extraction.
 * All credentials, documents and remote origin are synthetic. Only a temporary loopback server is used.
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')

const packageRoot = path.resolve(__dirname, '..')
const npmCli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
const tokens = ['FIXTURE_SOURCE_USER_42', 'FIXTURE_SOURCE_PASSWORD_42', 'FIXTURE_SOURCE_TOKEN_01234567890', 'FIXTURE_LOCAL_ENV_42', 'FIXTURE_LOCAL_STATE_42']
function write(root, rel, content) {
  const target = path.join(root, rel)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, typeof content === 'string' ? content : JSON.stringify(content, null, 2))
}
function files(root, prefix = '') {
  return fs.readdirSync(path.join(root, prefix), {withFileTypes:true}).flatMap(e => {
    const rel = path.join(prefix,e.name)
    return e.isDirectory() ? files(root,rel) : [rel]
  })
}
function run(exe, args, cwd, label, expected = 0) {
  return new Promise((resolve,reject) => {
    const child = spawn(exe,args,{cwd,windowsHide:true,env:{...process.env,PATH:path.dirname(process.execPath)+path.delimiter+process.env.PATH,SMOKE_RUNNER_CHANNEL:'msedge',npm_config_offline:'true',npm_config_audit:'false',npm_config_fund:'false'}})
    let output = ''
    child.stdout.on('data', b=>{output+=b})
    child.stderr.on('data', b=>{output+=b})
    const timer = setTimeout(()=>child.kill(),120000)
    child.on('error',err=>{clearTimeout(timer);reject(err)})
    child.on('close', code=>{
      clearTimeout(timer)
      if (code !== expected) reject(new Error(label+' exit '+code+'\n'+output.slice(-5000)))
      else { console.log(label+' exit '+code+'\n'+output.slice(-1600)); resolve(output) }
    })
  })
}
async function main() {
  const tgz = path.resolve(process.argv[2] || '')
  assert.ok(fs.statSync(tgz).isFile(),'local tgz required')
  assert.ok(fs.existsSync(npmCli),'use Node installation with npm')
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'smoke-kit-acceptance-'))
  const source = path.join(root,'sender')
  const recipient = path.join(root,'recipient')
  const server = http.createServer((_req,res)=>{
    res.setHeader('Content-Type','text/html; charset=utf-8')
    res.end('<!doctype html><html><title>Smoke kit test login</title><body><form id="login"><label for="user">Account</label><input id="user" name="username" required><label for="pass">Password</label><input id="pass" name="password" type="password" required><button type="submit">Login</button></form></body></html>')
  })
  try {
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
    const base = 'http://127.0.0.1:' + server.address().port
    fs.mkdirSync(recipient)
    write(source,'package.json',{name:'synthetic-handoff',version:'1.0.0'})
    write(source,'smoke-env.json',{baseUrl:base+'/login?token='+tokens[2],headers:{Authorization:'Bearer '+tokens[2]},params:{username:tokens[0],password:tokens[1]},envFiles:['.env'],storageState:'fixture-storageState.json'})
    write(source,'smoke-env.local.json',{params:{username:tokens[3]}})
    write(source,'.env','LOCAL_ONLY='+tokens[3])
    write(source,'fixture-storageState.json',{cookies:[{name:'test',value:tokens[4]}],origins:[]})
    write(source,'scripts/steps/login.steps.json',{kind:'smoke-steps',version:1,steps:{'fixture-login':{params:{username:tokens[0],password:tokens[1]},steps:[{op:'goto',path:'/login'},{op:'input',target:'#user',value:'${username}'},{op:'input',target:'#pass',value:'${password}'}]}}})
    write(source,'scripts/flows/login.json',{kind:'smoke-flow',version:1,name:'login',baseUrl:base+'/login?token='+tokens[2],expected:'login form reachable',expectedChecks:[{op:'assert',target:'#user',exists:true}],steps:[{use:'fixture-login',username:tokens[0],password:tokens[1]}]})
    const cli = path.join(packageRoot,'dist','bin','kit.cjs')
    await run(process.execPath,[cli,'--name','handoff','--url',base+'/login'],source,'sender smoke-kit (real local Edge probe)')
    const zip = path.join(source,'smoke-out','kit','handoff.zip')
    assert.equal(fs.readFileSync(zip).subarray(0,2).toString(),'PK')
    await run('tar',['-xf',zip,'-C',recipient],root,'extract ZIP')
    const exported = files(recipient)
    for (const file of exported) {
      const text=fs.readFileSync(path.join(recipient,file),'utf8')
      assert.ok(!tokens.some(token=>text.includes(token)),'synthetic credential canary leaked: '+file)
      assert.ok(!/^(?:\.env|smoke-env\.local\.json)$/i.test(path.basename(file)),'local credential file exported')
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(recipient,'manifest.json'),'utf8'))
    assert.equal(manifest.hasProbeNodes,true)
    assert.ok(manifest.stepLibraries.some(l=>l.source==='probe'&&l.nodes>0))
    assert.ok(manifest.nodeCount>1)
    assert.ok(manifest.pendingVars.includes('SMOKE_PARAM_USERNAME'))
    assert.ok(manifest.pendingVars.includes('SMOKE_PARAM_PASSWORD'))
    const nodes = fs.readFileSync(path.join(recipient,'NODES.md'),'utf8')
    assert.ok(nodes.includes('fixture-login') && nodes.includes('probe 配方'))
    const dependency = JSON.parse(fs.readFileSync(path.join(recipient,'package.json'),'utf8')).dependencies['fast-smoke']
    assert.equal(dependency,require('../package.json').version)
    console.log('ZIP inventory + synthetic credential canaries + manifest + NODES verified; files='+exported.length+' nodes='+manifest.nodeCount)
    await run(process.execPath,[npmCli,'install','--offline','--no-audit','--no-fund','--save-exact',tgz],recipient,'receiver npm install local tgz (offline)')
    // Fill only the documented variables; the original .env/local profile are never reused.
    fs.copyFileSync(path.join(recipient,'smoke-env.example.json'),path.join(recipient,'smoke-env.local.json'))
    const dotenv = manifest.pendingVars.map(name=>name+'='+(name==='SMOKE_BASE_URL'?base:name.includes('AUTHORIZATION')?'Bearer synthetic-receiver':name.includes('PASSWORD')?'synthetic-receiver-pass':'synthetic-receiver-user')).join('\n')
    write(recipient,'.env',dotenv+'\n')
    const listed=await run(process.execPath,[npmCli,'run','list-steps'],recipient,'receiver npm run list-steps')
    assert.ok(listed.includes('fixture-login'))
    await run(process.execPath,[npmCli,'run','dry-run','--','scripts/flows/login.json'],recipient,'receiver npm run dry-run')
    const installedKit=path.join(recipient,'node_modules','fast-smoke','dist','bin','kit.cjs')
    // The local port closes when server closes; use a formerly listening port to verify real env exit.
    const down = http.createServer()
    await new Promise(resolve=>down.listen(0,'127.0.0.1',resolve))
    const downBase='http://127.0.0.1:'+down.address().port
    await new Promise(resolve=>down.close(resolve))
    await run(process.execPath,[installedKit,'--name','unreachable','--url',downBase],recipient,'receiver smoke-kit unreachable probe',2)
    assert.equal(fs.existsSync(path.join(recipient,'smoke-out','kit','unreachable.zip')),false)
    console.log('HANDOFF_ACCEPTANCE_PASS '+JSON.stringify({probeLibraries:manifest.stepLibraries.filter(l=>l.source==='probe').length,nodes:manifest.nodeCount,files:exported.length,offlineInstall:true,listSteps:true,dryRun:true,unreachableExit:2}))
  } finally {
    await new Promise(resolve=>server.close(resolve))
    fs.rmSync(root,{recursive:true,force:true})
  }
}
main().catch(err=>{console.error(err.stack||String(err));process.exitCode=1})
