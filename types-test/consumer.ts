/**
 * 类型面冒烟（类型面方案 A 档）：只验 types/export.d.ts 的形状与用法可编译，不执行任何代码。
 * 跑法：npm run typecheck（tsc -p tsconfig.json）。改 types/export.d.ts 或对外接口时同步本文件。
 */
import {
  defineAdapter,
  createRemoteAdapter,
  validateFlow,
  formatValidationErrors,
  runFlow,
  resolvePlaywrightFfmpeg,
  exitCodeForReport,
  combineRepeatReports,
  writeReport,
  summarizeStepMs,
  buildReport,
  describeValue,
  isAdapterShape,
  assertExecutorShape,
  SmokeError,
  FlowValidationError,
  FLOW_KIND,
  FLOW_VERSION,
  REPORT_KIND,
  REPORT_VERSION,
  OP_DEFS,
  EXECUTOR_METHODS,
  ERROR_KINDS,
} from '../types/export'
import type {
  SmokeAdapter,
  SmokeFlow,
  SmokeReport,
  RunFlowResult,
  RunFlowOptions,
  ExitCode,
  LiveControl,
} from '../types/export'

const adapter: SmokeAdapter = defineAdapter({
  name: 'my-project',
  baseUrl: 'http://127.0.0.1:2815',
  async preflight() {
    return [{ check: '入口页存在', ok: true, hint: '' }]
  },
  async launch({ flow, video, outDir }) {
    void flow
    void video
    void outDir
    return { page: {}, baseUrl: 'http://127.0.0.1:2815', close: async () => {} }
  },
})

const remote = createRemoteAdapter({ baseUrl: 'https://test-env.example.com' })
void isAdapterShape(adapter)
void assertExecutorShape({})

const flow: SmokeFlow = {
  kind: FLOW_KIND,
  version: FLOW_VERSION,
  name: 'demo',
  target: 'my-project',
  steps: [{ op: 'goto', path: '/' }, { op: 'assert', target: '#title', text: 'ok' }],
}
const validation = validateFlow(flow, { adapterName: adapter.name })
if (!validation.ok) {
  const lines: string[] = formatValidationErrors(validation.errors)
  void lines
}

async function main(): Promise<void> {
  const options: RunFlowOptions = { adapter, mode: 'batch', reportHtml: true, repeat: 1 }
  const result: RunFlowResult = await runFlow(flow, options)
  const report: SmokeReport = result.report
  const code: ExitCode = exitCodeForReport(report)
  void code
  void combineRepeatReports(result.runs, 3)
  void summarizeStepMs(report.steps)
  void buildReport({})
  void describeValue(report)
  writeReport(report, 'smoke-out/demo.json')
  const control: LiveControl | undefined = result.control
  void control
  void resolvePlaywrightFfmpeg()
  void remote
  void REPORT_KIND
  void REPORT_VERSION
  void OP_DEFS
  void EXECUTOR_METHODS
  void ERROR_KINDS
}

function handleErrors(err: unknown): void {
  if (err instanceof SmokeError) void err.kind
  else if (err instanceof FlowValidationError) void err.errors
}

void main()
void handleErrors
