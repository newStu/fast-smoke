'use strict'
/**
 * 进程内 CLI harness（冒烟Runner测试提速方案 V2 A）。
 * 同进程直调 `<bin>.cjs` 的 `main(argv)`，捕获 stdout/stderr、隔离 cwd / env，返回与 spawnSync 对齐的
 * `{ status, stdout, stderr }`（status = main 返回的退出码）——省掉每条用例的 Node 子进程冷启动。
 *
 * 浏览器池：在 require testbed adapter 之前设 `SMOKE_RUNNER_TESTBED_POOL=1`，随后立刻恢复 env——
 * 这样同 worker 里保留的真 spawn（exit code 全链路 / 看门狗强退等）子进程仍走旧语义，
 * 不会继承池化（子进程没注册 dispose，池化管道会吊住事件循环靠 2s 看门狗强退）。
 * 本 worker 的池化浏览器由顶层 after() 统一回收（V1 P2：不显式 dispose，worker 退不出）。
 *
 * 捕获方式：临时用 defineProperty 把 `process.stdout` / `process.stderr` 换成收集流，并把
 * globalThis.console 换成绑定收集流的 Console（不清空真实流，避免误伤 node --test worker 的
 * 上报通道；不能直接改 process.stdout.write——那是测试 runner 也在用的同一个流对象）。
 *
 * 约定：
 * - node --test 同文件内顶层用例默认串行；run() 通过 process.chdir + 换流 / env 做捕获，
 *   同一 worker 不能并发调用（不要用 Promise.all 包 run）。
 * - 调用方必须先 require 本模块，再 require testbed adapter（或经 CLI 动态加载），确保池化生效。
 * - 真进程语义用例（看门狗 / stdio 协议 / 子进程 spawn）保留 spawnSync，不在此列。
 */
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { Console } = require('node:console')
const { after } = require('node:test')

const POOL_ENV = 'SMOKE_RUNNER_TESTBED_POOL'
const originalPoolEnv = process.env[POOL_ENV]
process.env[POOL_ENV] = '1'
const testbedAdapter = require(path.join(__dirname, '..', 'dist', 'src', 'testbed', 'adapter.cjs'))
if (originalPoolEnv === undefined) delete process.env[POOL_ENV]
else process.env[POOL_ENV] = originalPoolEnv

// 顶层取一次 console：强制默认 Console 绑定到原始 stdout/stderr 流对象，后续临时换流 / 换 console 不影响它
const originalConsole = globalThis.console

after(() => {
  if (typeof testbedAdapter.disposeTestbedBrowserPool === 'function') testbedAdapter.disposeTestbedBrowserPool()
})

/** 收集流：只需让 bin / console 的 write 落进 sink（EventEmitter 供 Console 挂 error 监听）。 */
function createCaptureStream(sink) {
  const stream = new EventEmitter()
  stream.isTTY = false
  stream.write = function write(chunk, encoding, callback) {
    if (typeof chunk === 'string') {
      sink.text += chunk
    } else if (chunk && typeof chunk.toString === 'function') {
      const enc = typeof encoding === 'string' ? encoding : 'utf8'
      sink.text += chunk.toString(enc)
    } else {
      sink.text += String(chunk)
    }
    const done = typeof encoding === 'function' ? encoding : callback
    if (typeof done === 'function') done()
    return true
  }
  return stream
}

/** 为某个 bin 模块（导出 main）创建进程内 runner：run(args, cwd, options?) -> Promise<{status,stdout,stderr}>。 */
function createCliHarness(binPath) {
  const bin = require(binPath)
  if (!bin || typeof bin.main !== 'function') {
    throw new Error('CLI 模块未导出 main: ' + binPath)
  }
  return async function run(args, cwd, options = {}) {
    const argv = Array.isArray(args) ? args.slice() : []
    const savedCwd = process.cwd()
    const savedExitCode = process.exitCode
    const envOverrides = options.env || {}
    const savedEnv = new Map()
    for (const key of Object.keys(envOverrides)) {
      savedEnv.set(key, Object.prototype.hasOwnProperty.call(process.env, key) ? process.env[key] : undefined)
      const value = envOverrides[key]
      if (value === undefined || value === null) delete process.env[key]
      else process.env[key] = String(value)
    }
    const stdoutSink = { text: '' }
    const stderrSink = { text: '' }
    const captureOut = createCaptureStream(stdoutSink)
    const captureErr = createCaptureStream(stderrSink)
    const stdoutDescriptor = Object.getOwnPropertyDescriptor(process, 'stdout')
    const stderrDescriptor = Object.getOwnPropertyDescriptor(process, 'stderr')
    Object.defineProperty(process, 'stdout', { configurable: true, enumerable: true, value: captureOut })
    Object.defineProperty(process, 'stderr', { configurable: true, enumerable: true, value: captureErr })
    globalThis.console = new Console({ stdout: captureOut, stderr: captureErr })
    let switched = false
    try {
      if (cwd) {
        process.chdir(cwd)
        switched = true
      }
      process.exitCode = undefined
      const code = await bin.main(argv)
      return {
        status: typeof code === 'number' ? code : 0,
        stdout: stdoutSink.text,
        stderr: stderrSink.text,
      }
    } finally {
      globalThis.console = originalConsole
      Object.defineProperty(process, 'stdout', stdoutDescriptor)
      Object.defineProperty(process, 'stderr', stderrDescriptor)
      process.exitCode = savedExitCode
      if (switched) process.chdir(savedCwd)
      for (const [key, previous] of savedEnv) {
        if (previous === undefined) delete process.env[key]
        else process.env[key] = previous
      }
    }
  }
}

const runCliInProcess = createCliHarness(path.join(__dirname, '..', 'dist', 'bin', 'run.cjs'))

module.exports = { createCliHarness, runCliInProcess }
