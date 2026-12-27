/**
 * MCP 工具层入口（按功能分块后的工具目录 + barrel）。
 * - shared.cts   共用小件与常量（产物地址 / 路径校验 / 报告事件小工具 / run 注册表）
 * - args.cts     公共入参校验与 CLI 参数组装（params / headers / url / envLabel / reportName / envProfile / envFiles / skipPreflight / storageState）
 * - readTools.cts 只读面：smoke_list_flows / smoke_dry_run / smoke_read_report / smoke_read_events
 * - execTools.cts 执行面：smoke_run_flow / smoke_wait_flow / smoke_feature_report
 * - probeTools.cts 探针面：smoke_probe（场景探测，AI 冷启动闭环入口）
 * 本文件只保留工具目录（name / description / inputSchema / handler 绑定）并 barrel 导出全部实现（对外导出形状不变）。
 * 安全面：路径参数全部经 paths.cjs 白名单校验；flow 只认 scripts/flows/ 清单。
 */

import { createReportState } from './reportServer.cjs'
import type { McpRunState, McpToolArgs, McpToolDef, McpReportState as ReportStateLike } from '../types/internal.cjs'
import {
  RUN_BIN,
  FEATURE_BIN,
  DEFAULT_ADAPTER_REL,
  EVENTS_READ_MAX_BYTES,
  REPORT_MAX_BYTES,
  DRY_RUN_DEFAULT_TIMEOUT_MS,
  FEATURE_DEFAULT_TIMEOUT_MS,
  RUN_EXIT_WAIT_MS,
  makeRunState,
  eventsFileHasDone,
} from './shared.cjs'
import { listFlows, dryRunFlow, describeDryRunSpawnFailure, readReport, readEvents } from './readTools.cjs'
import { startRun, waitFlow, aggregateFeature } from './execTools.cjs'
import { probeNow } from './probeTools.cjs'

// ---------- 工具目录 ----------

function defineMcpTools(ctx: { cwd: string }): McpToolDef[] {
  const runState: McpRunState = makeRunState()
  // 本机报告页服务：首次用到地址时懒启动（只绑 127.0.0.1，挂载 <cwd>/smoke-out/）
  const reportState = createReportState({ cwd: ctx.cwd }) as unknown as ReportStateLike
  // V3 补齐：run_flow / dry_run 共用的 CLI 新能力入参（params / headers / url / envLabel / envProfile / envFiles / skipPreflight / storageState）
  const commonProps: Record<string, unknown> = {
    params: { type: 'object', additionalProperties: { type: ['string', 'number', 'boolean'] }, description: '可选：运行时参数 k=v（映射 --param 多次；inline flow 的 ${var} 与步骤库参数都生效；值里的 env:<名> 由 CLI 按环境配置解析）' },
    headers: { type: 'object', additionalProperties: { type: 'string' }, description: '可选：注入 context 级请求头 { 头名: 值 }（映射 --header；报告只记头名、值打码 ***；值可写 env:<名>）' },
    url: { type: 'string', description: '可选：远程线目标 URL（映射 --url；http(s) 绝对 URL 或 env:<名>）；给 url 时不传 --adapter（与 adapter 互斥）' },
    envLabel: { type: 'string', description: '可选：环境标签（--env-label，如 test / pre；进报告 envLabel 与 HTML 顶部）' },
    envProfile: { type: 'string', description: '可选：JSON 环境配置 profile（cwd 内相对路径，映射 --env；缺省自动发现 smoke-env.json / smoke-env.local.json）' },
    envFiles: { type: 'array', items: { type: 'string' }, description: '可选：复用原项目 dotenv 环境文件（cwd 内相对路径数组，映射 --env-file 多次，后者优先）' },
    skipPreflight: { type: 'boolean', description: '可选：--skip-preflight 跳过启动前预检（报告 envChecks 带跳过标注）' },
    storageState: { type: 'string', description: '可选：登录态（cwd 内相对路径或 env:<变量名>；映射 --storage-state）' },
  }
  const tools: McpToolDef[] = [
    {
      name: 'smoke_list_flows',
      description: '列出当前项目 scripts/flows/ 下的冒烟 flow 与功能级清单（kind: smoke-feature；V2 需求子目录 <组名>/ 里的条目 file 名带 <组名>/ 前缀），每条 flow 附最近一次报告摘要（pass / mode / failedStep / 耗时 / 场景类型）；同时返回 stepLibraries（scripts/steps/*.steps.json 的步骤库与可用步骤名/参数/requires，写 flow 前先看有哪些可复用节点）。写 flow 前先定场景类型（flow 顶层 scenarioType，如 request-order / api-assert / content / interaction / navigation / error-empty / condition / visual / parameterized），报告按类型渲染对应字段。返回 pageBaseUrl 为报告页服务首页（只读挂载 smoke-out/，浏览器可直接打开）。无参数。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      handler: (args: McpToolArgs, c) => listFlows(args, c, reportState),
    },
    {
      name: 'smoke_dry_run',
      description: '对一条 flow 跑 dry-run（只找不点的选择器分诊，秒级）：起环境但不派发事件，返回带 pending 清单的完整报告 JSON 与报告地址（address: path/absPath/fileUrl/url）。flow 名只认 scripts/flows/ 白名单（需求子目录 flow 用 <组名>/<名> 两段式）；秒级同步返回，不产生浏览器之外的长任务。步骤库缺省自动发现 scripts/steps/*.steps.json，可用 steps 显式指定。支持与 smoke_run_flow 相同的 params / headers / url（远程线）/ envLabel / envProfile / envFiles / skipPreflight / storageState；dry-run 报告固定落 <outDir>/<组名|tmp>/<flow>/<flow>.json（不支持 reportName）。',
      inputSchema: {
        type: 'object',
        properties: {
          flow: { type: 'string', description: 'flow 名（<名> = flows 根目录临时 flow；<组名>/<名> = 需求子目录 flow）' },
          adapter: { type: 'string', description: '可选：适配器相对路径，缺省 scripts/smoke-adapter.cjs（给 url 时不要传）' },
          timeoutMs: { type: 'integer', description: '可选：子进程超时毫秒，缺省 120000' },
          steps: { type: 'array', items: { type: 'string' }, description: '可选：显式指定步骤库文件（cwd 内相对路径，*.steps.json，可多个；只加载这些库，避免加载无关库 / 解决重名隔离）' },
          requireSteps: { type: 'boolean', description: '可选：--require-steps 测试场景护栏（必须有步骤库，flow 只允许步骤库节点 use + screenshot/log，不允许裸 op）' },
          ...commonProps,
        },
        required: ['flow'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      handler: (args: McpToolArgs, c) => dryRunFlow(args, c, reportState),
    },
    {
      name: 'smoke_read_report',
      description: '读一条 flow 的冒烟报告 JSON（<outDir>/<组名|tmp>/<flow>/<flow>.json；V1 一页一夹 / V0 平铺旧产物自动兼容回查），或按 cwd 内相对 path 读其他报告文件。smoke_run_flow 跑完（事件流出现 done）后用它取最终报告；若该 flow 是本 server 起的后台 run 且已有 done，会等子进程落完报告再读。返回 address（path/absPath/fileUrl/url）、reportHtml（同名 .report.html 存在时给可打开地址；仅当以 report:true / --report 跑过才有）、reportHtmlHint（reportHtml 为 null 时给补产方式）、pageBaseUrl。',
      inputSchema: {
        type: 'object',
        properties: {
          flow: { type: 'string', description: 'flow 名（<名> 或 <组名>/<名>）→ 对应产物文件夹内的 <名>.json' },
          path: { type: 'string', description: '或：cwd 内相对路径（拒绝 .. 与绝对路径）' },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      handler: (args: McpToolArgs, c) => readReport(args, c, runState, reportState),
    },
    {
      name: 'smoke_read_events',
      description: '增量读一条 flow 的事件流 JSONL（<outDir>/<组名|tmp>/<flow>/<flow>.live.jsonl）：传上次返回的 nextOffset 作 offset 轮询进度；返回事件数组 + nextOffset + hasDone（见到 done 即终态，随后用 smoke_read_report 取报告）。batch 与 smoke_run_flow 后台跑都写这个文件；smoke_run_flow 起的 run 会附 run 状态（pid / alive / exitCode）。',
      inputSchema: {
        type: 'object',
        properties: {
          flow: { type: 'string', description: 'flow 名（<名> 或 <组名>/<名>）→ 对应产物文件夹内的 <名>.live.jsonl' },
          path: { type: 'string', description: '或：cwd 内相对路径（拒绝 .. 与绝对路径）' },
          offset: { type: 'integer', description: '字节游标（上次返回的 nextOffset），缺省 0' },
          limit: { type: 'integer', description: '回传事件条数上限，缺省 200' },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      handler: (args: McpToolArgs, c) => readEvents(args, c, runState),
    },
    {
      name: 'smoke_run_flow',
      description: '后台跑一条 flow（batch 模式，复刻 bin/run.cjs）：立即返回 run 句柄（runId / pid / 报告与事件流路径 + addresses 可打开地址），不阻塞等待。之后用 smoke_wait_flow({ flow }) 一次等到 done 并取报告摘要（推荐），或 smoke_read_events({ flow, offset }) 轮询到 hasDone 再用 smoke_read_report({ flow }) 取最终报告；产物（截图/视频/HTML 报告）路径在报告里。flow 用到 {"use":"步骤名"} 时自动加载项目 scripts/steps/*.steps.json（无需传参数；可用 steps 显式指定库避免混用）；测试场景传 requireSteps:true 强制必须有步骤库且只允许步骤库节点（use）+ screenshot/log。**交付 / 验收需要 HTML 报告时必须传 report:true**（漏传不产 .report.html，句柄 hint 会提醒）；带 report:true 时句柄的 reportHtmlUrl 即跑完可打开的 HTML 报告地址。支持 params（--param）/ headers（--header）/ url（--url 远程线，与 adapter 互斥）/ envLabel / reportName（--report-name，改报告与事件流基名）/ envProfile（--env）/ envFiles（--env-file）/ skipPreflight / storageState。同一 flow 已有存活 run 时拒绝并发。',
      inputSchema: {
        type: 'object',
        properties: {
          flow: { type: 'string', description: 'flow 名（<名> = flows 根目录临时 flow，产物落 smoke-out/tmp/；<组名>/<名> = 需求子目录 flow，产物落 smoke-out/<组名>/）' },
          adapter: { type: 'string', description: '可选：适配器相对路径，缺省 scripts/smoke-adapter.cjs（给 url 时不要传）' },
          steps: { type: 'array', items: { type: 'string' }, description: '可选：显式指定步骤库文件（cwd 内相对路径，*.steps.json，可多个；只加载这些库，避免加载无关库 / 解决重名隔离）' },
          report: { type: 'boolean', description: '交付 / 验收需要 HTML 报告时必须传 true（--report）：跑完产 <outDir>/<组名|tmp>/<flow>/<reportName或flow>.report.html（截图内嵌、点图放大）+ 姊妹数据表 .report.table.html（两页互链跳转）；漏传不产 HTML，句柄 hint 会提醒' },
          reportStyle: { type: 'string', description: '可选：报告版式（--report-style）。full = 完整报告（默认）；data-table = 冒烟结果数据表（单张干净表格 + 列管理器 + 复制弹窗：页面里显隐 / 调序 / 改名列，或「复制」按钮勾列拖序后直接进剪贴板，粘贴进在线文档）' },
          reportColumns: { type: 'array', items: { type: 'string' }, description: '可选：data-table 默认列键数组（--report-columns；覆盖项目 scripts/report-export.json；缺省全部列）。可用列键见 contracts「可用列说明」' },
          reportRows: { type: 'string', description: '可选：data-table 行粒度（--report-rows）。detail = 检查项 + 失败步（默认）；summary = flow 汇总单行' },
          reportName: { type: 'string', description: '可选：报告 / 事件流基名与报告标题（--report-name；落在该 flow 的产物文件夹内；安全文件名 [A-Za-z0-9][A-Za-z0-9._-]*；缺省 flow 名）' },
          video: { type: 'boolean', description: '可选：--video，录该 flow 产物文件夹内的 video.webm（浏览器线 + Electron 线适配器都支持；失败自动降级 video:null）' },
          stepInterval: { type: 'integer', description: '可选：--step-interval <ms>，每步执行结束后停留 N 毫秒再进入下一步（默认 0；配合 video 让过程画面看得清）' },
          requireSteps: { type: 'boolean', description: '可选：--require-steps 测试场景护栏：必须有步骤库（scripts/steps/*.steps.json 或 --steps）且 flow 只允许步骤库节点 use + screenshot/log，不允许裸 op' },
          trace: { type: 'boolean', description: '可选：--trace，产 trace.zip' },
          repeat: { type: 'integer', description: '可选：--repeat N（验收连跑，≥1）' },
          ...commonProps,
        },
        required: ['flow'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      handler: (args: McpToolArgs, c) => startRun(args, c, runState, reportState),
    },
    {
      name: 'smoke_wait_flow',
      description: '等待一条 flow 跑完并返回汇报（拉模式下的「准推送」）：轮询事件流直到出现 done、或本 server 起的后台 run 未落 done 即退出（异常退出带 run.logTail）、或超时（缺省 60000ms，范围 1000–300000）。返回从 offset 起的增量事件 events + nextOffset + hasDone + timedOut + waitedMs + run 状态；hasDone 时附 done 事件摘要与 report 摘要（pass / env / failedStep / durationMs / reportPath / address / reportHtml 可打开地址 / pageBaseUrl），完整报告仍用 smoke_read_report。超时返回 timedOut:true 与 nextOffset，可带 offset 再调本工具续等。支持 flow 名（含 reportName 改基名的 tracked run）或 cwd 内相对 path；也适用于外部 CLI 正在写的同名事件流。',
      inputSchema: {
        type: 'object',
        properties: {
          flow: { type: 'string', description: 'flow 名 → 事件流（tracked run 按其实际 reportName 基名回查）' },
          path: { type: 'string', description: '或：cwd 内相对路径（事件流 *.live.jsonl，拒绝 .. 与绝对路径）' },
          offset: { type: 'integer', description: '可选：起始字节游标（上次返回的 nextOffset），缺省 0' },
          timeoutMs: { type: 'integer', description: '可选：等待上限毫秒，缺省 60000（1000–300000）' },
          pollIntervalMs: { type: 'integer', description: '可选：轮询间隔毫秒，缺省 150（50–5000）' },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      handler: (args: McpToolArgs, c) => waitFlow(args, c, runState, reportState),
    },
    {
      name: 'smoke_feature_report',
      description: '聚合功能级冒烟报告（bin/feature.cjs）：读 scripts/flows/<slug>/<slug>.feature.json 需求清单（或 flows 根目录旧布局清单）与各功能点报告，产五板块 <outDir>/<slug>/<slug>.feature.html（旧布局 <outDir>/<功能名>/）并为每个功能点补产单场景 .report.html（查看详情同层相对链接）。返回 htmlAddress（htmlPath/absPath/fileUrl/url）。功能点缺报告时 exitCode=1 且 stderr 列出缺失 flow。',
      inputSchema: {
        type: 'object',
        properties: {
          feature: { type: 'string', description: '功能清单 slug（scripts/flows/<slug>/<slug>.feature.json 或 flows 根目录 <slug>.feature.json）' },
          out: { type: 'string', description: '可选：输出目录（cwd 内相对路径，缺省 smoke-out）' },
        },
        required: ['feature'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      handler: (args: McpToolArgs, c) => aggregateFeature(args, c, reportState),
    },
    {
      name: 'smoke_probe',
      description: '对页面跑一次只读场景探测（npx smoke-probe 的 MCP 入口；不点击不导航，秒级~十秒级）：headless 扫描可交互控件并归类为模式（input-text / select / tab-switch / dialog / upload / form-validate / table-sort / search-debounce / pagination / poll-status 等 14+ 模式），每条带置信度、匹配选择器与挂的配方 id，并物化步骤库节点到 <cwd>/smoke-out/probe/<host>-<slug>.steps.json（真实 selector 已代入）。返回精简 nodes[] 索引（name / recipeId / intent / datasets / selector）+ patterns 摘要 + probePath / stepsPath 地址（不回传原始 DOM 证据）。AI 冷启动闭环：smoke_probe → 按 nodes[].name 组 {"use":...} 写 flow → smoke_dry_run 验选择器 → smoke_run_flow。url（http(s) 绝对 URL 或 env:<变量名>，按 cwd 环境配置解析）与 flow（借已有 flow 的 baseUrl 起探）二选一。产物固定落 <cwd>/smoke-out/probe/。',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'http(s) 绝对 URL 或 env:<变量名>（与 flow 二选一）' },
          flow: { type: 'string', description: 'flow 名（scripts/flows/ 白名单，<名> 或 <组名>/<名>；借其顶层 baseUrl 起探，与 url 二选一）' },
          headers: { type: 'object', additionalProperties: { type: 'string' }, description: '可选：注入 context 级请求头 { 头名: 值 }（登录态场景；头名 token 校验，值按原样注入）' },
          skipPreflight: { type: 'boolean', description: '可选：跳过可达性预检（默认先 fetch 预检，不可达直接报环境失败）' },
          timeoutMs: { type: 'integer', description: '可选：页面加载超时毫秒，缺省 30000（上限 120000）' },
          settleMs: { type: 'integer', description: '可选：load 后额外静默等待毫秒，缺省 500（SPA 晚挂控件给余量）' },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      handler: (args: McpToolArgs, c) => probeNow(args, c, reportState),
    },
  ]
  // 非枚举方法：bin/mcp.cjs 在 server.shutdown 时调用，关停报告页服务（不进 JSON 工具目录）
  Object.defineProperty(tools, 'close', { value: () => reportState.close(), enumerable: false })
  return tools
}

export {
  DEFAULT_ADAPTER_REL,
  DRY_RUN_DEFAULT_TIMEOUT_MS,
  FEATURE_DEFAULT_TIMEOUT_MS,
  RUN_EXIT_WAIT_MS,
  EVENTS_READ_MAX_BYTES,
  REPORT_MAX_BYTES,
  RUN_BIN,
  FEATURE_BIN,
  defineMcpTools,
  makeRunState,
  // 导出实现便于 node --test 直测（不经协议层）
  listFlows,
  dryRunFlow,
  describeDryRunSpawnFailure,
  readReport,
  readEvents,
  waitFlow,
  startRun,
  aggregateFeature,
  probeNow,
  eventsFileHasDone,
}
