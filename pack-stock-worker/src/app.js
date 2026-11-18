// The screen owners see in Shopify admin (Apps → IVY pack stock). One self-contained page: App Bridge
// gives it a one-minute session token for every request, and the helper's /api routes check that token.
import { LOGO } from './logo.js';

const CSS = `
:root {
  --ink: #0a0a0a; --ink-2: #3d3d3d; --ink-3: #6b6b6b; --ink-4: #9a9a9a;
  --line: #e4e4e4; --line-2: #d0d0d0; --wash: #f4f4f4; --wash-2: #ececec; --paper: #ffffff;
  --ease: cubic-bezier(0.22, 1, 0.36, 1); --bounce: cubic-bezier(0.34, 1.36, 0.64, 1);
  --t-1: 150ms; --t-2: 250ms; --t-3: 400ms;
  --radius: 10px;
}
* { box-sizing: border-box; }
html, body { margin: 0; background: var(--wash); color: var(--ink); }
body { font: 400 14px/1.45 "Helvetica Neue", Helvetica, Arial, sans-serif; -webkit-font-smoothing: antialiased; }
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: 1ms !important; transition-duration: 1ms !important; } }
.wrap { max-width: 1080px; margin: 0 auto; padding: 20px 16px 48px; }
header.top { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 18px; }
header.top img { height: 26px; display: block; }
header.top .sub { color: var(--ink-3); font-size: 13px; }
h2 { font-size: 15px; font-weight: 700; margin: 0 0 12px; letter-spacing: -0.01em; }
h3 { font-size: 13px; font-weight: 500; margin: 0 0 8px; color: var(--ink-2); }
.card { background: var(--paper); border: 1px solid var(--line); border-radius: var(--radius); padding: 18px; animation: rise var(--t-3) var(--ease) both; }
@keyframes rise { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
.grid { display: grid; gap: 14px; }
.status { display: grid; grid-template-columns: auto 1fr auto; gap: 18px; align-items: center; }
.status > .pill { justify-self: start; }
.pill { display: inline-flex; align-items: center; gap: 8px; font-weight: 700; font-size: 13px; padding: 6px 12px; border-radius: 999px; border: 1px solid var(--ink); white-space: nowrap; }
.pill .dot { width: 8px; height: 8px; border-radius: 50%; background: currentColor; }
.pill.live { background: var(--ink); color: var(--paper); }
.pill.live .dot { animation: pulse 2s var(--ease) infinite; }
@keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: .35; } }
.pill.preview { background: var(--paper); color: var(--ink); border-style: dashed; }
.pill.paused { background: var(--wash-2); color: var(--ink-2); border-color: var(--line-2); }
.facts { display: flex; flex-wrap: wrap; gap: 6px 22px; color: var(--ink-2); font-size: 13px; }
.facts b { color: var(--ink); font-weight: 500; }
.btn { font: inherit; font-weight: 500; font-size: 13px; padding: 8px 14px; border-radius: 8px; border: 1px solid var(--line-2); background: var(--paper); color: var(--ink); cursor: pointer; transition: background var(--t-1) var(--ease), transform var(--t-1) var(--ease), border-color var(--t-1) var(--ease); white-space: nowrap; }
.btn:hover { background: var(--wash); border-color: var(--ink-4); }
.btn:active { transform: scale(.97); }
.btn.primary { background: var(--ink); color: var(--paper); border-color: var(--ink); }
.btn.primary:hover { background: var(--ink-2); }
.btn:disabled { opacity: .45; cursor: default; transform: none; }
.btn:focus-visible, .tab:focus-visible, .seg button:focus-visible, a:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
.row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.tabs { position: relative; display: inline-flex; gap: 2px; padding: 3px; background: var(--wash-2); border-radius: 10px; margin: 18px 0 14px; }
.tab { position: relative; z-index: 1; font: inherit; font-weight: 500; font-size: 13px; border: 0; background: none; padding: 7px 14px; border-radius: 8px; cursor: pointer; color: var(--ink-3); white-space: nowrap; transition: color var(--t-2) var(--ease); }
.tab[aria-selected="true"] { color: var(--ink); }
.tabs .glider { position: absolute; z-index: 0; top: 3px; bottom: 3px; border-radius: 8px; background: var(--paper); box-shadow: 0 1px 2px rgba(0,0,0,.08); transition: left var(--t-2) var(--bounce), width var(--t-2) var(--bounce); }
.count { display: inline-block; min-width: 18px; padding: 0 5px; margin-left: 6px; border-radius: 9px; background: var(--ink); color: var(--paper); font-size: 11px; line-height: 18px; text-align: center; }
.count.zero { background: var(--line-2); color: var(--ink-2); }
.stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.stat { background: var(--paper); border: 1px solid var(--line); border-radius: var(--radius); padding: 14px 16px; }
.stat .k { color: var(--ink-3); font-size: 12px; font-weight: 500; }
.stat .v { font-size: 28px; font-weight: 700; letter-spacing: -0.02em; margin-top: 2px; font-variant-numeric: tabular-nums; }
.stat .h { color: var(--ink-4); font-size: 12px; }
.two { display: grid; grid-template-columns: 3fr 2fr; gap: 14px; }
.seg { display: inline-flex; border: 1px solid var(--line-2); border-radius: 8px; overflow: hidden; }
.seg button { font: inherit; font-size: 12px; font-weight: 500; border: 0; background: var(--paper); padding: 6px 12px; cursor: pointer; color: var(--ink-3); transition: background var(--t-1) var(--ease), color var(--t-1) var(--ease); }
.seg button + button { border-left: 1px solid var(--line-2); }
.seg button[aria-pressed="true"] { background: var(--ink); color: var(--paper); }
.chart { position: relative; }
.chart svg { display: block; width: 100%; height: auto; overflow: visible; }
.chart .bar { fill: var(--ink); transition: opacity var(--t-1) var(--ease); transform-origin: bottom; transform-box: fill-box; animation: grow var(--t-3) var(--ease) both; }
@keyframes grow { from { transform: scaleY(0); } to { transform: none; } }
.chart .bar.dim { opacity: .3; }
.chart .grid-line { stroke: var(--line); stroke-width: 1; }
.chart text { fill: var(--ink-3); font-size: 11px; font-family: inherit; }
.tip { position: absolute; pointer-events: none; background: var(--ink); color: var(--paper); font-size: 12px; padding: 7px 10px; border-radius: 8px; white-space: nowrap; transform: translate(-50%, calc(-100% - 10px)); opacity: 0; transition: opacity var(--t-1) var(--ease); }
.tip.on { opacity: 1; }
.tip b { font-weight: 700; }
.hbar { display: grid; grid-template-columns: minmax(0, 1fr) 40px; gap: 4px 10px; align-items: center; font-size: 13px; }
.hbar .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hbar .track { grid-column: 1 / -1; height: 6px; background: var(--wash-2); border-radius: 3px; overflow: hidden; margin-bottom: 8px; }
.hbar .fill { height: 100%; background: var(--ink); border-radius: 3px; transform-origin: left; animation: grow-x var(--t-3) var(--ease) both; }
@keyframes grow-x { from { transform: scaleX(0); } to { transform: none; } }
.hbar .n { text-align: right; font-weight: 700; font-variant-numeric: tabular-nums; }
.share { display: flex; height: 28px; border-radius: 6px; overflow: hidden; gap: 2px; margin: 4px 0 8px; }
.share div { display: flex; align-items: center; justify-content: center; font-size: 12px; font-weight: 700; min-width: 28px; }
.share div:nth-child(3n+1) { background: var(--ink); color: var(--paper); }
.share div:nth-child(3n+2) { background: var(--ink-3); color: var(--paper); }
.share div:nth-child(3n) { background: var(--line-2); color: var(--ink); }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th { text-align: left; font-weight: 500; color: var(--ink-3); font-size: 12px; padding: 8px 10px; border-bottom: 1px solid var(--line); }
td { padding: 10px; border-bottom: 1px solid var(--line); vertical-align: top; }
tr:last-child td { border-bottom: 0; }
td.when { color: var(--ink-3); white-space: nowrap; font-variant-numeric: tabular-nums; }
.chips { display: flex; flex-wrap: wrap; gap: 4px; }
.chip { display: inline-block; padding: 2px 8px; border-radius: 6px; background: var(--wash-2); font-size: 12px; white-space: nowrap; }
.chip.neg { background: var(--ink); color: var(--paper); }
.tag { display: inline-block; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; padding: 2px 7px; border-radius: 4px; border: 1px solid var(--line-2); color: var(--ink-2); white-space: nowrap; }
.tag.sent { background: var(--ink); color: var(--paper); border-color: var(--ink); }
.tag.warn { border-color: var(--ink); color: var(--ink); }
a { color: var(--ink); text-decoration: underline; text-underline-offset: 2px; text-decoration-color: var(--ink-4); }
a:hover { text-decoration-color: var(--ink); }
.empty { color: var(--ink-3); text-align: center; padding: 28px 10px; }
.empty b { display: block; color: var(--ink); font-size: 15px; margin-bottom: 4px; }
.look { border: 1px solid var(--line); border-left: 3px solid var(--ink); border-radius: 8px; padding: 14px; display: grid; gap: 10px; }
.look + .look { margin-top: 10px; }
.look .why { color: var(--ink-2); }
.look ul { margin: 0; padding-left: 18px; }
.field { display: grid; gap: 6px; padding: 16px 0; border-bottom: 1px solid var(--line); }
.field:first-of-type { padding-top: 0; }
.field:last-child { border-bottom: 0; padding-bottom: 0; }
.field .label { font-weight: 700; }
.field .help { color: var(--ink-3); font-size: 13px; }
.field .src { color: var(--ink-4); font-size: 12px; }
.choice { display: flex; gap: 10px; align-items: flex-start; padding: 10px 12px; border: 1px solid var(--line); border-radius: 8px; cursor: pointer; transition: border-color var(--t-1) var(--ease), background var(--t-1) var(--ease); }
.choice:hover { border-color: var(--ink-4); }
.choice.on { border-color: var(--ink); background: var(--wash); }
.choice input { margin-top: 3px; accent-color: #0a0a0a; }
.choice small { display: block; color: var(--ink-3); }
input[type="datetime-local"] { font: inherit; padding: 7px 10px; border: 1px solid var(--line-2); border-radius: 8px; background: var(--paper); color: var(--ink); }
.note { font-size: 13px; padding: 10px 12px; border-radius: 8px; background: var(--wash); color: var(--ink-2); }
.note.strong { background: var(--ink); color: var(--paper); }
.toast { position: fixed; left: 50%; bottom: 24px; transform: translate(-50%, 12px); background: var(--ink); color: var(--paper); padding: 10px 16px; border-radius: 10px; font-weight: 500; opacity: 0; transition: opacity var(--t-2) var(--ease), transform var(--t-2) var(--bounce); pointer-events: none; z-index: 10; }
.toast.on { opacity: 1; transform: translate(-50%, 0); }
.skel { background: linear-gradient(90deg, var(--wash-2), var(--wash), var(--wash-2)); background-size: 200% 100%; animation: shimmer 1.2s linear infinite; border-radius: 8px; }
@keyframes shimmer { from { background-position: 200% 0; } to { background-position: -200% 0; } }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.linkbtn { font: inherit; font-size: 12px; background: none; border: 0; padding: 0; color: var(--ink-3); text-decoration: underline; cursor: pointer; }
.panel { animation: rise var(--t-3) var(--ease) both; }
@media (max-width: 760px) {
  .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .two { grid-template-columns: 1fr; }
  .status { grid-template-columns: 1fr; }
  .tabs { display: flex; overflow-x: auto; }
  .hide-sm { display: none; }
}
`;

/* The browser code. Self-contained (it is sent as text); C = { shop, store }. */
function client(C) {
  const $ = (sel, el = document) => el.querySelector(sel);
  const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  };
  const svg = (tag, attrs = {}) => { const el = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };

  const TZ = 'Africa/Cairo';
  const fmtWhen = (iso) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
  const fmtDay = (ymd) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' }).format(new Date(ymd + 'T00:00:00Z'));
  function cairoOffsetMin(ms) {
    const p = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(ms));
    const g = (k) => Number(p.find((x) => x.type === k).value);
    return (Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute')) - Math.floor(ms / 60000) * 60000) / 60000;
  }
  function cairoInputToIso(v) {
    const [d, t] = v.split('T');
    const [Y, M, D] = d.split('-').map(Number);
    const [hh, mm] = t.split(':').map(Number);
    const wall = Date.UTC(Y, M - 1, D, hh, mm);
    let ms = wall;
    for (let i = 0; i < 2; i++) ms = wall - cairoOffsetMin(ms) * 60000;
    return new Date(ms).toISOString();
  }
  function isoToCairoInput(iso) {
    const ms = Date.parse(iso) + cairoOffsetMin(Date.parse(iso)) * 60000;
    return new Date(ms).toISOString().slice(0, 16);
  }
  const orderUrl = (gid) => { const n = String(gid || '').split('/').pop(); return /^\d+$/.test(n) ? `https://admin.shopify.com/store/${C.store}/orders/${n}` : null; };
  const orderLink = (gid, name) => { const u = orderUrl(gid); return u ? h('a', { href: u, target: '_top' }, name || 'Order') : h('span', {}, name || 'Order'); };

  let toastTimer;
  function toast(msg) {
    if (window.shopify?.toast) { try { window.shopify.toast.show(msg); return; } catch {} }
    const t = $('#toast'); t.textContent = msg; t.classList.add('on');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 2600);
  }

  async function api(path, opts = {}) {
    const token = await window.shopify.idToken(); // one-minute token: fetched fresh for every call
    const r = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error || `Something went wrong (${r.status})`); e.status = r.status; throw e; }
    return j;
  }

  const state = { tab: 'overview', days: 30, status: null, overview: null, tableView: false };
  const MODE = {
    live: { label: 'Live', text: 'Taking pack boxers off Shopify stock' },
    preview: { label: 'Preview', text: 'Only showing what it would do. Stock is not changed' },
    paused: { label: 'Paused', text: 'Paused. Orders wait and are handled when you resume' },
  };

  function renderStatus() {
    const s = state.status; const c = s.config;
    const m = MODE[c.mode] || MODE.preview;
    const actions = h('div', { class: 'row' });
    if (c.mode === 'paused') actions.append(h('button', { class: 'btn primary', onclick: () => setMode(c.pausedFrom || 'live', 'Resumed') }, 'Resume'));
    else actions.append(h('button', { class: 'btn', onclick: () => setMode('paused', 'Paused') }, 'Pause'));
    actions.append(h('button', { class: 'btn', onclick: runNow, title: 'Re-check the last two days of orders now' }, 'Check now'));
    $('#status').replaceChildren(h('div', { class: 'card status' },
      h('span', { class: `pill ${c.mode}` }, h('span', { class: 'dot' }), m.label),
      h('div', { class: 'grid', style: 'gap:6px' },
        h('div', { style: 'font-weight:500' }, m.text),
        h('div', { class: 'facts' },
          h('span', {}, 'Since ', h('b', {}, c.start ? fmtWhen(c.start) : 'not set')),
          h('span', {}, 'Stock location ', h('b', {}, s.location_name || '—')),
          h('span', {}, 'Refunds ', h('b', {}, c.refundMode === 'always' ? 'every refund puts boxers back' : 'only "Restock items" puts boxers back')),
          s.waiting ? h('span', {}, 'Waiting ', h('b', {}, String(s.waiting))) : null,
        ),
        c.ok ? null : h('div', { class: 'note strong' }, 'Not fully set up: ', c.missing.join(', ')),
      ),
      actions,
    ));
    const n = s.needs_a_look.length;
    const cnt = $('#look-count'); cnt.textContent = String(n); cnt.className = n ? 'count' : 'count zero';
  }

  function stat(k, v, hint) { return h('div', { class: 'stat' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, String(v)), hint ? h('div', { class: 'h' }, hint) : null); }

  function columns(daily) {
    const W = 640; const H = 200; const padL = 28; const padB = 22; const padT = 8;
    const max = Math.max(1, ...daily.map((d) => d.off));
    const step = Math.max(1, Math.ceil(max / 4));
    const top = step * 4;
    const innerW = W - padL; const innerH = H - padB - padT;
    const bw = innerW / daily.length;
    const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Boxers taken off per day' });
    for (let i = 0; i <= 4; i++) {
      const y = padT + innerH - (innerH * i) / 4;
      g.append(svg('line', { class: 'grid-line', x1: padL, x2: W, y1: y, y2: y }));
      const t = svg('text', { x: padL - 6, y: y + 4, 'text-anchor': 'end' }); t.textContent = String(step * i); g.append(t);
    }
    const tip = h('div', { class: 'tip' });
    const wrap = h('div', { class: 'chart' }, g, tip);
    const every = Math.ceil(daily.length / 8);
    daily.forEach((d, i) => {
      const x = padL + i * bw;
      const bh = (innerH * d.off) / top;
      const w = Math.max(2, bw - 2);
      if (d.off > 0) {
        const r = Math.min(4, w / 2, bh);
        const y = padT + innerH - bh;
        // rounded top, square at the baseline
        const p = `M${x + 1},${padT + innerH} V${y + r} Q${x + 1},${y} ${x + 1 + r},${y} H${x + 1 + w - r} Q${x + 1 + w},${y} ${x + 1 + w},${y + r} V${padT + innerH} Z`;
        g.append(svg('path', { class: 'bar', d: p, style: `animation-delay:${i * 12}ms` }));
      }
      const hit = svg('rect', { x, y: padT, width: bw, height: innerH, fill: 'transparent' });
      hit.addEventListener('mouseenter', () => {
        tip.replaceChildren(h('b', {}, fmtDay(d.date)), h('br'), `${d.off} taken off`, d.back ? ` · ${d.back} put back` : '');
        tip.style.top = `${((padT + innerH - bh) / H) * 100}%`;
        tip.classList.add('on');
        // keep the tooltip inside the card
        const cw = wrap.clientWidth; const tw = tip.offsetWidth; const cx = ((x + bw / 2) / W) * cw;
        tip.style.left = `${Math.min(cw - tw / 2, Math.max(tw / 2, cx))}px`;
        g.querySelectorAll('.bar').forEach((b) => b.classList.add('dim'));
      });
      hit.addEventListener('mouseleave', () => { tip.classList.remove('on'); g.querySelectorAll('.bar').forEach((b) => b.classList.remove('dim')); });
      g.append(hit);
      const last = i === daily.length - 1;
      if (last || (i % every === 0 && daily.length - 1 - i >= every / 2)) { // never crowd the last label
        const t = svg('text', { x: x + bw / 2, y: H - 6, 'text-anchor': 'middle' }); t.textContent = fmtDay(d.date); g.append(t);
      }
    });
    return wrap;
  }

  function dailyTable(daily) {
    return h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Day'), h('th', {}, 'Taken off'), h('th', {}, 'Put back'))),
      h('tbody', {}, daily.slice().reverse().filter((d) => d.off || d.back).map((d) => h('tr', {}, h('td', { class: 'when' }, fmtDay(d.date)), h('td', {}, String(d.off)), h('td', {}, String(d.back))))));
  }

  function renderOverview() {
    const o = state.overview;
    const segs = h('div', { class: 'seg', role: 'group', 'aria-label': 'Period' }, [7, 30, 90].map((d) => h('button', { 'aria-pressed': String(state.days === d), onclick: () => { state.days = d; loadOverview(); } }, `${d} days`)));
    if (!o) { $('#panel').replaceChildren(h('div', { class: 'skel', style: 'height:320px' })); return; }
    const head = h('div', { class: 'row', style: 'justify-content:space-between;margin-bottom:12px' },
      h('div', { class: 'sub', style: 'color:var(--ink-3);font-size:13px' }, o.first_record ? `Counting from ${fmtWhen(o.first_record)}` : 'Numbers appear after the first pack order'), segs);
    const max = Math.max(1, ...o.top_boxers.map((b) => b.n));
    const totalSize = o.sizes.reduce((a, b) => a + b.n, 0);
    $('#panel').replaceChildren(h('div', { class: 'panel' },
      head,
      h('div', { class: 'stats' },
        stat('Pack orders', o.pack_orders, `last ${o.days} days`),
        stat('Boxers taken off', o.boxers_off),
        stat('Put back', o.boxers_back, 'cancellations and refunds'),
        stat('Net off stock', o.net),
      ),
      h('div', { class: 'two', style: 'margin-top:14px' },
        h('div', { class: 'card' },
          h('div', { class: 'row', style: 'justify-content:space-between;margin-bottom:6px' }, h('h2', { style: 'margin:0' }, 'Boxers taken off per day'),
            h('button', { class: 'linkbtn', onclick: () => { state.tableView = !state.tableView; renderOverview(); } }, state.tableView ? 'Show chart' : 'Show as table')),
          o.boxers_off || o.boxers_back ? (state.tableView ? dailyTable(o.daily) : columns(o.daily)) : h('div', { class: 'empty' }, h('b', {}, 'Nothing yet'), 'Pack orders will show here.'),
        ),
        h('div', { class: 'card' },
          h('h2', {}, 'Most picked in packs'),
          o.top_boxers.length ? h('div', { class: 'hbar' }, o.top_boxers.map((b) => [
            h('div', { class: 'name', title: b.label }, b.label), h('div', { class: 'n' }, String(b.n)),
            h('div', { class: 'track' }, h('div', { class: 'fill', style: `width:${(b.n / max) * 100}%` })),
          ])) : h('div', { class: 'empty' }, 'No boxers yet'),
          totalSize ? h('div', { style: 'margin-top:10px' }, h('h3', {}, 'By size'),
            h('div', { class: 'share' }, o.sizes.map((s) => h('div', { style: `flex:${s.n}`, title: `${s.size}: ${s.n}` }, s.size))),
            h('div', { class: 'facts' }, o.sizes.map((s) => h('span', {}, `${s.size} `, h('b', {}, `${Math.round((s.n / totalSize) * 100)}%`), ` (${s.n})`)))) : null,
        ),
      ),
    ));
  }

  function renderLook() {
    const list = state.status.needs_a_look;
    if (!list.length) {
      $('#panel').replaceChildren(h('div', { class: 'card panel' }, h('div', { class: 'empty' }, h('b', {}, 'All clear'), 'Every pack order was handled. Orders that need a person show up here and get the tag pack-stock-check in Shopify.')));
      return;
    }
    $('#panel').replaceChildren(h('div', { class: 'card panel' },
      h('h2', {}, 'Orders that need a look'),
      h('p', { class: 'help', style: 'color:var(--ink-3);margin:-4px 0 14px' }, 'For these orders the helper changed nothing, so stock is never guessed.'),
      list.map((f) => {
        const isCheck = f.kind === 'check';
        const buttons = isCheck
          ? [h('button', { class: 'btn primary', onclick: () => act('/api/resolve', { orderId: f.order_id, applied: true }, 'Marked as done') }, 'Stock did change'),
             h('button', { class: 'btn', onclick: () => act('/api/resolve', { orderId: f.order_id, applied: false }, 'Marked as not done') }, "Stock didn't change")]
          : [h('button', { class: 'btn primary', onclick: () => act('/api/retry', { orderId: f.order_id }, 'Checked again') }, 'Try again'),
             h('button', { class: 'btn', onclick: (ev) => ask(ev.currentTarget.parentElement, 'Only if you already fixed this order\'s stock in Shopify. The helper will leave the whole order alone from now on, including other packs in it and later cancellations.', 'Yes, I fixed it', () => act('/api/dismiss', { orderId: f.order_id }, 'Done')) }, 'I fixed it by hand')];
        return h('div', { class: 'look' },
          h('div', { class: 'row', style: 'justify-content:space-between' }, h('b', {}, orderLink(f.order_id, f.name)), h('span', { class: 'tag warn' }, isCheck ? 'Check in Shopify' : 'Not handled')),
          isCheck
            ? h('div', { class: 'why' }, f.note, h('div', { class: 'chips', style: 'margin-top:8px' }, (f.entries || []).map((e) => h('span', { class: 'chip' }, `${e.label} ${e.delta > 0 ? '+' : ''}${e.delta}`))))
            : h('ul', { class: 'why' }, (f.problems || []).map((p) => h('li', {}, p.text))),
          h('div', { class: 'row' }, buttons),
        );
      }),
    ));
  }

  const ACTION = { sent: ['Stock changed', 'sent'], preview: ['Preview', ''], refused: ['Refused by Shopify', 'warn'], check: ['Needs a check', 'warn'], resolved: ['Checked by a person', ''], dismissed: ['Fixed by hand', ''], retry: ['Will retry', ''], settings: ['Settings', ''] };
  function renderHistory() {
    const log = state.status.log;
    if (!log.length) { $('#panel').replaceChildren(h('div', { class: 'card panel' }, h('div', { class: 'empty' }, h('b', {}, 'No activity yet'), 'Every stock change will be listed here.'))); return; }
    $('#panel').replaceChildren(h('div', { class: 'card panel', style: 'padding:6px 8px' },
      h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'When'), h('th', {}, 'Order'), h('th', {}, 'What'), h('th', { class: 'hide-sm' }, 'Details'))),
        h('tbody', {}, log.map((x) => {
          const [label, cls] = ACTION[x.action] || [x.action, ''];
          return h('tr', {},
            h('td', { class: 'when' }, fmtWhen(x.at)),
            h('td', {}, x.order ? orderLink(x.orderId, x.order) : '—'),
            h('td', {}, h('span', { class: `tag ${cls}` }, label)),
            h('td', { class: 'hide-sm' },
              x.changes?.length ? h('div', { class: 'chips' }, x.changes.map((c) => h('span', { class: `chip ${/ -\d+$/.test(c) ? 'neg' : ''}` }, c))) : null,
              x.note ? h('div', { style: 'color:var(--ink-3);font-size:12px;margin-top:4px' }, x.note) : null),
          );
        })))));
  }

  function renderSettings() {
    const c = state.status.config;
    const beforeLive = c.mode === 'preview' || c.pausedFrom === 'preview';
    const src = (k) => h('div', { class: 'src' }, c.source[k] === 'screen' ? 'Set on this screen' : 'From the setup file');
    const choice = (name, value, current, title, help, onpick) => h('label', { class: `choice ${current === value ? 'on' : ''}` },
      h('input', { type: 'radio', name, value, checked: current === value, onchange: onpick }), h('span', {}, h('b', {}, title), h('small', {}, help)));
    const startInput = h('input', { type: 'datetime-local', value: c.start ? isoToCairoInput(c.start) : '' });
    const confirmBox = h('label', { class: 'row', style: 'display:none;font-size:13px' }, h('input', { type: 'checkbox' }), 'Yes, also handle orders between the new and the old start');
    $('#panel').replaceChildren(h('div', { class: 'card panel' },
      h('div', { class: 'field' },
        h('div', { class: 'label' }, 'Mode'),
        choice('mode', 'live', c.mode, 'Live', 'Pack boxers come off Shopify stock, and go back on cancellations and refunds.', (ev) => {
          if (!beforeLive) return setMode('live', 'Live');
          render(); // keep the old choice selected until confirmed
          ask($('#mode-ask'), 'Go live? From now on pack boxers come off Shopify stock. The start moves to now, so preview orders are never taken off.', 'Yes, go live', () => setMode('live', 'Live'));
          void ev;
        }),
        beforeLive ? choice('mode', 'preview', c.mode, 'Preview', 'Only shows what it would do (in History). Stock is not changed.', () => setMode('preview', 'Preview on')) : null,
        choice('mode', 'paused', c.mode, 'Paused', 'Nothing is changed. Orders wait in line and are handled when you switch back.', () => setMode('paused', 'Paused')),
        h('div', { class: 'row', id: 'mode-ask' }),
        beforeLive ? null : h('div', { class: 'src' }, 'Preview is only for before going live. To stop for a while, use Paused.'),
        src('mode'),
      ),
      h('div', { class: 'field' },
        h('div', { class: 'label' }, 'Start'),
        h('div', { class: 'help' }, 'Only orders placed from this moment (Cairo time) are handled. Earlier orders are never touched.'),
        h('div', { class: 'row' }, startInput, h('button', { class: 'btn', onclick: async () => {
          if (!startInput.value) return;
          try {
            await api('/api/settings', { method: 'PUT', body: JSON.stringify({ start_at: cairoInputToIso(startInput.value), confirm_earlier: confirmBox.querySelector('input').checked }) });
            toast('Start saved'); await loadStatus(); renderSettings();
          } catch (e) { if (e.status === 409) confirmBox.style.display = 'flex'; showError(e.message); }
        } }, 'Save start')),
        confirmBox,
        src('start'),
      ),
      h('div', { class: 'field' },
        h('div', { class: 'label' }, 'Refunds'),
        choice('refund', 'flag', c.refundMode, 'Only when "Restock items" is ticked', 'A refunded pack puts its boxers back only if the refund was marked restocked in Shopify.', () => setRefund('flag')),
        choice('refund', 'always', c.refundMode, 'Every refund', 'Every refunded pack puts its boxers back. Lower a damaged boxer\'s stock by hand.', () => setRefund('always')),
        h('div', { class: 'help' }, 'A change applies to refunds made from now on. Earlier refunds keep the rule they were handled with.'),
        src('refund'),
      ),
      h('div', { class: 'field' },
        h('div', { class: 'label' }, 'Stock location'),
        h('div', {}, state.status.location_name || c.location || '—'),
        h('div', { class: 'src' }, 'Set in the setup file. Changing it would make stock drift, so it is not changed here.'),
      ),
    ));
  }

  // No browser pop-ups (the Shopify admin frame may block them): messages and confirmations live on the page.
  function showError(msg) {
    $('#msg').replaceChildren(h('div', { class: 'note strong', role: 'alert', style: 'margin-bottom:14px;display:flex;gap:12px;justify-content:space-between;align-items:center' },
      h('span', {}, msg), h('button', { class: 'linkbtn', style: 'color:inherit', onclick: () => $('#msg').replaceChildren() }, 'Close')));
  }
  const clearError = () => $('#msg').replaceChildren();
  /** Swap a row of buttons for "question  [Yes]  [Cancel]" until answered. */
  function ask(row, question, yesLabel, onYes) {
    const keep = [...row.childNodes];
    const restore = () => row.replaceChildren(...keep);
    row.replaceChildren(
      h('span', { style: 'flex:1 1 260px;font-size:13px' }, question),
      h('button', { class: 'btn primary', onclick: async () => { restore(); await onYes(); } }, yesLabel),
      h('button', { class: 'btn', onclick: restore }, 'Cancel'),
    );
  }

  async function setMode(mode, msg) {
    if (mode === state.status.config.mode) return;
    try { await api('/api/settings', { method: 'PUT', body: JSON.stringify({ mode }) }); clearError(); toast(msg); await loadStatus(); render(); }
    catch (e) { showError(e.message); render(); }
  }
  async function setRefund(refund_mode) {
    try { await api('/api/settings', { method: 'PUT', body: JSON.stringify({ refund_mode }) }); clearError(); toast('Refund rule saved'); await loadStatus(); render(); }
    catch (e) { showError(e.message); render(); }
  }
  async function act(path, body, msg) {
    try { await api(path, { method: 'POST', body: JSON.stringify(body) }); clearError(); toast(msg); await loadStatus(); render(); }
    catch (e) { showError(e.message); }
  }
  async function runNow() {
    try { const r = await api('/api/run', { method: 'POST' }); clearError(); toast(r.skipped ? `Skipped: ${r.skipped}` : `Checked ${r.queued || 0} recent orders`); await Promise.all([loadStatus(), loadOverview(false)]); render(); }
    catch (e) { showError(e.message); }
  }

  function render() {
    if (!state.status) return;
    renderStatus();
    document.querySelectorAll('.tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === state.tab)));
    moveGlider();
    ({ overview: renderOverview, look: renderLook, history: renderHistory, settings: renderSettings })[state.tab]();
  }
  function moveGlider() {
    const on = document.querySelector('.tab[aria-selected="true"]'); const g = $('.glider');
    if (on && g) { g.style.left = `${on.offsetLeft}px`; g.style.width = `${on.offsetWidth}px`; }
  }

  async function loadStatus() { state.status = await api('/api/status'); }
  async function loadOverview(draw = true) {
    if (draw) { state.overview = null; if (state.tab === 'overview') renderOverview(); }
    state.overview = await api(`/api/overview?days=${state.days}`);
    if (draw && state.tab === 'overview') renderOverview();
  }

  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => { state.tab = t.dataset.tab; render(); }));
  window.addEventListener('resize', moveGlider);

  async function start() {
    if (!window.shopify?.idToken) {
      $('#status').replaceChildren(h('div', { class: 'card' }, h('div', { class: 'empty' }, h('b', {}, 'Open this from Shopify'), 'In the Shopify admin, go to Apps → IVY pack stock.')));
      $('#panel').replaceChildren(); $('.tabs').style.display = 'none';
      return;
    }
    try {
      await Promise.all([loadStatus(), loadOverview(false)]);
      render();
      setInterval(async () => { try { await loadStatus(); if (state.tab !== 'settings') render(); else renderStatus(); } catch {} }, 30000);
    } catch (e) {
      $('#status').replaceChildren(h('div', { class: 'card' }, h('div', { class: 'empty' }, h('b', {}, 'Could not load'), e.message)));
    }
  }
  start();
}

export function appHtml(env) {
  const store = String(env.SHOP || '').replace(/\.myshopify\.com$/, '');
  const cfg = JSON.stringify({ shop: env.SHOP || '', store }).replace(/</g, '\\u003c');
  const apiKey = String(env.SHOPIFY_CLIENT_ID || '').replace(/[^A-Za-z0-9_-]/g, '');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="shopify-api-key" content="${apiKey}">
<script src="https://cdn.shopify.com/shopifycloud/app-bridge.js"></script>
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>IVY pack stock</title>
<style>${CSS}</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <img src="${LOGO}" alt="IVY">
    <div class="sub">Pack stock · Build Your Own packs</div>
  </header>
  <div id="status"><div class="skel" style="height:86px"></div></div>
  <div class="tabs" role="tablist">
    <span class="glider" aria-hidden="true"></span>
    <button class="tab" role="tab" data-tab="overview" aria-selected="true">Overview</button>
    <button class="tab" role="tab" data-tab="look">Needs a look<span id="look-count" class="count zero">0</span></button>
    <button class="tab" role="tab" data-tab="history">History</button>
    <button class="tab" role="tab" data-tab="settings">Settings</button>
  </div>
  <div id="msg"></div>
  <div id="panel"><div class="skel" style="height:320px"></div></div>
</div>
<div id="toast" class="toast" role="status" aria-live="polite"></div>
<script>var __name = function (f) { return f; }; /* the Workers build wraps functions in __name(); keep them as they are */
(${client.toString()})(${cfg});</script>
</body>
</html>`;
}
