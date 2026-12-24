/**
 * 冒烟结果导出 · data-table 版式渲染（自包含 HTML）：
 * 单张干净数据表（无页头页脚装饰）+ 列管理器（显隐 / 调序 / 改名，localStorage 记忆）+ 缩略图 lightbox + 双主题。
 * 复制即所见：浏览器复制可见 DOM，隐藏列不进剪贴板——筛选后的表格 = 粘贴到在线文档的表格。
 * 表格由内嵌 JSON 数据在浏览器端渲染（列操作需重排列，静态 HTML 做不到）；图片去重存 IMGS 映射（同一截图只内嵌一次）。
 */

import fs from 'node:fs'
import path from 'node:path'
import { formatCell, verdictCell } from './reportExport.cjs'
import type { ExportColumn, ExportRow, ExportRowMode } from './reportExport.cjs'

function escapeHtml(text: unknown): string {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 读图片文件为 data URI（不存在 / 读失败 → null，渲染为空占位）。 */
function imageDataUri(cwd: string, relPath: string | null): string | null {
  if (!relPath) return null
  try {
    const abs = path.resolve(cwd, relPath.split('/').join(path.sep))
    const buf = fs.readFileSync(abs)
    const ext = path.extname(abs).toLowerCase()
    const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.gif' ? 'image/gif' : 'image/png'
    return 'data:' + mime + ';base64,' + buf.toString('base64')
  } catch (_err) {
    return null
  }
}

export interface DataTableOptions {
  cwd: string
  columns: ExportColumn[]
  rows: ExportRow[]
  rowMode: ExportRowMode
  reportBase: string
  generatedAt?: string
}

/**
 * 渲染 data-table 版式。返回完整 HTML 字符串。
 * 列状态 localStorage 键 `smokeExport:<reportBase>`：{ order, hidden, labels }；应用顺序 = 注册表默认 → 传入列集 → 用户页面调整。
 */
function renderDataTableHtml(report: any, opts: DataTableOptions): string {
  const title = (report && report.flow || '冒烟数据表')
  // 图片去重：同一路径只内嵌一份 data URI，行数据里用 "$i<n>" 标记引用
  const imgs: Record<string, string> = {}
  const imgKeyByPath: Record<string, string> = {}
  const imageKeyOf = (relPath: string | null): string | null => {
    if (!relPath) return null
    if (imgKeyByPath[relPath]) return imgKeyByPath[relPath]
    const uri = imageDataUri(opts.cwd, relPath)
    if (!uri) return null
    const key = 'i' + Object.keys(imgs).length
    imgs[key] = uri
    imgKeyByPath[relPath] = key
    return key
  }
  const serialRows = opts.rows.map((row) => ({
    cells: row.cells,
    image: Object.fromEntries(Object.entries(row.image).map(([key, rel]) => [key, imageKeyOf(rel)])),
  }))
  const payload = JSON.stringify({
    title,
    reportBase: opts.reportBase,
    generatedAt: opts.generatedAt || new Date().toISOString(),
    rowMode: opts.rowMode,
    columns: opts.columns,
    rows: serialRows,
    images: imgs,
  }).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '')

  return '<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8">\n'
    + '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n'
    + '<title>' + escapeHtml(title) + ' · 冒烟数据表</title>\n'
    + '<script>try{var t=localStorage.getItem("agentConsoleTheme");if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t);}catch(e){}</script>\n'
    + '<style>\n'
    + ':root{--bg:#f5f7fa;--surface:#fff;--fg:#1f2d3d;--muted:#6b7a90;--line:#e6eaf2;--accent:#2f6fed;--good:#16a34a;--bad:#e5484d;--warn:#b45309;color-scheme:light}\n'
    + '@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){--bg:#101418;--surface:#161d26;--fg:#dce3ec;--muted:#8b98a5;--line:#2a3542;--accent:#5a8ff7;--good:#3dbe7b;--bad:#e66a6a;--warn:#f59e0b;color-scheme:dark}}\n'
    + ':root[data-theme="dark"]{--bg:#101418;--surface:#161d26;--fg:#dce3ec;--muted:#8b98a5;--line:#2a3542;--accent:#5a8ff7;--good:#3dbe7b;--bad:#e66a6a;--warn:#f59e0b;color-scheme:dark}\n'
    + '*{box-sizing:border-box}body{font:14px/1.5 system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;margin:16px;color:var(--fg);background:var(--bg)}\n'
    + '.bar{display:flex;align-items:center;gap:10px;margin:0 0 10px;position:relative}\n'
    + '.bar button{font:inherit;border:1px solid var(--line);background:var(--surface);color:var(--fg);border-radius:6px;padding:4px 12px;cursor:pointer}\n'
    + '.bar .info{color:var(--muted);font-size:12px}\n'
    + '.menu{position:absolute;top:100%;left:0;z-index:30;background:var(--surface);border:1px solid var(--line);border-radius:8px;padding:8px;min-width:280px;max-height:70vh;overflow:auto;box-shadow:0 8px 24px rgba(0,0,0,.15)}\n'
    + '.menu .col{display:flex;align-items:center;gap:6px;padding:4px 2px;border-bottom:1px solid var(--line)}\n'
    + '.menu .col:last-child{border-bottom:none}\n'
    + '.menu input[type=text]{flex:1;min-width:0;font:inherit;border:1px solid var(--line);border-radius:4px;padding:2px 6px;background:var(--bg);color:var(--fg)}\n'
    + '.menu button{font:inherit;border:none;background:none;cursor:pointer;color:var(--accent);padding:2px 4px;border-radius:4px}\n'
    + '.menu .reset{margin-top:6px;width:100%;border:1px solid var(--line);border-radius:6px;padding:4px;background:none;color:var(--muted);cursor:pointer}\n'
    + 'table{border-collapse:collapse;background:var(--surface);border:1px solid var(--line);border-radius:8px;overflow:hidden;font-size:13px}\n'
    + 'th,td{border:1px solid var(--line);padding:6px 10px;text-align:left;vertical-align:top;max-width:360px;word-break:break-word}\n'
    + 'th{background:var(--bg);color:var(--muted);font-weight:600;white-space:nowrap}\n'
    + 'tr:hover td{background:rgba(47,111,237,.05)}\n'
    + '.badge{display:inline-block;padding:1px 8px;border-radius:10px;font-size:12px;font-weight:600}\n'
    + '.badge.good{color:var(--good);background:rgba(22,163,74,.14)}.badge.bad{color:var(--bad);background:rgba(229,72,77,.13)}.badge.warn{color:var(--warn);background:rgba(180,83,9,.13)}\n'
    + '.thumb{max-width:180px;max-height:120px;border:1px solid var(--line);border-radius:4px;cursor:zoom-in;display:block}\n'
    + '.empty{color:var(--muted)}\n'
    + '#lb{position:fixed;inset:0;z-index:99;background:rgba(0,0,0,.72);display:none;align-items:center;justify-content:center;cursor:zoom-out}\n'
    + '#lb img{max-width:92vw;max-height:92vh;border-radius:4px}\n'
    + '</style></head><body>\n'
    + '<div class="bar"><button id="colBtn" type="button">列 ▾</button><span class="info" id="colInfo"></span>'
    + '<div class="menu" id="colMenu" hidden></div></div>\n'
    + '<table id="t"></table>\n'
    + '<div id="lb"><img id="lbImg" alt=""></div>\n'
    + '<script>\n'
    + 'var DATA = ' + payload + ';\n'
    + '(function(){\n'
    + '  "use strict";\n'
    + '  var LS_KEY = "smokeExport:" + DATA.reportBase;\n'
    + '  var state = null;\n'
    + '  try { var raw = localStorage.getItem(LS_KEY); if (raw) { var parsed = JSON.parse(raw); if (parsed && Array.isArray(parsed.order) && Array.isArray(parsed.hidden)) state = parsed; } } catch (e) { state = null; }\n'
    + '  var cols = DATA.columns.map(function (c) { return { key: c.key, label: c.label, format: c.format || null, type: c.type }; });\n'
    + '  if (state) {\n'
    + '    var byKey = {}; cols.forEach(function (c) { byKey[c.key] = c; });\n'
    + '    var ordered = [];\n'
    + '    state.order.forEach(function (k) { if (byKey[k]) { ordered.push(byKey[k]); delete byKey[k]; } });\n'
    + '    Object.keys(byKey).forEach(function (k) { ordered.push(byKey[k]); });\n'
    + '    cols = ordered;\n'
    + '    if (state.labels) cols.forEach(function (c) { if (typeof state.labels[c.key] === "string" && state.labels[c.key]) c.label = state.labels[c.key]; });\n'
    + '  }\n'
    + '  var hidden = {};\n'
    + '  if (state) (state.hidden || []).forEach(function (k) { hidden[k] = true; });\n'
    + '  function save() { try { localStorage.setItem(LS_KEY, JSON.stringify({ order: cols.map(function (c) { return c.key; }), hidden: Object.keys(hidden), labels: cols.reduce(function (m, c) { var def = DATA.columns.filter(function (d) { return d.key === c.key; })[0]; if (def && c.label !== def.label) m[c.key] = c.label; return m; }, {}) })); } catch (e) { /* 本机便利，失败降级 */ } }\n'
    + '  function fmt(c, v) {\n'
    + '    if (v === null || v === undefined || v === "") return "";\n'
    + '    if (c.type === "duration" && c.format === "seconds" && typeof v === "number") return (v / 1000).toFixed(1);\n'
    + '    return String(v);\n'
    + '  }\n'
    + '  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }\n'
    + '  function verdictHtml(v) {\n'
    + '    var s = String(v);\n'
    + '    if (s === "pass" || s === "true" || s === "ok") return \'<span class="badge good">\' + (s === "ok" ? "正常" : "通过") + "</span>";\n'
    + '    if (s === "env-error") return \'<span class="badge warn">环境错误</span>\';\n'
    + '    return \'<span class="badge bad">未通过</span>\';\n'
    + '  }\n'
    + '  function renderTable() {\n'
    + '    var visible = cols.filter(function (c) { return !hidden[c.key]; });\n'
    + '    var t = document.getElementById("t");\n'
    + '    if (!visible.length) { t.innerHTML = \'<tr><td class="empty">所有列都已隐藏——点上方「列」恢复</td></tr>\'; return; }\n'
    + '    var html = "<thead><tr>" + visible.map(function (c) { return "<th>" + esc(c.label) + "</th>"; }).join("") + "</tr></thead><tbody>";\n'
    + '    DATA.rows.forEach(function (row) {\n'
    + '      html += "<tr>" + visible.map(function (c) {\n'
    + '        if (c.type === "image") {\n'
    + '          var imgKey = row.image[c.key];\n'
    + '          return imgKey && DATA.images[imgKey] ? \'<td><img class="thumb" src="\' + DATA.images[imgKey] + \'" alt=""></td>\' : "<td></td>";\n'
    + '        }\n'
    + '        var v = row.cells[c.key];\n'
    + '        if (c.type === "verdict" && v !== null && v !== undefined && v !== "") return "<td>" + verdictHtml(v) + "</td>";\n'
    + '        var text = esc(fmt(c, v));\n'
    + '        return "<td>" + (text || "") + "</td>";\n'
    + '      }).join("") + "</tr>";\n'
    + '    });\n'
    + '    t.innerHTML = html + "</tbody>";\n'
    + '    document.getElementById("colInfo").textContent = DATA.rows.length + " 行 × " + visible.length + " 列（共 " + cols.length + " 列）";\n'
    + '  }\n'
    + '  function renderMenu() {\n'
    + '    var menu = document.getElementById("colMenu");\n'
    + '    var html = cols.map(function (c, i) {\n'
    + '      return \'<div class="col">\'\n'
    + '        + \'<input type="checkbox" data-k="\' + c.key + \'" \' + (hidden[c.key] ? "" : "checked") + ">\"\n'
    + '        + \'<input type="text" data-rename="\' + c.key + \'" value="\' + esc(c.label) + \'" title="显示名（只改表头，不改数据）">\'\n'
    + '        + \'<button type="button" data-up="\' + c.key + \'" \' + (i === 0 ? "disabled" : "") + " title=上移>↑</button>\"\n'
    + '        + \'<button type="button" data-down="\' + c.key + \'" \' + (i === cols.length - 1 ? "disabled" : "") + " title=下移>↓</button>\"\n'
    + '        + "</div>";\n'
    + '    }).join("");\n'
    + '    menu.innerHTML = html + \'<button type="button" class="reset" id="colReset">恢复默认列</button>\';\n'
    + '  }\n'
    + '  function syncMenuChecks() { document.querySelectorAll("#colMenu input[type=checkbox]").forEach(function (el) { el.checked = !hidden[el.getAttribute("data-k")]; }); }\n'
    + '  document.getElementById("colBtn").addEventListener("click", function () {\n'
    + '    var menu = document.getElementById("colMenu");\n'
    + '    if (menu.hidden) { renderMenu(); menu.hidden = false; } else { menu.hidden = true; }\n'
    + '  });\n'
    + '  document.addEventListener("click", function (ev) {\n'
    + '    var menu = document.getElementById("colMenu");\n'
    + '    if (!menu.hidden && !menu.contains(ev.target) && ev.target.id !== "colBtn") menu.hidden = true;\n'
    + '  });\n'
    + '  document.getElementById("colMenu").addEventListener("click", function (ev) {\n'
    + '    var el = ev.target;\n'
    + '    var k;\n'
    + '    if (el.id === "colReset") {\n'
    + '      cols = DATA.columns.map(function (c) { return { key: c.key, label: c.label, format: c.format || null, type: c.type }; });\n'
    + '      hidden = {}; state = null; try { localStorage.removeItem(LS_KEY); } catch (e) { /* ignore */ }\n'
    + '      renderMenu(); renderTable(); return;\n'
    + '    }\n'
    + '    if (el.getAttribute && el.getAttribute("data-k") !== null && el.type === "checkbox") {\n'
    + '      k = el.getAttribute("data-k");\n'
    + '      if (el.checked) delete hidden[k]; else hidden[k] = true;\n'
    + '      save(); renderTable(); return;\n'
    + '    }\n'
    + '    k = el.getAttribute && (el.getAttribute("data-up") || el.getAttribute("data-down"));\n'
    + '    if (k) {\n'
    + '      var i = cols.findIndex(function (c) { return c.key === k; });\n'
    + '      var j = el.getAttribute("data-up") !== null ? i - 1 : i + 1;\n'
    + '      if (i >= 0 && j >= 0 && j < cols.length) { var tmp = cols[i]; cols[i] = cols[j]; cols[j] = tmp; save(); renderMenu(); renderTable(); }\n'
    + '    }\n'
    + '  });\n'
    + '  document.getElementById("colMenu").addEventListener("input", function (ev) {\n'
    + '    var el = ev.target;\n'
    + '    if (el.getAttribute && el.getAttribute("data-rename") !== null) {\n'
    + '      var k = el.getAttribute("data-rename");\n'
    + '      var col = cols.filter(function (c) { return c.key === k; })[0];\n'
    + '      if (col) { col.label = el.value.trim() || col.label; save(); renderTable(); }\n'
    + '    }\n'
    + '  });\n'
    + '  var lb = document.getElementById("lb");\n'
    + '  document.addEventListener("click", function (ev) {\n'
    + '    if (ev.target && ev.target.className === "thumb") { document.getElementById("lbImg").src = ev.target.src; lb.style.display = "flex"; }\n'
    + '    else if (ev.target === lb || ev.target.id === "lbImg") lb.style.display = "none";\n'
    + '  });\n'
    + '  renderTable();\n'
    + '})();\n'
    + '</script>\n'
    + '</body></html>\n'
}

export { renderDataTableHtml, imageDataUri, escapeHtml }
