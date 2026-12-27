#!/usr/bin/env node
/**
 * 测试交接包导出 CLI（测试交接包方案 K2/K3）：
 *   npx smoke-kit [--url <url>]... [--steps <file>]... [--flow <file>]... [--env <file>]
 *                 [--out <dir>] [--name <slug>] [--skip-preflight] [--no-zip]
 * 产出：README.md 搭建手册 + NODES.md 节点速查 + 脱敏 smoke-env.example.json / .env.example +
 *       节点库 + 示例 flow + manifest.json（+ .zip，--no-zip 关）。
 * 退出码：0 成功 / 1 用法错误或安检拦截 / 2 环境问题（--url 目标不可达）。
 */

import path from 'node:path'
import { buildKit } from '../src/kit/buildKit.cjs'

const USAGE = [
  '用法: node bin/kit.cjs [--url <url>]... [--steps <file>]... [--flow <file>]... [--env <file>] [--out <目录>] [--name <slug>] [--skip-preflight] [--no-zip]',
  '  --url <url>            现场探测的页面地址（可多次；probe 物化节点库并入导出包）',
  '  --steps <file>         要导出的步骤库（*.steps.json，可多次；缺省自动收集 scripts/steps/）',
  '  --flow <file>          附带的示例 flow（可多次；缺省自动挑 1–2 条最简可用，没有则生成骨架）',
  '  --env <file>           脱敏模板来源（只取字段结构，绝不拷贝真实值；缺省 smoke-env.json）',
  '  --out <目录>           输出根目录（缺省 smoke-out/kit；包目录与 zip 都在其下）',
  '  --name <slug>          包基名（缺省 <项目名>-smoke-kit-<YYYYMMDD>）',
  '  --skip-preflight       透传给 --url 探测（页面确定在线时用）',
  '  --no-zip               只输出解压后的目录，不打 zip（AI 先补写业务说明后再压）',
  '  --help                 显示本帮助',
  '',
  '产物：测试同学解压后按 README.md 三步填好自己的测试账号即可开跑（自助填账号、零口口相传）；',
  '包内绝不携带真实凭据——打包前过黑名单安检，命中 .env / storageState / 明文 token 直接中止（exit 1）。',
].join('\n')

interface ParsedArgs {
  urls: string[]
  steps: string[]
  flows: string[]
  envProfilePath: string | null
  outDir: string | null
  name: string | null
  skipPreflight: boolean
  noZip: boolean
  help: boolean
  error?: string
}

function parseArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = { urls: [], steps: [], flows: [], envProfilePath: null, outDir: null, name: null, skipPreflight: false, noZip: false, help: false }
  const args = argv.slice()
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--help' || arg === '-h') { parsed.help = true; continue }
    if (arg === '--skip-preflight') { parsed.skipPreflight = true; continue }
    if (arg === '--no-zip') { parsed.noZip = true; continue }
    const withValue = (name: string): string | undefined => {
      if (arg === name || arg.startsWith(name + '=')) {
        return arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]
      }
      return undefined
    }
    let value = withValue('--url')
    if (value !== undefined) {
      if (!value || !/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return { ...parsed, error: '--url 必须是带协议的绝对 URL: ' + value }
      parsed.urls.push(value)
      continue
    }
    value = withValue('--steps')
    if (value !== undefined) {
      if (!value) return { ...parsed, error: '--steps 需要文件路径' }
      parsed.steps.push(value)
      continue
    }
    value = withValue('--flow')
    if (value !== undefined) {
      if (!value) return { ...parsed, error: '--flow 需要文件路径' }
      parsed.flows.push(value)
      continue
    }
    value = withValue('--env')
    if (value !== undefined) {
      if (!value) return { ...parsed, error: '--env 需要文件路径' }
      parsed.envProfilePath = value
      continue
    }
    value = withValue('--out')
    if (value !== undefined) {
      if (!value) return { ...parsed, error: '--out 需要目录路径' }
      parsed.outDir = value
      continue
    }
    value = withValue('--name')
    if (value !== undefined) {
      if (!value) return { ...parsed, error: '--name 需要包基名' }
      parsed.name = value
      continue
    }
    if (arg.startsWith('-')) return { ...parsed, error: '未知参数: ' + arg }
    return { ...parsed, error: '多余的位置参数: ' + arg }
  }
  return parsed
}

async function main(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv)
  if (parsed.error) {
    process.stderr.write('[smoke-kit] ' + parsed.error + '\n')
    return 1
  }
  if (parsed.help) {
    process.stdout.write(USAGE + '\n')
    return 0
  }
  const result = await buildKit({
    cwd: process.cwd(),
    ...(parsed.outDir ? { outDir: parsed.outDir } : {}),
    ...(parsed.name ? { name: parsed.name } : {}),
    ...(parsed.steps.length ? { steps: parsed.steps } : {}),
    ...(parsed.flows.length ? { flows: parsed.flows } : {}),
    ...(parsed.envProfilePath ? { envProfilePath: parsed.envProfilePath } : {}),
    ...(parsed.urls.length ? { urls: parsed.urls } : {}),
    skipPreflight: parsed.skipPreflight,
    noZip: parsed.noZip,
  })
  if (!result.ok) {
    process.stderr.write('[smoke-kit] ' + result.message + '\n')
    if (Array.isArray((result as any).blocked) && (result as any).blocked.length) {
      process.stderr.write('[smoke-kit] 安检拦截不是误报排查入口：先确认这些文件确实不该进包（真实凭据绝不入包）。\n')
    }
    return result.errorKind === 'env' ? 2 : 1
  }
  const manifest = result.manifest || {}
  const lines: string[] = []
  lines.push('[smoke-kit] 导出完成：' + (result.zipPath ? result.zipPath : result.dir))
  lines.push('  包目录       ' + result.dir)
  lines.push('  节点库       ' + (manifest.stepLibraries || []).length + ' 个 / ' + result.nodeCount + ' 个节点' + (manifest.hasProbeNodes ? '（含 probe 物化）' : ''))
  lines.push('  示例 flow    ' + (manifest.flows || []).join('、'))
  lines.push('  待填变量     ' + (result.pendingVars && result.pendingVars.length ? result.pendingVars.join(', ') : '（无）'))
  lines.push('  交付口径     测试解压后按 README.md 三步填写自己的测试账号即可开跑')
  process.stdout.write(lines.join('\n') + '\n')
  return 0
}

export { parseArgs, main }

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code
  }).catch((err: any) => {
    process.stderr.write('[smoke-kit] 未捕获异常: ' + (err && err.stack ? err.stack : String(err)) + '\n')
    process.exitCode = 1
  })
}
