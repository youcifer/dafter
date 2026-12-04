/* دفتر القسم — extractor.js
 * Runs inside the school portal page when the teacher clicks the bookmark.
 * 100% local: no network requests are made for student data, nothing is uploaded.
 * (When loaded standalone it only fetches printable.css from the same site that served this file.)
 * Parts: 1) table + metadata extraction  2) CSV / TSV export  3) overlay UI  4) in-place A4 printing.
 */
(function () {
  'use strict';

  var BUNDLED_CSS = "__PRINTABLE_CSS__";
  var HOST_ID = 'drq-host';
  var DOC_MARK = '/* @@DOCUMENT@@ */';
  var SCRIPT_SRC = document.currentScript && document.currentScript.src;

  // A second click on the bookmark = close the old overlay and scan again.
  var prev = document.getElementById(HOST_ID);
  if (prev) { if (prev.__drqClose) prev.__drqClose(); else prev.remove(); }
  window.__drqLoaded = true;

  /* =====================================================================
   * 1) EXTRACTION (same logic as the browser extension's content.js)
   * ===================================================================== */
  const NOISE_SEL = [
    'script', 'style', 'noscript', 'svg', 'mat-icon', '.mat-icon', '.material-icons',
    'i.fa', 'i.fas', 'i.far', 'i[class*="icon"]', 'i[class*="fa-"]',
    '.cdk-visually-hidden', '.sr-only', '.visually-hidden',
    '.mat-sort-header-arrow', '.mat-sort-header-stem', '.mat-sort-header-indicator',
    'mat-hint', 'mat-error', '.mat-hint', '.mat-error', '.mat-mdc-form-field-hint-wrapper',
    '.mat-mdc-form-field-error-wrapper', '[class*="char-count"]', '[class*="counter"]',
    '.mat-mdc-select-placeholder', '.mat-select-placeholder',
    '.mat-mdc-select-arrow-wrapper', '.mat-select-arrow-wrapper',
    'button[aria-label*="clear" i]', 'button[aria-label*="remove" i]', 'button[aria-label*="مسح"]',
    '[role="button"][aria-label*="clear" i]', '.mat-mdc-chip-remove', '.mat-chip-remove'
  ].join(',');

  const ARROWS = /[▲▼▴▾△▽↑↓⇅⇧⇩⌃⌄]/g;
  const COUNTER = /(^|\s)[\d٠-٩]+\s*(?:من|\/)\s*[\d٠-٩]+(?=\s|$)/g;
  const BLOCK = new Set(['DIV', 'P', 'LI', 'UL', 'OL', 'TR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function isHidden(e) {
    if (e.hidden || e.getAttribute('aria-hidden') === 'true') return true;
    const cs = getComputedStyle(e);
    return cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse';
  }

  function isVisible(e) {
    if (!e.getClientRects().length) return false;
    for (let n = e; n && n.nodeType === 1; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    }
    return true;
  }

  function walk(node, out) {
    if (node.nodeType === 3) { out.push(node.nodeValue); return; }
    if (node.nodeType !== 1) return;
    const e = node;
    if (e.matches(NOISE_SEL) || isHidden(e)) return;
    const tag = e.tagName;
    if (tag === 'TEXTAREA' || tag === 'INPUT') {
      const t = (e.type || '').toLowerCase();
      if (tag === 'INPUT' && ['checkbox', 'radio', 'button', 'submit', 'reset', 'hidden', 'file', 'image'].includes(t)) return;
      const v = e.value; // placeholders are not .value, so empty fields vanish
      if (v && v.trim()) out.push(' ' + v + ' ');
      return;
    }
    if (tag === 'SELECT') {
      const o = e.selectedOptions && e.selectedOptions[0];
      if (o && o.value !== '') out.push(' ' + o.textContent + ' ');
      return;
    }
    if (tag === 'BR') { out.push(' '); return; }
    if (e.matches('mat-select, .mat-select, .mat-mdc-select')) {
      const v = selectValue(e);
      if (v) out.push(' ' + v + ' ');
      return; // placeholder, arrow and clear buttons are ignored; works when disabled too
    }
    for (const c of e.childNodes) walk(c, out);
    if (BLOCK.has(tag)) out.push(' ');
  }

  function selectValue(s) {
    const t = s.querySelector('.mat-select-value-text, .mat-mdc-select-value-text');
    if (t) return cellText(t);
    const v = s.querySelector('.mat-select-value, .mat-mdc-select-value');
    return v ? cellText(v) : '';
  }

  function cellText(cell) {
    const parts = [];
    walk(cell, parts);
    let s = parts.join('').replace(ARROWS, '');
    if (cell.querySelector('textarea, input, mat-form-field')) s = s.replace(COUNTER, ' ');
    // collapse whitespace only; Arabic letters / diacritics / ZWNJ stay untouched
    return s.replace(/[ \t\r\n\f ]+/g, ' ').trim();
  }

  function directRows(table) {
    return Array.from(table.rows).filter((r) => r.closest('table') === table);
  }

  function buildGrid(trs, repeatColspan) {
    const grid = [];
    trs.forEach((tr, r) => {
      grid[r] = grid[r] || [];
      let c = 0;
      for (const cell of tr.cells) {
        while (grid[r][c] !== undefined) c++;
        const text = cellText(cell);
        const cs = Math.max(1, cell.colSpan || 1);
        const rs = Math.max(1, cell.rowSpan || 1);
        for (let dr = 0; dr < rs; dr++) {
          grid[r + dr] = grid[r + dr] || [];
          for (let dc = 0; dc < cs; dc++) grid[r + dr][c + dc] = (dc === 0 || repeatColspan) ? text : '';
        }
        c += cs;
      }
    });
    return grid.slice(0, trs.length);
  }

  function findTable() {
    const pref = Array.from(document.querySelectorAll('table.notes-table')).find(isVisible) ||
      document.querySelector('table.notes-table');
    if (pref) return { table: pref, how: 'table.notes-table' };
    let best = null, bestScore = 0;
    for (const t of document.querySelectorAll('table')) {
      if (!isVisible(t)) continue;
      const score = t.querySelectorAll('td, th').length;
      if (score > bestScore) { best = t; bestScore = score; }
    }
    return best ? { table: best, how: 'largest visible table' } : null;
  }

  function labelFor(field) {
    const ff = field.closest('mat-form-field, .mat-form-field, .form-group, .mat-mdc-form-field');
    if (ff) {
      const l = ff.querySelector('mat-label, label, .mat-form-field-label');
      if (l) return cellText(l).replace(/\s*\*$/, '');
    }
    if (field.id) {
      const l = document.querySelector('label[for="' + CSS.escape(field.id) + '"]');
      if (l) return cellText(l);
    }
    const by = field.getAttribute('aria-labelledby');
    if (by) {
      for (const id of by.split(/\s+/)) {
        const e = document.getElementById(id);
        if (e && !field.contains(e)) { const t = cellText(e); if (t) return t.replace(/\s*\*$/, ''); }
      }
    }
    return field.getAttribute('aria-label') || field.getAttribute('placeholder') || field.getAttribute('name') || '';
  }

  function collectMeta(table) {
    const filters = [];
    const seen = new Set();
    const push = (label, value) => {
      value = (value || '').trim();
      if (!value) return;
      const key = label + '\u0000' + value;
      if (seen.has(key)) return;
      seen.add(key);
      filters.push({ label: (label || '').trim(), value });
    };
    document.querySelectorAll('mat-select, .mat-select, .mat-mdc-select').forEach((s) => {
      if (table.contains(s) || !isVisible(s)) return;
      push(labelFor(s), selectValue(s));
    });
    document.querySelectorAll('input, select, textarea').forEach((f) => {
      if (table.contains(f) || !isVisible(f)) return;
      if (f.closest('mat-select, .mat-select, .mat-mdc-select')) return;
      const t = (f.type || '').toLowerCase();
      if (['checkbox', 'radio', 'button', 'submit', 'hidden', 'password', 'file'].includes(t)) return;
      if (f.tagName === 'SELECT') {
        const o = f.selectedOptions[0];
        if (o && o.value !== '') push(labelFor(f), o.textContent);
      } else if (f.value) {
        push(labelFor(f), f.value);
      }
    });
    const headings = [];
    document.querySelectorAll('h1, h2, h3, h4, .page-title, [class*="page-title"]').forEach((h) => {
      if (table.contains(h) || h.contains(table) || !isVisible(h) || h.closest('nav, mat-sidenav, mat-form-field')) return;
      const t = cellText(h);
      if (t && t.length < 200 && !headings.includes(t) && headings.length < 3) headings.push(t);
    });
    const info = [];
    const iseen = new Set();
    const addInfo = (k, v) => {
      k = (k || '').replace(/\s*[:：]\s*$/, '').trim();
      v = (v || '').trim();
      if (!k || !v || k.length > 60 || v.length > 200 || iseen.has(k + '\u0000' + v)) return;
      iseen.add(k + '\u0000' + v);
      info.push({ label: k, value: v });
    };
    document.querySelectorAll('table').forEach((t) => {
      if (t === table || t.contains(table) || table.contains(t) || !isVisible(t)) return;
      const trs = directRows(t);
      if (!trs.length || trs.length > 10) return;
      if (!trs.every((r) => r.cells.length >= 2 && r.cells.length % 2 === 0)) return;
      trs.forEach((r) => {
        const c = Array.from(r.cells);
        for (let i = 0; i < c.length; i += 2) addInfo(cellText(c[i]), cellText(c[i + 1]));
      });
    });
    document.querySelectorAll('dl').forEach((dl) => {
      if (table.contains(dl) || !isVisible(dl)) return;
      dl.querySelectorAll('dt').forEach((dt) => {
        const dd = dt.nextElementSibling;
        if (dd && dd.tagName === 'DD') addInfo(cellText(dt), cellText(dd));
      });
    });
    let status = '';
    document.querySelectorAll('span, div, p, label, mat-chip, .badge, .chip').forEach((e) => {
      if (table.contains(e) || !isVisible(e)) return;
      const t = cellText(e);
      if (/^حالة النشر\s*[:：]?\s*\S/.test(t) && t.length < 60 && (!status || t.length < status.length)) status = t;
    });
    const infoValues = new Set(info.map((p) => p.value));
    return {
      title: document.title, heading: headings[0] || '', headings, status, info,
      filters: filters.filter((f) => !infoValues.has(f.value))
    };
  }

  function uniq(headers) {
    const count = {};
    return headers.map((h, i) => {
      let name = h || ('Column ' + (i + 1));
      if (count[name]) { count[name]++; name = name + ' (' + count[name] + ')'; } else count[name] = 1;
      return name;
    });
  }

  function run() {
    const found = findTable();
    if (!found) return { ok: false, reason: 'no-table' };
    const table = found.table;
    const all = directRows(table);
    const headRows = all.filter((r) => r.parentElement.tagName === 'THEAD');
    if (!headRows.length) {
      for (const r of all) {
        if (r.cells.length && Array.from(r.cells).every((c) => c.tagName === 'TH')) headRows.push(r);
        else break;
      }
    }
    const headSet = new Set(headRows);
    const bodyRows = all.filter((r) =>
      !headSet.has(r) && r.parentElement.tagName !== 'TFOOT' && !isHidden(r) && r.cells.length);
    const bodyGrid = buildGrid(bodyRows, false);
    let width = bodyGrid.reduce((m, r) => Math.max(m, r.length), 0);
    let headers = [];
    const paths = []; // per column: header levels top -> bottom (grouped print header)
    if (headRows.length) {
      const hg = buildGrid(headRows, true);
      width = Math.max(width, hg.reduce((m, r) => Math.max(m, r.length), 0));
      for (let c = 0; c < width; c++) {
        const parts = [];
        hg.forEach((row) => {
          const t = (row[c] || '').trim();
          if (t && parts[parts.length - 1] !== t) parts.push(t);
        });
        paths.push(parts);
        headers.push(parts.join(' / '));
      }
    }
    while (headers.length < width) { headers.push(''); paths.push([]); }
    headers = uniq(headers);
    const rows = bodyGrid
      .map((r) => { const o = []; for (let c = 0; c < width; c++) o.push(r[c] === undefined ? '' : String(r[c])); return o; })
      .filter((r) => r.some((v) => v !== ''));
    return {
      ok: rows.length > 0, reason: rows.length ? '' : 'empty-table',
      how: found.how, dir: getComputedStyle(table).direction || 'rtl',
      headers, paths, rows, meta: collectMeta(table)
    };
  }

  // Angular renders late: keep polling for up to `wait` ms.
  async function extract(wait) {
    const deadline = Date.now() + wait;
    let res;
    for (;;) {
      try { res = run(); } catch (e) { res = { ok: false, reason: 'error', error: String(e) }; }
      if (res.ok || Date.now() >= deadline) return res;
      await sleep(250);
    }
  }

  /* =====================================================================
   * 2) EXPORT HELPERS
   * ===================================================================== */
  // Ids that Excel would mangle (leading zero / 11+ digits) are written as ="0123".
  const RISKY = /^(?:0\d+|\d{11,})$/;
  const protect = (v, on) => (on && RISKY.test(v) ? '="' + v + '"' : v);

  function toCSV(v, prot) {
    const esc = (x) => {
      x = protect(x, prot);
      return /[",\r\n]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x;
    };
    return '﻿' + [v.headers].concat(v.rows).map((r) => r.map(esc).join(',')).join('\r\n');
  }

  function toTSV(v, prot) {
    const clean = (x) => protect(x, prot).replace(/[\t\r\n]+/g, ' ');
    return [v.headers].concat(v.rows).map((r) => r.map(clean).join('\t')).join('\r\n');
  }

  /* =====================================================================
   * 3) OVERLAY UI (Shadow DOM, safe DOM construction only: textContent, no innerHTML)
   * ===================================================================== */
  function el(tag, props, kids) {
    const e = document.createElement(tag);
    if (props) {
      for (const k in props) {
        const v = props[k];
        if (k === 'class') e.className = v;
        else if (k === 'text') e.textContent = v;
        else if (k.indexOf('on') === 0) e.addEventListener(k.slice(2), v);
        else e.setAttribute(k, v);
      }
    }
    (kids || []).forEach((c) => { if (c) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }

  // Constructable stylesheets are not blocked by a page's style-src CSP (CSSOM, not markup).
  function addSheet(root, css) {
    if ('adoptedStyleSheets' in root && typeof CSSStyleSheet === 'function' && CSSStyleSheet.prototype.replaceSync) {
      const s = new CSSStyleSheet();
      s.replaceSync(css);
      root.adoptedStyleSheets = Array.from(root.adoptedStyleSheets).concat([s]);
      return () => { root.adoptedStyleSheets = Array.from(root.adoptedStyleSheets).filter((x) => x !== s); };
    }
    const st = document.createElement('style');
    st.textContent = css;
    (root === document ? document.head : root).appendChild(st);
    return () => st.remove();
  }

  function getCss() {
    if (BUNDLED_CSS !== '__PRINTABLE_CSS__') return Promise.resolve(BUNDLED_CSS);
    if (!SCRIPT_SRC) return Promise.reject(new Error('no-src'));
    return fetch(new URL('printable.css', SCRIPT_SRC).href).then((r) => {
      if (!r.ok) throw new Error('css ' + r.status);
      return r.text();
    });
  }

  function start(css) {
    const cut = css.indexOf(DOC_MARK);
    const shadowCss = cut < 0 ? css : css.slice(0, cut);
    const docCss = cut < 0 ? '' : css.slice(cut);

    let data = null, sel = [], hasNumCol = false;
    let removePrintCss = null;
    const ui = {};

    const host = el('div', { id: HOST_ID });
    Object.assign(host.style, { position: 'fixed', top: '0', left: '0', right: '0', bottom: '0', zIndex: '2147483647', display: 'block' });
    const root = host.attachShadow({ mode: 'open' });
    addSheet(root, shadowCss);

    function close() {
      if (removePrintCss) removePrintCss();
      document.removeEventListener('keydown', onKey, true);
      host.remove();
    }
    function onKey(e) { if (e.key === 'Escape') close(); }
    host.__drqClose = close;
    document.addEventListener('keydown', onKey, true);

    const setMsg = (text, kind) => { ui.msg.textContent = text; ui.msg.className = 'msg np' + (kind ? ' ' + kind : ''); };

    /* ---- helpers reading the (editable) sheet ---- */
    const view = () => {
      const idx = sel.map((on, i) => (on ? i : -1)).filter((i) => i >= 0);
      return {
        headers: idx.map((i) => data.headers[i]),
        paths: idx.map((i) => data.paths[i]),
        rows: data.rows.map((r) => idx.map((i) => r[i]))
      };
    };
    const readPairs = () => {
      const out = [];
      ui.info.querySelectorAll('td.k').forEach((k) => {
        const v = k.nextElementSibling;
        if (v && v.className === 'v') out.push({ label: k.textContent, value: v.textContent.trim() });
      });
      return out;
    };
    const fileName = () => {
      const pairs = readPairs();
      const key = pairs.filter((p) => /القسم|الفترة|المستوى|المادة|المجال/.test(p.label));
      const base = [ui.title.textContent.trim()].concat((key.length ? key : pairs).map((p) => p.value))
        .filter(Boolean).join(' - ')
        .replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
      return (base || 'دفتر القسم') + ' ' + new Date().toISOString().slice(0, 10);
    };

    /* ---- actions ---- */
    function downloadCsv() {
      const blob = new Blob([toCSV(view(), ui.protect.checked)], { type: 'text/csv;charset=utf-8' });
      const a = el('a', { href: URL.createObjectURL(blob), download: fileName() + '.csv' });
      root.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      setMsg('تم تنزيل الملف (' + data.rows.length + ' سطر) — يُفتح مباشرة في Excel ✔', 'ok');
    }

    function copyTsv() {
      const text = toTSV(view(), ui.protect.checked);
      const done = () => setMsg('تم النسخ (' + data.rows.length + ' سطر) — ألصقه في Excel أو Google Sheets ✔', 'ok');
      const fallback = () => {
        const ta = document.createElement('textarea');
        ta.value = text; document.body.appendChild(ta); ta.select();
        try { document.execCommand('copy'); done(); } catch (e) { setMsg('تعذّر النسخ، استعمل «تنزيل Excel».', 'warn'); }
        ta.remove();
      };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback);
      else fallback();
    }

    function doPrint() {
      if (removePrintCss) removePrintCss();
      const pairs = readPairs();
      const pick = (re) => (pairs.find((p) => re.test(p.label)) || {}).value;
      const foot = [pick(/المؤسسة/), pick(/القسم/), pick(/الفترة/)].filter(Boolean).join(' — ') || ui.title.textContent.trim();
      const rootStyle = document.documentElement.style;
      const removeSheet = addSheet(document, docCss + '\n@page { size: A4 ' + ui.orient.value + '; }');
      rootStyle.setProperty('--foot', JSON.stringify(foot));
      removePrintCss = () => {
        removeSheet(); rootStyle.removeProperty('--foot');
        window.removeEventListener('afterprint', removePrintCss);
        removePrintCss = null;
      };
      window.addEventListener('afterprint', removePrintCss);
      setTimeout(() => window.print(), 60);
    }

    /* ---- sheet rendering ---- */
    function buildHeader() {
      const meta = data.meta;
      const heads = meta.headings.length ? meta.headings : [meta.heading || meta.title || ''];
      ui.title.textContent = heads[0] || '';
      ui.subtitle.textContent = heads.slice(1).join(' — ');
      ui.status.textContent = meta.status || '';
      const pairs = meta.info.length ? meta.info : meta.filters;
      ui.info.textContent = '';
      for (let i = 0; i < pairs.length; i += 2) {
        const tr = ui.info.insertRow();
        [pairs[i], pairs[i + 1]].forEach((p, j) => {
          if (!p) { if (j === 1) tr.lastChild.colSpan = 3; return; }
          const k = tr.insertCell(); k.className = 'k'; k.textContent = p.label;
          const v = tr.insertCell(); v.className = 'v'; v.textContent = p.value;
          v.setAttribute('contenteditable', 'plaintext-only');
        });
      }
      ui.info.hidden = !pairs.length;
      ui.statusOpt.hidden = !meta.status;
    }

    function buildHead(thead, v, withNum, blanks) {
      const paths = v.paths.map((p) => (p && p.length ? p : ['']));
      const depth = Math.max.apply(null, paths.map((p) => p.length).concat([1]));
      const rows = Array.from({ length: depth }, () => thead.insertRow());
      const mk = (r, text, cs, rs, cls) => {
        const th = document.createElement('th');
        // keep "( / 20 )" groups on one line (avoids broken bidi wrapping)
        text.split(/(\([^)]*\))/).forEach((part) => {
          if (!part) return;
          if (part[0] === '(') th.appendChild(el('span', { class: 'nb', text: part }));
          else th.appendChild(document.createTextNode(part));
        });
        if (cs > 1) th.colSpan = cs;
        if (rs > 1) th.rowSpan = rs;
        if (cls) th.className = cls;
        rows[r].appendChild(th);
      };
      if (withNum) mk(0, '#', 1, depth, 'num');
      for (let l = 0; l < depth; l++) {
        for (let c = 0; c < paths.length; c++) {
          const p = paths[c];
          if (l >= p.length) continue; // covered by a rowspan
          if (l === p.length - 1) { mk(l, p[l], 1, depth - l, l ? 'sub' : ''); continue; }
          let j = c; // merge neighbours sharing this group label
          const key = p.slice(0, l + 1).join('\u0001');
          while (j + 1 < paths.length && paths[j + 1].length - 1 > l &&
                 paths[j + 1].slice(0, l + 1).join('\u0001') === key) j++;
          mk(l, p[l], j - c + 1, 1, '');
          c = j;
        }
        if (l === 0) for (let i = 0; i < blanks; i++) mk(0, '', 1, depth, 'sub');
      }
    }

    function renderTable() {
      const v = view();
      const t = ui.table;
      t.textContent = '';
      const numIdx = hasNumCol && sel[0] ? 0 : -1;
      ui.num.disabled = numIdx === 0;
      const withNum = ui.num.checked && numIdx !== 0;
      const blanks = Math.max(0, Math.min(12, parseInt(ui.blanks.value, 10) || 0));
      const cg = el('colgroup');
      const col = (w) => { const c = el('col'); if (w) c.style.width = w; cg.appendChild(c); };
      if (withNum) col('4%');
      v.headers.forEach((_, ci) => {
        const max = v.rows.reduce((m, r) => Math.max(m, (r[ci] || '').length), 0);
        col(max <= 6 ? '13%' : null); // short / empty columns (grades, notes) get a fixed share
      });
      for (let i = 0; i < blanks; i++) col('8%');
      t.appendChild(cg);
      buildHead(t.createTHead(), v, withNum, blanks);
      const nameCol = v.headers.findIndex((x) => /الاسم|اللقب/.test(x));
      const tb = t.createTBody();
      v.rows.forEach((r, ri) => {
        const tr = tb.insertRow();
        if (withNum) { const c = tr.insertCell(); c.className = 'num'; c.textContent = ri + 1; }
        r.forEach((val, ci) => {
          const c = tr.insertCell();
          c.textContent = val;
          if (ci === numIdx) c.className = 'num';
          else if (ci === nameCol) c.className = 'strong';
        });
        for (let i = 0; i < blanks; i++) tr.insertCell().className = 'blank';
      });
      ui.status.hidden = !ui.showStatus.checked || !ui.status.textContent;
      ui.count.textContent = v.rows.length + ' سطر × ' + v.headers.length + ' عمود';
    }

    function renderChips() {
      ui.chips.textContent = '';
      data.headers.forEach((h, i) => {
        const cb = el('input', { type: 'checkbox' });
        cb.checked = sel[i];
        const lab = el('label', { class: 'chip' + (sel[i] ? ' on' : '') }, [cb, el('span', { text: h })]);
        cb.addEventListener('change', () => {
          sel[i] = cb.checked;
          lab.className = 'chip' + (cb.checked ? ' on' : '');
          renderTable();
        });
        ui.chips.appendChild(lab);
      });
    }

    function showData() {
      sel = data.headers.map(() => true);
      hasNumCol = /^(رقم|ع\/ر|ر\.ت|#)/.test((data.headers[0] || '').trim());
      ui.num.checked = !hasNumCol;
      ui.orient.value = data.headers.length > 9 ? 'landscape' : 'portrait';
      ui.sheet.setAttribute('dir', data.dir === 'ltr' ? 'ltr' : 'rtl');
      buildHeader(); renderChips(); renderTable();
      ui.ready.forEach((n) => { n.hidden = false; });
      ui.rescan.hidden = true;
      setMsg('تم العثور على الجدول ✔ راجع المعاينة ثم اختر «طباعة / PDF» أو «تنزيل Excel».', 'ok');
    }

    function scan() {
      ui.ready.forEach((n) => { n.hidden = true; });
      ui.rescan.hidden = true;
      setMsg('جارٍ البحث عن الجدول…');
      extract(3000).then((res) => {
        if (res.ok) { data = res; showData(); return; }
        ui.rescan.hidden = false;
        setMsg(res.reason === 'empty-table'
          ? 'وُجد الجدول لكنه ما زال فارغاً. انتظر اكتمال التحميل ثم اضغط «إعادة الفحص».'
          : 'لا يوجد جدول في هذه الصفحة. افتح صفحة قائمة التلاميذ أو كشف الأعداد وانتظر اكتمال التحميل، ثم اضغط «إعادة الفحص».',
        'warn');
      }, () => setMsg('حدث خطأ أثناء قراءة الصفحة. أعد المحاولة.', 'err'));
    }

    /* ---- build the dialog ---- */
    const chk = (checked, onchange) => { const c = el('input', { type: 'checkbox' }); c.checked = checked; c.addEventListener('change', onchange); return c; };
    ui.msg = el('div', { class: 'msg np' });
    ui.rescan = el('button', { class: 'btn np', hidden: '', onclick: scan, text: '⟳ إعادة الفحص' });
    ui.pdfBtn = el('button', { class: 'btn big pdf', onclick: doPrint }, [el('span', { text: '🖨 طباعة / تحميل PDF (A4)' }), el('small', { text: 'Imprimer / PDF' })]);
    ui.csvBtn = el('button', { class: 'btn big csv', onclick: downloadCsv }, [el('span', { text: '⬇ تنزيل ملف Excel (CSV)' }), el('small', { text: 'Télécharger Excel' })]);
    ui.actions = el('div', { class: 'actions np' }, [ui.pdfBtn, ui.csvBtn]);
    ui.copyRow = el('div', { class: 'small-row np' }, [el('button', { class: 'btn', onclick: copyTsv, text: '📋 نسخ للصق في Excel' })]);
    ui.tip = el('div', { class: 'tip np' }, [
      el('b', { text: 'لحفظ PDF: ' }),
      'في نافذة الطباعة اختر الوجهة «حفظ بتنسيق PDF / Save as PDF» والورق A4، وألغِ «الرؤوس والتذييلات»، ',
      'وإن ظهرت الألوان باهتة فعّل «الرسومات في الخلفية / Background graphics».'
    ]);
    ui.orient = el('select', {}, [el('option', { value: 'portrait', text: 'عمودي' }), el('option', { value: 'landscape', text: 'أفقي' })]);
    ui.num = chk(false, renderTable);
    ui.showStatus = chk(true, renderTable);
    ui.statusOpt = el('label', {}, [ui.showStatus, 'حالة النشر']);
    ui.blanks = el('input', { type: 'number', min: '0', max: '12', value: '0' });
    ui.blanks.addEventListener('input', renderTable);
    ui.protect = chk(true, () => {});
    ui.opts = el('div', { class: 'opts np' }, [
      el('label', {}, ['الاتجاه ', ui.orient]),
      el('label', {}, [ui.num, 'ترقيم تلقائي']),
      ui.statusOpt,
      el('label', {}, ['أعمدة فارغة للتعبئة ', ui.blanks]),
      el('label', {}, [ui.protect, 'الحفاظ على أرقام التعريف في Excel'])
    ]);
    ui.chipsTitle = el('h2', { class: 'sec np', text: 'الأعمدة المراد تصديرها' });
    ui.chips = el('div', { class: 'chips np' });
    ui.count = el('span');
    ui.previewTitle = el('h2', { class: 'sec np' }, ['معاينة الورقة — يمكنك تعديل العنوان والمعلومات بالنقر عليها (', ui.count, ')']);

    ui.title = el('h3', { contenteditable: 'plaintext-only' });
    ui.subtitle = el('h4', { contenteditable: 'plaintext-only' });
    ui.status = el('div', { class: 'status', contenteditable: 'plaintext-only' });
    ui.info = el('table', { class: 'info' });
    ui.table = el('table', { class: 'data' });
    ui.sheet = el('div', { class: 'sheet' }, [
      el('div', { class: 'head' }, [el('div', { class: 'titles' }, [ui.title, ui.subtitle]), ui.status]),
      ui.info, ui.table
    ]);
    ui.paper = el('div', { class: 'paper' }, [ui.sheet]);
    ui.ready = [ui.actions, ui.copyRow, ui.tip, ui.opts, ui.chipsTitle, ui.chips, ui.previewTitle, ui.paper];
    ui.ready.forEach((n) => { n.hidden = true; });

    root.appendChild(el('div', { class: 'backdrop', dir: 'rtl' }, [
      el('div', { class: 'dialog' }, [
        el('div', { class: 'top np' }, [
          el('div', {}, [el('h1', { text: 'دفتر القسم' }), el('p', { text: 'صدّر الجدول إلى PDF أو Excel بنقرة واحدة' })]),
          el('button', { class: 'x', title: 'إغلاق', 'aria-label': 'إغلاق', onclick: close, text: '✕' })
        ]),
        el('div', { class: 'body' }, [ui.msg, ui.rescan].concat(ui.ready)),
        el('div', { class: 'foot np', text: '🔒 محلي 100%: أسماء التلاميذ وأرقامهم تبقى داخل هذا التبويب ولا تُرسل إلى أي خادم.' })
      ])
    ]));
    document.body.appendChild(host);
    scan();
  }

  function fail() {
    alert('تعذّر تشغيل «دفتر القسم»: ملف التنسيق لم يُحمَّل (ربما يمنعه موقع المدرسة).\n' +
      'استعمل زر الإشارة المرجعية «النسخة الكاملة» من صفحة دفتر القسم.\n\n' +
      'Impossible de charger « دفتر القسم ». Utilisez le marque-page « version complète ».');
  }

  getCss().then(start, fail);
})();
