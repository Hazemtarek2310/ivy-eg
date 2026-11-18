// Charts. Rules (from the dataviz method): one y-axis only, categorical colours in fixed order
// (series-1, series-2, ...), thin marks, recessive grid, a legend for 2+ series, a hover layer on
// every chart, and a table view so colour is never the only way to read a value.
import { useMemo, useRef, useState, useLayoutEffect } from 'react';
import { fmtDay, moneyShort, money } from './lib.js';

function useWidth() {
  const ref = useRef(null);
  const [w, setW] = useState(600);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

// Secondary encoding for a monochrome palette: every line after the first gets its own dash pattern.
const DASH = [null, '6 4', '2 3', '10 3 2 3', '1 5', '8 6', '3 6', '12 4'];

function niceMax(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/**
 * Time series on ONE axis. series: [{ key, label, values: number[] (aligned with dates), type: 'line'|'bar' }]
 * format: value formatter for axis/tooltip (default money).
 */
export function TimeChart({ dates, series, height = 240, format = money, axisFormat = moneyShort, label }) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState(null);
  const [asTable, setAsTable] = useState(false);
  const m = { t: 10, r: 12, b: 26, l: 46 };
  const iw = width - m.l - m.r, ih = height - m.t - m.b;
  const all = series.flatMap((s) => s.values);
  const max = niceMax(Math.max(0, ...all));
  const n = dates.length;
  const x = (i) => m.l + (n <= 1 ? iw / 2 : (i * iw) / (n - 1));
  const bw = Math.max(2, Math.min(18, (iw / Math.max(1, n)) * 0.7));
  const xb = (i) => m.l + ((i + 0.5) * iw) / Math.max(1, n);
  const hasBar = series.some((s) => s.type === 'bar');
  const px = (i) => (hasBar ? xb(i) : x(i));
  const y = (v) => m.t + ih - (v / max) * ih;
  const ticks = [0, max / 2, max];
  const labelEvery = Math.ceil(n / Math.max(2, Math.floor(iw / 70)));
  const color = (i) => `var(--series-${i + 1})`;

  const onMove = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - r.left;
    const i = hasBar ? Math.floor(((mx - m.l) / iw) * n) : Math.round(((mx - m.l) / iw) * (n - 1));
    setHover(i >= 0 && i < n ? i : null);
  };

  if (asTable) {
    return (
      <div>
        <div className="row end no-print"><button className="btn ghost sm" onClick={() => setAsTable(false)}>Show chart</button></div>
        <div className="table-wrap" style={{ maxHeight: height + 40, overflowY: 'auto' }}>
          <table className="t"><thead><tr><th>Date</th>{series.map((s) => <th key={s.key} className="r">{s.label}</th>)}</tr></thead>
            <tbody>{dates.map((d, i) => <tr key={d}><td>{fmtDay(d)}</td>{series.map((s) => <td key={s.key} className="r num">{format(s.values[i])}</td>)}</tr>)}</tbody></table>
        </div>
      </div>
    );
  }
  return (
    <div>
      <div className="row between" style={{ marginBottom: 6 }}>
        {series.length > 1 ? (
          <div className="legend" style={{ margin: 0 }}>{series.map((s, i) => <span key={s.key}>{s.type === 'bar' ? <span className="swatch bar" style={{ background: color(i) }} /> : <svg width="18" height="6" aria-hidden="true"><line x1="1" x2="17" y1="3" y2="3" stroke={color(i)} strokeWidth="2" strokeDasharray={DASH[i] || undefined} strokeLinecap="round" /></svg>}{s.label}</span>)}</div>
        ) : <span />}
        <button className="btn ghost sm no-print" onClick={() => setAsTable(true)} aria-label={`Show ${label || 'chart'} as a table`}>Table</button>
      </div>
      <div className="chart" ref={ref}>
        <svg height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
          {ticks.map((t) => (
            <g key={t} className="axis">
              <line className={t === 0 ? 'baseline' : 'gridline'} x1={m.l} x2={width - m.r} y1={y(t)} y2={y(t)} />
              <text x={m.l - 8} y={y(t) + 4} textAnchor="end">{axisFormat(t)}</text>
            </g>
          ))}
          {dates.map((d, i) => (i % labelEvery === 0 || i === n - 1) && (i === n - 1 || n - 1 - i >= labelEvery / 2) ? (
            <text key={d} className="axis" x={px(i)} y={height - 6} textAnchor="middle" style={{ fill: 'var(--text-3)', fontSize: 11 }}>{fmtDay(d)}</text>
          ) : null)}
          {series.map((s, si) => s.type === 'bar' ? (
            <g key={s.key}>{s.values.map((v, i) => {
              const h = Math.max(0, ih - (y(v) - m.t));
              if (!v) return null;
              const r = Math.min(4, bw / 2, h);
              const x0 = xb(i) - bw / 2, y0 = y(v);
              return <path key={i} className="grow" style={{ animationDelay: `${Math.min(i * 8, 300)}ms` }} fill={color(si)} opacity={hover == null || hover === i ? 1 : 0.45}
                d={`M${x0},${y0 + h} V${y0 + r} Q${x0},${y0} ${x0 + r},${y0} H${x0 + bw - r} Q${x0 + bw},${y0} ${x0 + bw},${y0 + r} V${y0 + h} Z`} />;
            })}</g>
          ) : (
            <g key={s.key}>
              <path className={si === 0 ? 'draw' : undefined} pathLength={si === 0 ? 1 : undefined} fill="none" stroke={color(si)} strokeWidth={si === 0 ? 2 : 1.75} strokeDasharray={DASH[si] || undefined} strokeLinejoin="round" strokeLinecap="round" d={s.values.map((v, i) => `${i ? 'L' : 'M'}${px(i)},${y(v)}`).join(' ')} />
              {hover != null && <circle cx={px(hover)} cy={y(s.values[hover])} r="4.5" fill={color(si)} stroke="var(--surface)" strokeWidth="2" />}
            </g>
          ))}
          {hover != null && <line x1={px(hover)} x2={px(hover)} y1={m.t} y2={m.t + ih} stroke="var(--border-strong)" strokeDasharray="3 3" />}
          <rect x={m.l} y={m.t} width={iw} height={ih} fill="transparent" />
        </svg>
        {hover != null && (
          <div className="tip" style={{ left: Math.min(Math.max(px(hover), 90), width - 90), top: Math.max(10, Math.min(...series.map((s) => y(s.values[hover])))) }}>
            <div className="tip-h">{fmtDate(dates[hover])}</div>
            {series.map((s, i) => <div className="tip-r" key={s.key}><span className="row" style={{ gap: 6 }}><span className="dot" style={{ background: color(i) }} />{s.label}</span><b>{format(s.values[hover])}</b></div>)}
          </div>
        )}
      </div>
    </div>
  );
}
const fmtDate = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

/** Ranked horizontal bars (one measure). rows: [{ label, value, sub? }] */
export function HBars({ rows, format = money, max: maxIn, color = 'var(--series-1)', empty = 'No data in this period' }) {
  const max = maxIn ?? Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return <div className="empty">{empty}</div>;
  return (
    <div className="hbar">
      {rows.map((r, i) => (
        <div className="hbar-row" key={r.key ?? `${r.label}-${i}`} title={`${r.label}: ${format(r.value)}`}>
          <span className="name">{r.label}{r.sub && <span className="faint"> · {r.sub}</span>}</span>
          <span className="track"><span className="fill" style={{ display: 'block', width: `${Math.max(1.5, (r.value / max) * 100)}%`, background: r.color || color }} /></span>
          <span className="num" style={{ fontWeight: 600 }}>{format(r.value)}</span>
        </div>
      ))}
    </div>
  );
}

/** Monthly columns with positive/negative values (e.g. net profit). One axis, zero baseline. */
export function MonthBars({ months, values, height = 220, format = money, label, posColor = 'var(--series-1)', negColor = 'var(--series-8)' }) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState(null);
  const m = { t: 10, r: 8, b: 24, l: 46 };
  const iw = width - m.l - m.r, ih = height - m.t - m.b;
  const hi = niceMax(Math.max(0, ...values)), lo = -niceMax(Math.max(0, ...values.map((v) => -v)));
  const span = hi - (lo < 0 ? lo : 0) || 1;
  const y = (v) => m.t + ((hi - v) / span) * ih;
  const n = months.length, slot = iw / n, bw = Math.min(28, slot * 0.6);
  const ticks = useMemo(() => [...new Set([lo < 0 ? lo : null, 0, hi].filter((t) => t != null))], [lo, hi]);
  if (!values.some((x) => x)) return <div className="chart" ref={ref}><div className="empty">Nothing recorded in this period yet</div></div>;
  return (
    <div className="chart" ref={ref}>
      <svg height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label} onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => <g key={t} className="axis"><line className={t === 0 ? 'baseline' : 'gridline'} x1={m.l} x2={width - m.r} y1={y(t)} y2={y(t)} /><text x={m.l - 8} y={y(t) + 4} textAnchor="end">{moneyShort(t)}</text></g>)}
        {values.map((v, i) => {
          const cx = m.l + slot * i + slot / 2, y0 = y(Math.max(0, v)), h = Math.abs(y(v) - y(0));
          return (
            <g key={months[i]} onMouseEnter={() => setHover(i)}>
              <rect x={m.l + slot * i} y={m.t} width={slot} height={ih} fill="transparent" />
              {v !== 0 && <rect className="grow-r" style={{ animationDelay: `${i * 30}ms`, transformOrigin: `${cx}px ${y(0)}px` }} x={cx - bw / 2} y={y0} width={bw} height={Math.max(1, h)} rx={Math.min(4, h / 2)} fill={v >= 0 ? posColor : negColor} opacity={hover == null || hover === i ? 1 : 0.45} />}
              <text x={cx} y={height - 6} textAnchor="middle" style={{ fill: 'var(--text-3)', fontSize: 11 }}>{new Date(`${months[i]}-15T12:00:00Z`).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' })}</text>
            </g>
          );
        })}
      </svg>
      {hover != null && <div className="tip" style={{ left: Math.min(Math.max(m.l + slot * hover + slot / 2, 80), width - 80), top: y(Math.max(0, values[hover])) }}><div className="tip-h">{new Date(`${months[hover]}-15T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</div><div className="tip-r"><span>{label}</span><b>{format(values[hover])}</b></div></div>}
    </div>
  );
}

/**
 * Heatmap (one measure, sequential grey ramp: light = low, black = high). Values are written in
 * every cell, so colour is never the only way to read it.
 * rows: [{ key, label, values: (number|null)[] }], columns: string[]
 */
export function Heatmap({ rows, columns, format = (x) => String(x), empty = 'No data in this period', label, cellLabel }) {
  const [hover, setHover] = useState(null);
  const all = rows.flatMap((r) => r.values.filter((x) => x != null));
  if (!rows.length || !all.length) return <div className="empty">{empty}</div>;
  const max = Math.max(...all, 0) || 1;
  const step = (v) => (v == null ? null : Math.min(5, Math.ceil((v / max) * 5)));
  return (
    <div className="table-wrap heat-wrap">
      <table className="heat" aria-label={label}>
        <thead><tr><th />{columns.map((c) => <th key={c} scope="col">{c}</th>)}</tr></thead>
        <tbody>{rows.map((r, ri) => (
          <tr key={r.key ?? r.label}>
            <th scope="row" title={r.label}>{r.label}</th>
            {r.values.map((v, ci) => {
              const s = step(v);
              return <td key={ci} className={`heat-c s${s ?? 'x'}${hover && hover[0] === ri && hover[1] === ci ? ' on' : ''}`} onMouseEnter={() => setHover([ri, ci])} onMouseLeave={() => setHover(null)}
                title={`${r.label} · ${columns[ci]}: ${v == null ? '—' : format(v)}${cellLabel ? ` ${cellLabel}` : ''}`}>{v == null ? '' : format(v)}</td>;
            })}
          </tr>
        ))}</tbody>
      </table>
      <div className="heat-scale" aria-hidden="true"><span>Low</span>{[1, 2, 3, 4, 5].map((s) => <i key={s} className={`heat-c s${s}`} />)}<span>High</span></div>
    </div>
  );
}

/** Vertical columns for a short ordered category (weekdays, hours). One measure, one axis, hover tooltip. */
export function Columns({ rows, height = 180, format = money, axisFormat = moneyShort, label, highlightMax = true }) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState(null);
  const m = { t: 10, r: 6, b: 24, l: 42 };
  const iw = width - m.l - m.r, ih = height - m.t - m.b;
  const max = niceMax(Math.max(0, ...rows.map((r) => r.value)));
  const n = rows.length, slot = iw / Math.max(1, n), bw = Math.max(3, Math.min(30, slot * 0.66));
  const y = (v) => m.t + ih - (v / max) * ih;
  const top = Math.max(...rows.map((r) => r.value));
  const every = Math.ceil(n / Math.max(2, Math.floor(iw / 34)));
  return (
    <div className="chart" ref={ref}>
      <svg height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label} onMouseLeave={() => setHover(null)}>
        {[0, max / 2, max].map((t) => <g key={t} className="axis"><line className={t === 0 ? 'baseline' : 'gridline'} x1={m.l} x2={width - m.r} y1={y(t)} y2={y(t)} /><text x={m.l - 8} y={y(t) + 4} textAnchor="end">{axisFormat(t)}</text></g>)}
        {rows.map((r, i) => {
          const cx = m.l + slot * i + slot / 2, h = Math.max(0, m.t + ih - y(r.value)), rad = Math.min(4, bw / 2, h);
          const x0 = cx - bw / 2, y0 = y(r.value);
          const fill = highlightMax && r.value === top && top > 0 ? 'var(--series-1)' : 'var(--series-2)';
          return (
            <g key={r.key ?? r.label} onMouseEnter={() => setHover(i)} className="col-g">
              <rect x={m.l + slot * i} y={m.t} width={slot} height={ih} fill="transparent" />
              {r.value > 0 && <path className="grow" style={{ animationDelay: `${i * 18}ms` }} fill={fill} opacity={hover == null || hover === i ? 1 : 0.4}
                d={`M${x0},${y0 + h} V${y0 + rad} Q${x0},${y0} ${x0 + rad},${y0} H${x0 + bw - rad} Q${x0 + bw},${y0} ${x0 + bw},${y0 + rad} V${y0 + h} Z`} />}
              {(i % every === 0 || i === n - 1) && <text x={cx} y={height - 6} textAnchor="middle" className="axis-x">{r.label}</text>}
            </g>
          );
        })}
      </svg>
      {hover != null && <div className="tip" style={{ left: Math.min(Math.max(m.l + slot * hover + slot / 2, 70), width - 70), top: y(rows[hover].value) }}><div className="tip-h">{rows[hover].title || rows[hover].label}</div><div className="tip-r"><span>{label}</span><b>{format(rows[hover].value)}</b></div>{rows[hover].sub && <div className="tip-r"><span>{rows[hover].sub}</span></div>}</div>}
    </div>
  );
}

/** Progress toward a target, with an optional projected marker. value/target/projected in the same unit. */
export function Progress({ value, target, projected, format = money, label, invert = false }) {
  if (!target) return null;
  const max = Math.max(target, value, projected || 0) * 1.05;
  const w = (x) => `${Math.max(0, Math.min(100, (x / max) * 100))}%`;
  const ok = projected == null ? null : invert ? projected <= target : projected >= target;
  return (
    <div className="tgt" role="img" aria-label={`${label}: ${format(value)} of ${format(target)}${projected != null ? `, on pace for ${format(projected)}` : ''}`}>
      <div className="tgt-track">
        {projected != null && <span className="tgt-proj" style={{ width: w(projected) }} />}
        <span className="tgt-fill" style={{ width: w(value) }} />
        <span className="tgt-mark" style={{ left: w(target) }} title={`Target ${format(target)}`} />
      </div>
      <div className="tgt-foot"><span className="num"><b>{format(value)}</b> of {format(target)}</span>{ok != null && <span className={`pace ${ok ? 'ok' : 'off'}`}>{ok ? '▲ On pace' : '▼ Behind pace'}{projected != null ? ` · ${format(projected)}` : ''}</span>}</div>
    </div>
  );
}

/** Part-to-whole for 2–4 parts as one bar (shares). parts: [{ key, label, value }] */
export function ShareBar({ parts, format = num0, label }) {
  const total = parts.reduce((s, p) => s + p.value, 0);
  if (!total) return <div className="empty">No data in this period</div>;
  return (
    <div className="sharebar" role="img" aria-label={`${label}: ${parts.map((p) => `${p.label} ${Math.round((p.value / total) * 100)}%`).join(', ')}`}>
      <div className="sharebar-track">{parts.map((p, i) => p.value > 0 && <span key={p.key ?? p.label} className={`sb-${i + 1}`} style={{ width: `${(p.value / total) * 100}%` }} title={`${p.label}: ${format(p.value)}`} />)}</div>
      <div className="legend">{parts.map((p, i) => <span key={p.key ?? p.label}><span className={`swatch sb-${i + 1}`} />{p.label} <b className="num">{Math.round((p.value / total) * 100)}%</b> <span className="faint num">{format(p.value)}</span></span>)}</div>
    </div>
  );
}
const num0 = (n) => new Intl.NumberFormat('en-EG').format(n);

/** Tiny trend line for a stat tile (no axis). */
export function Sparkline({ values, height = 28, label }) {
  const [ref, width] = useWidth();
  if (!values?.length) return null;
  const max = Math.max(...values, 1), min = Math.min(...values, 0);
  const x = (i) => (values.length === 1 ? width / 2 : (i * (width - 4)) / (values.length - 1) + 2);
  const y = (v) => height - 3 - ((v - min) / (max - min || 1)) * (height - 6);
  return (
    <div ref={ref} className="spark"><svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
      <path className="draw" pathLength="1" fill="none" stroke="var(--series-1)" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" d={values.map((v, i) => `${i ? 'L' : 'M'}${x(i)},${y(v)}`).join(' ')} />
      <circle cx={x(values.length - 1)} cy={y(values.at(-1))} r="2.5" fill="var(--series-1)" />
    </svg></div>
  );
}
