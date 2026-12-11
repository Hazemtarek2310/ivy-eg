// API client + formatting. Every page imports from here.
import { useCallback, useEffect, useRef, useState } from 'react';

export class ApiError extends Error { constructor(msg, status) { super(msg); this.status = status; } }

export async function api(path, { method = 'GET', body, form } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: { 'X-IVY-Admin': '1', ...(body !== undefined && !form ? { 'Content-Type': 'application/json' } : {}) },
    body: form || (body !== undefined ? JSON.stringify(body) : undefined),
  });
  if (res.status === 401 && path !== '/auth/login' && path !== '/auth/me') window.dispatchEvent(new Event('ivy:signed-out'));
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || `Request failed (${res.status})`, res.status);
  return data;
}
export const get = (p) => api(p);
export const post = (p, body) => api(p, { method: 'POST', body: body ?? {} });
export const put = (p, body) => api(p, { method: 'PUT', body });
export const patch = (p, body) => api(p, { method: 'PATCH', body });
export const del = (p) => api(p, { method: 'DELETE' });
// ---------- Receipts ----------
// The host accepts at most 4.5 MB per request, so photos are shrunk in the browser first
// (longest side 2400 px, JPEG) and each file is sent on its own.
export const MAX_FILE = 4 * 1024 * 1024;
const SHRINK_OVER = 1.5 * 1024 * 1024;
const MAX_SIDE = 2400;

async function shrinkPhoto(file) {
  if (!/^image\/(jpeg|png|webp|heic|heif)$/.test(file.type) || file.size <= SHRINK_OVER) return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale); canvas.height = Math.round(bmp.height * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); // transparent PNGs get a white page, not black
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close?.();
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.82));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' });
  } catch {
    return file; // this browser cannot open the format (e.g. HEIC outside Safari): send it as it is
  }
}

export async function upload(p, files) {
  const attachments = [];
  for (const original of files) {
    const f = await shrinkPhoto(original);
    if (f.size > MAX_FILE) throw new ApiError(`${original.name} is too big (${(f.size / 1048576).toFixed(1)} MB). The limit is 4 MB; save the PDF smaller or take a photo instead.`, 400);
    const fd = new FormData();
    fd.append('files', f);
    const r = await api(p, { method: 'POST', form: fd });
    attachments.push(...(r.attachments || []));
  }
  return { attachments };
}

/** Load data for a page. Returns { data, error, loading, reload }. Re-runs when deps change. */
export function useApi(path, deps = []) {
  const [state, set] = useState({ data: null, error: null, loading: true });
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!path) return;
    const n = ++seq.current;
    set((s) => ({ ...s, loading: true, error: null }));
    try { const data = await get(path); if (n === seq.current) set({ data, error: null, loading: false }); }
    catch (e) { if (n === seq.current) set({ data: null, error: e, loading: false }); }
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load, ...deps]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...state, reload: load };
}

// ---------- Money & numbers (amounts are integer piastres) ----------
const egp0 = new Intl.NumberFormat('en-EG', { maximumFractionDigits: 0 });
const egp2 = new Intl.NumberFormat('en-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function money(p, { cents = false, sign = false } = {}) {
  if (p == null || Number.isNaN(p)) return '—';
  const v = p / 100;
  const s = (cents || (p % 100 !== 0 && Math.abs(v) < 1000) ? egp2 : egp0).format(Math.abs(v));
  return `${p < 0 ? '−' : sign && p > 0 ? '+' : ''}${s} EGP`;
}
export const moneyShort = (p) => {
  if (p == null) return '—';
  const v = Math.abs(p / 100), s = p < 0 && Math.round(v) !== 0 ? '−' : ''; // never "−0"
  if (v >= 1e6) return `${s}${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}M`;
  if (v >= 1e3) return `${s}${(v / 1e3).toFixed(v >= 1e4 ? 0 : 1)}k`;
  return `${s}${Math.round(v)}`;
};
export const toEgp = (p) => (p == null ? '' : String(p / 100));
/** EGP text from an input ("1,250.50") to a number of EGP. Blank or invalid counts as 0. */
export const parseEgp = (x) => {
  const n = Number(String(x ?? '').replace(/[,\s]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : 0;
};
export const num = (n) => (n == null ? '—' : new Intl.NumberFormat('en-EG').format(n));
export const pct = (x, d = 1) => (x == null || !Number.isFinite(x) ? '—' : `${(x * 100).toFixed(d)}%`);
export const ratio = (x) => (x == null || !Number.isFinite(x) ? '—' : `${x.toFixed(2)}×`);

// ---------- Dates (business dates are Cairo dates, YYYY-MM-DD) ----------
const cairoFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' });
export const today = () => cairoFmt.format(new Date());
export const addDays = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
export const fmtDate = (d, opts = { day: 'numeric', month: 'short', year: 'numeric' }) => (d ? new Date(`${String(d).slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', ...opts }) : '—');
export const fmtDay = (d) => fmtDate(d, { day: 'numeric', month: 'short' });
export const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Africa/Cairo', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
export const monthName = (m) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Preset date ranges used by every page's range picker. */
export function presetRange(key) {
  const t = today();
  const m = t.slice(0, 7);
  switch (key) {
    case 'today': return { from: t, to: t };
    case '7d': return { from: addDays(t, -6), to: t };
    case '30d': return { from: addDays(t, -29), to: t };
    case 'month': return { from: `${m}-01`, to: t };
    case 'lastmonth': { const first = `${m}-01`; const lastEnd = addDays(first, -1); return { from: `${lastEnd.slice(0, 7)}-01`, to: lastEnd }; }
    case '90d': return { from: addDays(t, -89), to: t };
    case 'year': return { from: `${t.slice(0, 4)}-01-01`, to: t };
    default: return { from: `${m}-01`, to: t };
  }
}
export const qs = (o) => { const s = new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null)).toString(); return s ? `?${s}` : ''; };

/** Remember small per-browser preferences (selected range, tab). Never business data. */
export function usePref(key, initial) {
  const [v, setV] = useState(() => { try { const s = localStorage.getItem(`ivy:${key}`); return s ? JSON.parse(s) : initial; } catch { return initial; } });
  const set = useCallback((x) => { setV(x); try { localStorage.setItem(`ivy:${key}`, JSON.stringify(x)); } catch { /* ignore */ } }, [key]);
  return [v, set];
}

export const KIND_LABEL = {
  expense: 'Expense', income: 'Other income', sale: 'Sales received', capital_in: 'Capital in', withdrawal: 'Withdrawal', settlement: 'Settlement', transfer: 'Transfer',
};
export const ACCOUNT_KIND_LABEL = { bank: 'Bank', instapay: 'InstaPay', wallet: 'Mobile wallet', cash: 'Cash', courier: 'Courier (COD)', card: 'Card', other: 'Other' };
export const PNL_TYPE_LABEL = { opex: 'Operating expense', inventory: 'Stock purchase (via COGS)', cogs: 'Direct cost of sales', excluded: 'Not in P&L' };

/** Tell the shell that data changed (refreshes the pending-approval badge in the menu). */
export const notifyChanged = () => window.dispatchEvent(new Event('ivy:changed'));
/** Go to a page: navigate('expenses') or navigate('settings', 'users'). */
export const navigate = (page, sub = '') => { window.location.hash = `/${page}${sub ? `/${sub}` : ''}`; };
