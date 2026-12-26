/**
 * 冒烟结果导出 · data-table 版式渲染（自包含 HTML）：
 * 单张干净数据表（无页头页脚装饰）+ 列管理器（显隐 / 调序 / 改名，localStorage 记忆）+ 缩略图 lightbox + 双主题
 * + 复制弹窗（V2：「复制」按钮 → 勾列 / 拖拽排序 → 确定 → 离屏表格 execCommand copy，只影响本次复制不写 localStorage）。
 * 列管理器路径仍是复制即所见（浏览器复制可见 DOM）；弹窗路径把选中列拼成表格 HTML 直接进剪贴板，两条路并存。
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
  /** 姊妹完整报告相对链接（双产物互链，导出模板方案 V2）；缺省不渲染跳转按钮 */
  siblingHref?: string | null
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
    + '.pagehead{margin:0 0 12px}\n'
    + '.pagehead h1{font-size:18px;margin:0 0 2px;font-weight:700}\n'
    + '.pagemeta{color:var(--muted);font-size:12px}\n'
    + '.bar{display:flex;align-items:center;gap:10px;margin:0 0 10px;position:relative;flex-wrap:wrap}\n'
    + '.bar button,.bar a.jump{font:inherit;border:1px solid var(--line);background:var(--surface);color:var(--fg);border-radius:6px;padding:4px 12px;cursor:pointer;text-decoration:none}\n'
    + '.bar a.jump{color:var(--accent)}\n'
    + '.bar .info{color:var(--muted);font-size:12px}\n'
    + '.menu{position:absolute;top:100%;left:0;z-index:30;background:var(--surface);border:1px solid var(--line);border-radius:8px;padding:8px;min-width:280px;max-height:70vh;overflow:auto;box-shadow:0 8px 24px rgba(0,0,0,.15)}\n'
    + '.menu .col{display:flex;align-items:center;gap:6px;padding:4px 2px;border-bottom:1px solid var(--line)}\n'
    + '.menu .col:last-child{border-bottom:none}\n'
    + '.menu input[type=text]{flex:1;min-width:0;font:inherit;border:1px solid var(--line);border-radius:4px;padding:2px 6px;background:var(--bg);color:var(--fg)}\n'
    + '.menu button{font:inherit;border:none;background:none;cursor:pointer;color:var(--accent);padding:2px 4px;border-radius:4px}\n'
    + '.menu .reset{margin-top:6px;width:100%;border:1px solid var(--line);border-radius:6px;padding:4px;background:none;color:var(--muted);cursor:pointer}\n'
    + 'table{border-collapse:collapse;background:var(--surface);border:1px solid var(--line);border-radius:8px;overflow:hidden;font-size:13px}\n'
    + '.tbox{max-height:calc(100vh - 130px);overflow:auto;border-radius:8px}\n'
    + 'th,td{border:1px solid var(--line);padding:6px 10px;text-align:left;vertical-align:top;max-width:360px;word-break:break-word}\n'
    + 'th{background:var(--bg);color:var(--muted);font-weight:600;white-space:nowrap;position:sticky;top:0;z-index:2}\n'
    + 'tbody tr:nth-child(even) td{background:rgba(127,150,180,.05)}\n'
    + 'tbody tr:hover td{background:rgba(47,111,237,.07)}\n'
    + '.badge{display:inline-block;padding:1px 8px;border-radius:10px;font-size:12px;font-weight:600}\n'
    + '.badge.good{color:var(--good);background:rgba(22,163,74,.14)}.badge.bad{color:var(--bad);background:rgba(229,72,77,.13)}.badge.warn{color:var(--warn);background:rgba(180,83,9,.13)}\n'
    + '.thumb{max-width:180px;max-height:120px;border:1px solid var(--line);border-radius:4px;cursor:zoom-in;display:block}\n'
    + '.empty{color:var(--muted)}\n'
    + '#lb{position:fixed;inset:0;z-index:99;background:rgba(0,0,0,.72);display:none;align-items:center;justify-content:center;cursor:zoom-out}\n'
    + '#lb img{max-width:92vw;max-height:92vh;border-radius:4px}\n'
    + '#dlg{position:fixed;inset:0;z-index:60;background:rgba(0,0,0,.4);display:none;align-items:center;justify-content:center}\n'
    + '#dlgBox{background:var(--surface);border:1px solid var(--line);border-radius:10px;min-width:360px;max-width:92vw;max-height:80vh;display:flex;flex-direction:column;box-shadow:0 12px 32px rgba(0,0,0,.25)}\n'
    + '#dlgBox h3{margin:0;padding:12px 16px 6px;font-size:14px}\n'
    + '#dlgBox .hint{padding:0 16px 8px;color:var(--muted);font-size:12px}\n'
    + '#cl{list-style:none;margin:0;padding:2px 12px;overflow:auto}\n'
    + '#cl li{display:flex;align-items:center;gap:8px;padding:6px 4px;border-bottom:1px dashed var(--line);cursor:grab;user-select:none}\n'
    + '#cl li:last-child{border-bottom:none}\n'
    + '#cl li .h{color:var(--muted);font-size:12px}\n'
    + '#cl li.dragging{opacity:.45}\n'
    + '#dlgFoot{display:flex;justify-content:flex-end;gap:8px;padding:10px 16px;border-top:1px solid var(--line)}\n'
    + '#dlgFoot button{font:inherit;border:1px solid var(--line);background:var(--surface);color:var(--fg);border-radius:6px;padding:4px 14px;cursor:pointer}\n'
    + '#dlgFoot .primary{background:var(--accent);border-color:var(--accent);color:#fff}\n'
    + '</style></head><body>\n'
    + '<div class="pagehead"><h1>' + escapeHtml(title) + '</h1><div class="pagemeta">' + escapeHtml((opts.generatedAt || '').slice(0, 10)) + ' · ' + escapeHtml(opts.rowMode === 'summary' ? '汇总（一行一个 flow）' : '明细（一行一个检查项）') + '</div></div>\n'
    + '<div class="bar"><button id="colBtn" type="button">列 ▾</button><button id="copyBtn" type="button">复制</button>'
    + (opts.siblingHref ? '<a class="jump" href="' + escapeHtml(opts.siblingHref) + '">完整报告</a>' : '')
    + '<span class="info" id="colInfo"></span>'
    + '<div class="menu" id="colMenu" hidden></div></div>\n'
    + '<div class="tbox"><table id="t"></table></div>\n'
    + '<div id="lb"><img id="lbImg" alt=""></div>\n'
    + '<div id="dlg"><div id="dlgBox"><h3>复制为表格</h3><div class="hint"><label><input type="checkbox" id="dlgTitle" checked> 含标题（用例名 + 日期，粘出来表格上方带一行）</label>；勾选要复制的列，拖动排序；只影响本次复制，不改页面显示与记忆</div><ul id="cl"></ul><div id="dlgFoot"><button id="dlgCancel" type="button">取消</button><button id="dlgOk" type="button" class="primary">确定复制</button></div></div></div>\n'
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
    + '  // V2 复制弹窗（导出模板方案_V2）：勾列 + 拖拽序 → 离屏表格 execCommand copy；只影响本次复制，不写 localStorage\n'
    + '  function clipVerdictText(v) {\n'
    + '    var s = String(v);\n'
    + '    if (s === "pass" || s === "true" || s === "ok") return s === "ok" ? "正常" : "通过";\n'
    + '    if (s === "env-error") return "环境错误";\n'
    + '    return "未通过";\n'
    + '  }\n'
    + '  function clipCellHtml(c, row) {\n'
    + '    if (!c) return "<td></td>";\n'
    + '    if (c.type === "image") {\n'
    + '      var imgKey = row.image[c.key];\n'
    + '      return imgKey && DATA.images[imgKey] ? \'<td><img src="\' + DATA.images[imgKey] + \'"></td>\' : "<td></td>";\n'
    + '    }\n'
    + '    var v = row.cells[c.key];\n'
    + '    if (v === null || v === undefined || v === "") return "<td></td>";\n'
    + '    if (c.type === "verdict") return "<td>" + esc(clipVerdictText(v)) + "</td>";\n'
    + '    return "<td>" + esc(fmt(c, v)) + "</td>";\n'
    + '  }\n'
    + '  function buildClipTable(keys) {\n'
    + '    var byKey = {};\n'
    + '    cols.forEach(function (c) { byKey[c.key] = c; });\n'
    + '    var h = document.getElementById("dlgTitle") && document.getElementById("dlgTitle").checked\n'
    + '      ? "<div><h2 style=\'margin:0 0 6px;font-size:16px\'>" + esc(DATA.title) + "</h2><div style=\'color:#666;font-size:12px;margin-bottom:8px\'>" + esc((DATA.generatedAt || "").slice(0, 10)) + "</div></div>"\n'
    + '      : "";\n'
    + '    h += "<table><thead><tr>" + keys.map(function (k) { return "<th>" + esc(byKey[k] ? byKey[k].label : k) + "</th>"; }).join("") + "</tr></thead><tbody>";\n'
    + '    DATA.rows.forEach(function (row) { h += "<tr>" + keys.map(function (k) { return clipCellHtml(byKey[k], row); }).join("") + "</tr>"; });\n'
    + '    return h + "</tbody></table>";\n'
    + '  }\n'
    + '  var dlg = document.getElementById("dlg");\n'
    + '  var clUl = document.getElementById("cl");\n'
    + '  var dragKey = null;\n'
    + '  function renderCopyList() {\n'
    + '    clUl.innerHTML = cols.map(function (c) {\n'
    + '      return \'<li draggable="true" data-key="\' + esc(c.key) + \'">\'\n'
    + '        + \'<span class="h">⋮⋮</span>\'\n'
    + '        + \'<input type="checkbox" checked>\'\n'
    + '        + \'<span>\' + esc(c.label) + \'</span>\'\n'
    + '        + (c.type === "image" ? \'<span class="h">截图</span>\' : "")\n'
    + '        + "</li>";\n'
    + '    }).join("");\n'
    + '  }\n'
    + '  document.getElementById("copyBtn").addEventListener("click", function () { renderCopyList(); dlg.style.display = "flex"; });\n'
    + '  function closeDlg() { dlg.style.display = "none"; }\n'
    + '  document.getElementById("dlgCancel").addEventListener("click", closeDlg);\n'
    + '  dlg.addEventListener("click", function (ev) { if (ev.target === dlg) closeDlg(); });\n'
    + '  clUl.addEventListener("dragstart", function (ev) {\n'
    + '    var li = ev.target.closest && ev.target.closest("li");\n'
    + '    if (!li) return;\n'
    + '    dragKey = li.getAttribute("data-key");\n'
    + '    li.classList.add("dragging");\n'
    + '    if (ev.dataTransfer) { ev.dataTransfer.effectAllowed = "move"; try { ev.dataTransfer.setData("text/plain", dragKey); } catch (e) { /* 部分浏览器 setData 必填 */ } }\n'
    + '  });\n'
    + '  clUl.addEventListener("dragend", function () {\n'
    + '    dragKey = null;\n'
    + '    clUl.querySelectorAll("li").forEach(function (li) { li.classList.remove("dragging"); });\n'
    + '  });\n'
    + '  clUl.addEventListener("dragover", function (ev) {\n'
    + '    if (!dragKey) return;\n'
    + '    ev.preventDefault();\n'
    + '    var li = ev.target.closest && ev.target.closest("li");\n'
    + '    if (!li || li.getAttribute("data-key") === dragKey) return;\n'
    + '    var from = clUl.querySelector(\'li[data-key="\' + dragKey + \'"]\');\n'
    + '    if (!from) return;\n'
    + '    var rect = li.getBoundingClientRect();\n'
    + '    var before = ev.clientY < rect.top + rect.height / 2;\n'
    + '    clUl.insertBefore(from, before ? li : li.nextSibling);\n'
    + '  });\n'
    + '  document.getElementById("dlgOk").addEventListener("click", function () {\n'
    + '    var keys = [];\n'
    + '    var any = false;\n'
    + '    clUl.querySelectorAll("li").forEach(function (li) {\n'
    + '      if (li.querySelector(\'input[type=checkbox]\').checked) { keys.push(li.getAttribute("data-key")); any = true; }\n'
    + '    });\n'
    + '    var info = document.getElementById("colInfo");\n'
    + '    if (!any) { info.textContent = "至少勾选一列再复制"; return; }\n'
    + '    var holder = document.createElement("div");\n'
    + '    holder.style.cssText = "position:fixed;left:-9999px;top:0";\n'
    + '    holder.innerHTML = buildClipTable(keys);\n'
    + '    document.body.appendChild(holder);\n'
    + '    var okCopy = false;\n'
    + '    try {\n'
    + '      var sel = window.getSelection();\n'
    + '      sel.removeAllRanges();\n'
    + '      var rng = document.createRange();\n'
    + '      rng.selectNodeContents(holder);\n'
    + '      sel.addRange(rng);\n'
    + '      okCopy = document.execCommand("copy");\n'
    + '      sel.removeAllRanges();\n'
    + '    } catch (e) { okCopy = false; }\n'
    + '    document.body.removeChild(holder);\n'
    + '    closeDlg();\n'
    + '    info.textContent = okCopy ? "已复制 " + DATA.rows.length + " 行 × " + keys.length + " 列——去目标文档粘贴" : "复制失败，请在页面上 Ctrl+A 全选后手动复制";\n'
    + '  });\n'
    + '  renderTable();\n'
    + '})();\n'
    + '</script>\n'
    + '</body></html>\n'
}

export { renderDataTableHtml, imageDataUri, escapeHtml }
