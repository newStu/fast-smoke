# 适配器（Adapters）

[简体中文](adapters.md) · [English](adapters.en.md)

适配器是**唯一的项目知识落点**：公共核不认识任何项目，项目侧用 `scripts/smoke-adapter.cjs` 告诉它怎么起环境、怎么进页面。

## 契约

```js
// scripts/smoke-adapter.cjs
const { defineAdapter } = require('fast-smoke/dist/src/executor.cjs')

module.exports = defineAdapter({
  name: 'my-project',                       // flow.target 若写必须等于它（anyTarget:true 时免校验）
  anyTarget: true,                          // 可选：适配器与具体项目无关（远程线用），flow.target 任意
  baseUrl: 'http://127.0.0.1:2815',         // 可选默认入口（launch 返回的 baseUrl 可覆盖）

  async preflight() {                       // 启动前逐项查前置；任一 ok:false → env:true + envChecks + exit 2
    return [{ check: '构建产物存在', ok: true, hint: '' }]
  },

  async launch({ flow, keep, mode, video, outDir }) { // 起浏览器 / Electron，返回已连且就绪的 Playwright page
    // video:true 时浏览器线适配器给 context 加 recordVideo:{ dir:<outDir>/video-tmp, size:viewport }，
    // close() 里 context 关闭后把最新 webm 归位为 <outDir>/video.webm；Electron 线适配器
    // attach src/electronVideo 的 attachElectronVideo({ page, outDir, electronApp })，
    // close() 里 electron 关闭前 await finalize() 归位（任何失败降级 video:null 不判环境错）
    return { page, close: async () => {}, baseUrl }
  },

  async castLocale(page, locale) {},        // 可选；flow 写 locale 但适配器没实现 → 校验期报错
})
```

- `preflight()`：启动前调用；任一 `ok:false` 即退 2、不启动浏览器，`envChecks` 放完整清单；抛错 / 非数组按单条失败。
- `launch()`：负责起进程；executor 拿到 `page` 后只走 Playwright page API。`--keep` 时引擎不调 `close()`。`close()` 必须杀整棵进程树（Windows 下 Electron 只杀主进程会留下 renderer / gpu 子进程占住 stdio 管道）；引擎等待 `close()` 默认上限 15s（`closeTimeoutMs` 可覆盖），超时 / 抛错在 stderr 告警但不改运行结论。
- 临时 profile / 临时资料根 / 临时端口归适配器管理，用完即删。

## 静态站（`smoke-init` 样板）

`npx smoke-init` 生成的适配器用临时 http 服务托管静态目录 + headless Edge 打开入口页。`ROOT` / `ENTRY` 可经 `npx smoke-init --root <dir> --entry <file>` 指定，缺省自动探测 `dist/` / `build/` / `out/` / `public/` / `www/` / 项目根下的 `index.html`。

## Electron / dev server / 登录态

照契约改写 `launch` 即可（公共核不感知项目类型）：

- **Electron**：用 `playwright-core` 的 `_electron.launch({ args: [...] })` 起应用（临时 `--user-data-dir`），等首窗就绪后返回 `page`；`close()` 里杀整棵进程树 + 清临时目录。截图优先走 `webContents.capturePage()`（CDP 截图在离屏 / 遮挡节流时可能挂死）。`--video` 过程录制用公共 helper `src/electronVideo.cts`（CDP screencast 主路线 + capturePage 采样兜底，见「Electron 线录屏」）。
- **dev server**：在 `preflight()` 里探测端口 / 接口可达；`launch()` 里用 `chromium.launch({ channel: process.env.SMOKE_RUNNER_CHANNEL || 'msedge', headless: true })` 打开页面。
- **登录态**：`launch` 里 `newContext({ storageState })` 注入、`close()` 前 `context.storageState({ path })` 存出（远程线内置适配器已支持 `--storage-state` / `--save-state`）。

### Electron 线录屏（--video，src/electronVideo.cts）

`recordVideo` 不适用 Electron context，过程录制由公共 helper 承接（2026-12-23，通用冒烟流程Electron线录屏方案）：

- **接入**：适配器 `launch(opts)` 里 `opts.video === true` 时 `attachElectronVideo({ page, outDir: opts.outDir, electronApp })`（`electronApp` 供 capturePage 兜底）；`close()` 里 **electron 关闭前** `await video.finalize()`（stopScreencast / capturePage 要活着的 app）。
- **路线**：主路线 CDP `Page.startScreencast`（jpeg 帧 + ack，≈20fps / ≈1MB per 10s，P1 spike 实测）；`newCDPSession` / `startScreencast` 抛错退 `webContents.capturePage()` 250ms 定时采样（`invalidate()` 排帧防陈旧画面）。
- **帧缓冲落盘不落内存**：帧追加进 `<outDir>/.video-frames.mjpeg` 临时文件（WriteStream 背压丢帧 + 512MB 总量上限），finalize 时整文件 pipe 进 playwright 精简 ffmpeg 编 webm。该构建 `-i -` 不可用必须 `pipe:0`、输出要显式 `-f webm`（临时文件扩展名猜不出 muxer）、无 png / vp8 / libx264——帧统一 JPEG。
- **fps**：按帧到达时间戳取平均帧率钳 [1,30]，产物时长 ≈ 真实墙钟。
- **降级口径**：任何一步失败 `finalize()` 返回 `null`、stderr 一行提示，绝不 throw；repeat 每遍覆盖同一 `video.webm`、`--keep` 不归位（对齐浏览器线）。

## 远程线（内置适配器）

`src/remoteAdapter.cts`：`createRemoteAdapter({ baseUrl })`，`anyTarget: true`，headless Edge 直连测试环境，不起本地服务；`probeReachable` 做可达性 preflight（网络错误 / 5xx → env 失败）。CLI `--url <baseUrl>` 自动启用。

## 程序化入口

`require('fast-smoke/dist/src/export.cjs')` 导出：`defineAdapter`、`runFlow`、`validateFlow`、`formatValidationErrors`、`createRemoteAdapter`、报告纯函数（`buildReport` / `exitCodeForReport` / `combineRepeatReports` / `writeReport` / `summarizeStepMs` / `describeValue`）、`SmokeError` / `FlowValidationError`、`OP_DEFS` / `FLOW_KIND` / `FLOW_VERSION` / `EXECUTOR_METHODS` / `ERROR_KINDS` / `resolvePlaywrightFfmpeg`。TypeScript 类型随包（`types/export.d.ts`）。

## testbed（自测面）

`src/testbed/adapter.cts` 起临时 http + `fixture.html`（`?quiet=1` 静止模式），`chromium.launch({ channel: 'msedge', headless: true })`（`SMOKE_RUNNER_CHANNEL` 可覆盖）。回归 flow 18 份（`src/testbed/flows/*.json`：pass / select-option / console-error / fail-* / setup-fail / mock-* / locale / trace / stalled-batch / dry-run-*）；live 控制通道在 `test/live.test.cjs` 用内联 flow 覆盖。testbed 只验共享引擎 + 执行器映射；适配器层（Electron 握手 / 真应用启动 / preflight）由真实项目 flow 验证。
