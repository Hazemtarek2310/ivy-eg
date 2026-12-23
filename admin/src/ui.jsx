// Shared UI components. Pages compose these; no page defines its own buttons, modals or tables.
import { createContext, useContext, useEffect, useRef, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { presetRange, money } from './lib.js';
import { Sparkline } from './charts.jsx';

// ---------- Icons (inline SVG, 24 grid, stroke) ----------
const P = {
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z',
  orders: 'M6 2h12l1 5H5zM5 7h14v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1zM9 11h6',
  box: 'M21 8 12 3 3 8v8l9 5 9-5zM3 8l9 5 9-5M12 13v8',
  receipt: 'M6 2h12v20l-3-2-3 2-3-2-3 2zM9 7h6M9 11h6M9 15h4',
  users: 'M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 10a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM22 19v-1a4 4 0 0 0-3-3.9M16 3.1a3.5 3.5 0 0 1 0 6.8',
  wallet: 'M3 7a2 2 0 0 1 2-2h14v4M3 7v11a2 2 0 0 0 2 2h16V9H5a2 2 0 0 1-2-2zM17 14.5h.01',
  truck: 'M2 5h12v11H2zM14 9h4l3 3v4h-7M6.5 19.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM17.5 19.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z',
  megaphone: 'M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1zM15 8.5a5 5 0 0 1 0 7M18 5.5a9 9 0 0 1 0 13',
  chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  person: 'M20 21v-1a5 5 0 0 0-5-5H9a5 5 0 0 0-5 5v1M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  factory: 'M2 21V10l6 4V10l6 4V6l8 4v11zM6 17h2M11 17h2M16 17h2',
  calendar: 'M3 6a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM3 10h18M8 3v4M16 3v4',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  log: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  plus: 'M12 5v14M5 12h14',
  x: 'M18 6 6 18M6 6l12 12',
  menu: 'M3 6h18M3 12h18M3 18h18',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3',
  download: 'M12 3v12M7 10l5 5 5-5M5 21h14',
  upload: 'M12 21V9M7 14l5-5 5 5M5 3h14',
  check: 'M20 6 9 17l-5-5',
  alert: 'M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 16v-4M12 8h.01',
  trash: 'M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6',
  edit: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
  link: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7',
  refresh: 'M21 12a9 9 0 1 1-2.6-6.4L21 8M21 3v5h-5',
  paperclip: 'M21.4 11.1 12.2 20.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5',
  swap: 'M7 16V4M3 8l4-4 4 4M17 8v12M21 16l-4 4-4-4',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
  sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4',
  moon: 'M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
  print: 'M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v8H6z',
  chat: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z',
};
export function Icon({ name, size, ...rest }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={size ? { width: size, height: size } : undefined} {...rest}>
      <path d={P[name] || P.info} />
    </svg>
  );
}

// ---------- Toasts ----------
const ToastCtx = createContext(() => {});
export function ToastProvider({ children }) {
  const [list, setList] = useState([]);
  const push = useCallback((text, kind = 'ok') => {
    const id = Math.random();
    setList((l) => [...l, { id, text, kind }]);
    setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), kind === 'bad' ? 6000 : 3200);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">{list.map((t) => <div key={t.id} className={`toast ${t.kind === 'bad' ? 'bad' : ''}`}>{t.text}</div>)}</div>
    </ToastCtx.Provider>
  );
}
/** const toast = useToast(); toast('Saved'); toast(err.message, 'bad'); */
export const useToast = () => useContext(ToastCtx);

// ---------- Session (current user & permissions) ----------
export const SessionCtx = createContext({ user: null, permissions: [], can: () => false, refresh: () => {} });
export const useSession = () => useContext(SessionCtx);

// ---------- Layout ----------
export function Card({ title, sub, actions, children, className = '', flush = false }) {
  return (
    <section className={`card ${flush ? 'flush' : ''} ${className}`}>
      {(title || actions) && <div className="card-h">{title && <h2>{title}</h2>}{sub && <span className="sub">{sub}</span>}<span className="spacer" />{actions}</div>}
      {children}
    </section>
  );
}

/** tone: 'good' (green) or 'bad' (red) colours the number; toneOf(x) picks it from a profit/loss amount. */
export const toneOf = (x) => (x == null || !Number.isFinite(x) || x === 0 ? undefined : x > 0 ? 'good' : 'bad');
export function Stat({ label, value, delta, deltaGoodWhen = 'up', foot, title, spark, tone }) {
  let cls = 'flat', txt = null;
  if (delta != null && Number.isFinite(delta)) {
    const up = delta > 0.0005, down = delta < -0.0005;
    const good = deltaGoodWhen === 'up' ? up : down;
    cls = !up && !down ? 'flat' : good ? 'up' : 'down';
    txt = `${up ? '▲' : down ? '▼' : ''} ${Math.abs(delta * 100).toFixed(Math.abs(delta) < 0.1 ? 1 : 0)}%`;
  }
  return (
    <div className="card stat" title={title}>
      <span className="label">{label}</span>
      <span className={`value${tone ? ` ${tone}` : ''}`} key={String(value)}>{value}</span>
      {spark && spark.length > 1 && <Sparkline values={spark} label={`${label} trend`} />}
      <span className="foot">{txt && <span className={`delta ${cls}`}>{txt}</span>}{foot}</span>
    </div>
  );
}

export function Btn({ kind = '', size = '', icon, children, ...rest }) {
  return <button type="button" className={`btn ${kind} ${size} ${!children ? 'icon' : ''}`} {...rest}>{icon && <Icon name={icon} />}{children}</button>;
}

export function Badge({ tone = '', children, title }) { return <span className={`badge ${tone}`} title={title}>{children}</span>; }

export function Banner({ tone = 'info', children, icon }) {
  return <div className={`banner ${tone}`} role={tone === 'bad' ? 'alert' : undefined}><Icon name={icon || (tone === 'info' ? 'info' : 'alert')} /><div>{children}</div></div>;
}

export function Empty({ title = 'Nothing here yet', children, action }) {
  return <div className="empty"><h3>{title}</h3>{children && <p>{children}</p>}{action}</div>;
}
export function Loading({ rows = 4 }) {
  return <div style={{ display: 'grid', gap: 10 }} aria-busy="true" aria-label="Loading">{Array.from({ length: rows }, (_, i) => <div key={i} className="skeleton" style={{ height: 18, width: `${90 - i * 12}%` }} />)}</div>;
}
export function ErrorBox({ error, onRetry }) {
  if (!error) return null;
  return <Banner tone="bad">{error.message} {onRetry && <button className="btn sm" onClick={onRetry} style={{ marginLeft: 8 }}>Try again</button>}</Banner>;
}

// ---------- Forms ----------
export function Field({ label, hint, children, full }) {
  return <label className={`field ${full ? 'full' : ''}`}><span>{label}</span>{children}{hint && <span className="hint">{hint}</span>}</label>;
}
export const Input = (props) => <input className="input" {...props} />;
export const Textarea = (props) => <textarea className="input" {...props} />;
export function Select({ options, placeholder, ...rest }) {
  return (
    <select className="input" {...rest}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map((o) => (typeof o === 'object' ? <option key={o.value} value={o.value}>{o.label}</option> : <option key={o} value={o}>{o}</option>))}
    </select>
  );
}
/** Money input in EGP. value/onChange work with EGP strings, e.g. "1,250.50". */
export function MoneyInput(props) { return <input className="input num" inputMode="decimal" placeholder="0" autoComplete="off" {...props} />; }

export function Seg({ value, onChange, options, label }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((o) => <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}>{o.label}</button>)}
    </div>
  );
}

/** Tabs with a sliding indicator (transitions.dev "Tabs sliding"): the pill follows the active tab. */
export function Tabs({ value, onChange, tabs }) {
  const ref = useRef(null);
  const pill = useRef(null);
  const first = useRef(true);
  useEffect(() => {
    const place = (animate) => {
      const el = ref.current?.querySelector('[aria-selected="true"]');
      const p = pill.current; if (!el || !p) return;
      if (!animate) p.style.transition = 'none';
      p.style.width = `${el.offsetWidth}px`;
      p.style.transform = `translateX(${el.offsetLeft}px)`;
      if (!animate) { void p.offsetWidth; p.style.transition = ''; }
      // On a phone the tab row scrolls: keep the open tab in view.
      const row = ref.current;
      if (row && row.scrollWidth > row.clientWidth) {
        const left = el.offsetLeft - 16, right = el.offsetLeft + el.offsetWidth + 16;
        if (left < row.scrollLeft || right > row.scrollLeft + row.clientWidth) row.scrollTo({ left: Math.max(0, left), behavior: animate ? 'smooth' : 'auto' });
      }
      row?.classList.toggle('more-right', row.scrollLeft + row.clientWidth < row.scrollWidth - 2);
      row?.classList.toggle('more-left', row.scrollLeft > 2);
    };
    place(!first.current); first.current = false;
    const on = () => place(false);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, [value, tabs.length]);
  const onScroll = (e) => { const r = e.currentTarget; r.classList.toggle('more-right', r.scrollLeft + r.clientWidth < r.scrollWidth - 2); r.classList.toggle('more-left', r.scrollLeft > 2); };
  return (
    <div className="tabs-wrap">
      <div className="tabs" role="tablist" ref={ref} onScroll={onScroll}>
        {tabs.map((t) => <button key={t.value} role="tab" aria-selected={value === t.value} onClick={() => onChange(t.value)}>{t.label}</button>)}
        <span className="tabs-pill" ref={pill} aria-hidden="true" />
      </div>
    </div>
  );
}

// ---------- Date range picker ----------
const PRESETS = [['today', 'Today'], ['7d', '7 days'], ['30d', '30 days'], ['month', 'This month'], ['lastmonth', 'Last month'], ['90d', '90 days'], ['year', 'This year']];
/** value: { preset, from, to }. Presets resolve on every render, so "This month" stays current. */
export function RangePicker({ value, onChange }) {
  const r = value.preset === 'custom' ? value : { ...value, ...presetRange(value.preset) };
  return (
    <div className="row" style={{ gap: 8 }}>
      <select className="input sm" style={{ width: 'auto' }} value={value.preset} onChange={(e) => onChange(e.target.value === 'custom' ? { preset: 'custom', ...r } : { preset: e.target.value })} aria-label="Date range">
        {PRESETS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        <option value="custom">Custom…</option>
      </select>
      {value.preset === 'custom' && (
        <>
          <input type="date" className="input sm" style={{ width: 'auto' }} value={r.from} max={r.to} onChange={(e) => onChange({ ...r, preset: 'custom', from: e.target.value })} aria-label="From" />
          <span className="faint">to</span>
          <input type="date" className="input sm" style={{ width: 'auto' }} value={r.to} min={r.from} onChange={(e) => onChange({ ...r, preset: 'custom', to: e.target.value })} aria-label="To" />
        </>
      )}
    </div>
  );
}
export const resolveRange = (value) => (value.preset === 'custom' ? { from: value.from, to: value.to } : presetRange(value.preset));

// ---------- Modal ----------
export function Modal({ title, onClose, children, footer, wide }) {
  const ref = useRef(null);
  useEffect(() => {
    const prev = document.activeElement;
    const el = ref.current;
    el?.querySelector('input, select, textarea, button:not(.modal-x)')?.focus();
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'Tab' && el) {
        const f = [...el.querySelectorAll('button, input, select, textarea, a[href]')].filter((x) => !x.disabled);
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); prev?.focus?.(); };
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div className="modal-h"><h2>{title}</h2><button className="btn ghost icon modal-x" onClick={onClose} aria-label="Close"><Icon name="x" /></button></div>
        <div className="modal-b">{children}</div>
        {footer && <div className="modal-f">{footer}</div>}
      </div>
    </div>
  );
}

/** Ask before destructive actions. const ok = await confirm('Delete?') */
const ConfirmCtx = createContext(async () => false);
export function ConfirmProvider({ children }) {
  const [q, setQ] = useState(null);
  const ask = useCallback((text, { confirmLabel = 'Delete', tone = 'danger' } = {}) => new Promise((resolve) => setQ({ text, confirmLabel, tone, resolve })), []);
  const done = (v) => { q.resolve(v); setQ(null); };
  return (
    <ConfirmCtx.Provider value={ask}>
      {children}
      {q && (
        <Modal title="Are you sure?" onClose={() => done(false)} footer={<><Btn onClick={() => done(false)}>Cancel</Btn><Btn kind={q.tone === 'danger' ? 'primary' : 'primary'} onClick={() => done(true)}>{q.confirmLabel}</Btn></>}>
          <p style={{ margin: 0 }}>{q.text}</p>
        </Modal>
      )}
    </ConfirmCtx.Provider>
  );
}
export const useConfirm = () => useContext(ConfirmCtx);

// ---------- Table ----------
/**
 * columns: [{ key, label, render?(row), align?: 'r', sort?: (row)=>value, width? }]
 * Click a header to sort. footer: optional array of cells.
 */
// Column name shown next to each value when a table is stacked on a phone (labels can be elements).
const labelText = (c) => (typeof c.label === 'string' ? c.label : c.mobileLabel || '');

/** True on phone-width screens (matches the stacked-table breakpoint in styles.css). */
export function useIsPhone() {
  const q = '(max-width: 640px)';
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setPhone(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return phone;
}
const PHONE_PAGE = 30; // rows shown at a time on a phone, where every row is a tall card

export function Table({ columns, rows, onRowClick, empty = 'Nothing to show', footer, rowKey = (r) => r.id, initialSort }) {
  const [sort, setSort] = useState(initialSort || null);
  const phone = useIsPhone();
  const [shown, setShown] = useState(PHONE_PAGE);
  const sorted = (() => {
    if (!sort) return rows;
    const col = columns.find((c) => c.key === sort.key);
    if (!col) return rows;
    const val = col.sort || ((r) => r[col.key]);
    return [...rows].sort((a, b) => { const x = val(a), y = val(b); const c = x == null ? 1 : y == null ? -1 : x < y ? -1 : x > y ? 1 : 0; return sort.dir === 'asc' ? c : -c; });
  })();
  if (!rows.length) return <Empty title={empty} />;
  return (
    <div className="table-wrap">
      <table className="t stack">
        <thead><tr>{columns.map((c) => (
          <th key={c.key} className={c.align === 'r' ? 'r' : ''} style={{ width: c.width }} aria-sort={sort?.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
            {c.nosort ? c.label : <button type="button" className="btn ghost sm" style={{ padding: 0, height: 'auto', font: 'inherit', color: 'inherit' }} onClick={() => setSort((s) => ({ key: c.key, dir: s?.key === c.key && s.dir === 'desc' ? 'asc' : 'desc' }))}>
              {c.label}{sort?.key === c.key ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}</button>}
          </th>))}</tr></thead>
        <tbody>{(phone ? sorted.slice(0, shown) : sorted).map((r) => (
          <tr key={rowKey(r)} className={onRowClick ? 'clickable' : ''} onClick={onRowClick ? () => onRowClick(r) : undefined} tabIndex={onRowClick ? 0 : undefined} onKeyDown={onRowClick ? (e) => { if (e.key === 'Enter') onRowClick(r); } : undefined}>
            {columns.map((c) => <td key={c.key} data-label={labelText(c)} className={c.align === 'r' ? 'r num' : ''}>{c.render ? c.render(r) : r[c.key] ?? '—'}</td>)}
          </tr>))}</tbody>
        {footer && <tfoot><tr>{footer.map((f, i) => <td key={i} data-label={columns[i] ? labelText(columns[i]) : ''} className={columns[i]?.align === 'r' ? 'r num' : ''}>{f}</td>)}</tr></tfoot>}
      </table>
      {phone && sorted.length > shown && (
        <div className="row" style={{ justifyContent: 'center', padding: '12px 0 4px' }}>
          <button type="button" className="btn" onClick={() => setShown((n) => n + PHONE_PAGE)}>
            Show {Math.min(PHONE_PAGE, sorted.length - shown)} more <span className="faint">({sorted.length - shown} left)</span>
          </button>
        </div>
      )}
    </div>
  );
}

export const Money = ({ v, sign, cents, tone }) => <span className={`num ${tone && v ? (v > 0 ? 'good' : v < 0 ? 'bad' : '') : ''}`}>{money(v, { sign, cents })}</span>;

/** Page header actions: rendered into the top bar slot with a portal. */
export function PageActions({ children }) {
  const [el, setEl] = useState(null);
  useEffect(() => { setEl(document.getElementById("topbar-actions")); }, []);
  return el ? createPortal(children, el) : null;
}

// ---------- Printable sheets (PDF exports) ----------
// <Sheet> is an A4 page with the IVY logo at the top right: shown as a preview on screen, printed as it looks.
// usePrint() returns [print, portal]: print('IVY statement - Sara - Oct 2026') opens the browser's print dialog
// (choose "Save as PDF"); render {portal} next to the sheet. Only the sheet is printed, never the dashboard around it.
export function Sheet({ title, sub, meta, children }) {
  return (
    <article className="sheet">
      <header className="sheet-h">
        <div>
          <h1>{title}</h1>
          {sub && <p className="sheet-sub">{sub}</p>}
        </div>
        <img className="sheet-logo" src="/ivy-logo-black.png" alt="IVY" />
      </header>
      {meta && <dl className="sheet-meta">{meta.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
      {children}
      <footer className="sheet-f">IVY · ivy-wear.com · Made on {new Date().toLocaleDateString('en-GB', { timeZone: 'Africa/Cairo', day: 'numeric', month: 'short', year: 'numeric' })}</footer>
    </article>
  );
}
export function usePrint(sheet) {
  const [on, setOn] = useState(null); // the file name while printing
  useEffect(() => {
    if (!on) return undefined;
    const title = document.title;
    document.title = on; // browsers use the page title as the PDF file name
    document.body.classList.add('printing');
    const done = () => { document.body.classList.remove('printing'); document.title = title; setOn(null); };
    window.addEventListener('afterprint', done, { once: true });
    const t = setTimeout(() => window.print(), 60); // let the portal render first
    return () => { clearTimeout(t); window.removeEventListener('afterprint', done); document.body.classList.remove('printing'); document.title = title; };
  }, [on]);
  const print = useCallback((name) => setOn(String(name || 'IVY').replace(/[\\/:*?"<>|]+/g, '-')), []);
  return [print, on ? createPortal(<div className="print-root">{sheet}</div>, document.body) : null];
}
