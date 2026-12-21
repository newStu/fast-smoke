'use strict'
/**
 * 公共核程序化入口（项目适配器 / 测试从这里 require）。
 * 导出：defineAdapter、runFlow、validateFlow、报告纯函数、错误类型。
 * 零项目知识：不 require 任何项目路径。
 */

const executor = require('./executor.cjs')
const { createRemoteAdapter } = require('./remoteAdapter.cjs')
const { validateFlow, formatValidationErrors, OP_DEFS, FLOW_KIND, FLOW_VERSION } = require('./flowSchema.cjs')
const { runFlow } = require('./engine.cjs')
const { resolvePlaywrightFfmpeg } = require('./lib/ffmpeg.cjs')
const report = require('./report.cjs')
const { SmokeError, FlowValidationError, ERROR_KINDS } = require('./errors.cjs')

module.exports = {
  defineAdapter: executor.defineAdapter,
  isAdapterShape: executor.isAdapterShape,
  EXECUTOR_METHODS: executor.EXECUTOR_METHODS,
  assertExecutorShape: executor.assertExecutorShape,
  createRemoteAdapter,
  validateFlow,
  formatValidationErrors,
  OP_DEFS,
  FLOW_KIND,
  FLOW_VERSION,
  runFlow,
  resolvePlaywrightFfmpeg,
  ...report,
  SmokeError,
  FlowValidationError,
  ERROR_KINDS,
}
