// Small helpers shared by every route file.
import { db } from './db.js';
import { can } from './auth.js';
import { toPiastres } from './money.js';

export class HttpError extends Error {
  constructor(status, message, details) { super(message); this.status = status; this.details = details; }
}
export const bad = (msg, details) => new HttpError(400, msg, details);
export const notFound = (what = 'Not found') => new HttpError(404, what);

/** Wrap an async handler so thrown errors reach the error middleware. */
export const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).then((out) => { if (out !== undefined && !res.headersSent) res.json(out); }).catch(next);

/** Require a permission. Responds 401 if signed out, 403 if the role lacks it. */
export const need = (perm) => (req, _res, next) => {
  if (!req.user) return next(new HttpError(401, 'Sign in required'));
  if (!can(req.user, perm)) return next(new HttpError(403, 'Your role cannot do this'));
  next();
};

export async function audit(req, action, entity, entityId, data) {
  await db.query('insert into audit_log(user_id, action, entity, entity_id, data, ip) values ($1,$2,$3,$4,$5,$6)',
    [req.user?.id ?? null, action, entity, entityId == null ? null : String(entityId), data ? JSON.stringify(data) : null, req.ip]);
}

// ---- Input readers: throw 400 with a clear message ----
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const v = {
  str(body, key, { required = false, max = 500 } = {}) {
    const x = body[key];
    if (x == null || x === '') { if (required) throw bad(`${key} is required`); return null; }
    if (typeof x !== 'string') throw bad(`${key} must be text`);
    const s = x.trim();
    if (s.length > max) throw bad(`${key} is too long`);
    if (required && !s) throw bad(`${key} is required`);
    return s || null;
  },
  date(body, key, { required = false } = {}) {
    const x = body[key];
    if (x == null || x === '') { if (required) throw bad(`${key} is required`); return null; }
    if (!DATE_RE.test(x) || Number.isNaN(Date.parse(x))) throw bad(`${key} must be a date (YYYY-MM-DD)`);
    return x;
  },
  money(body, key, { required = false, positive = true, allowZero = false } = {}) {
    const x = body[key];
    if (x == null || x === '') { if (required) throw bad(`${key} is required`); return null; }
    let p;
    try { p = Number.isInteger(x) && body[`${key}_unit`] === 'piastres' ? x : toPiastres(x); } catch { throw bad(`${key} must be an amount in EGP`); }
    if (positive && (p < 0 || (p === 0 && !allowZero))) throw bad(`${key} must be more than 0`);
    if (Math.abs(p) > 1e13) throw bad(`${key} is too large`);
    return p;
  },
  int(body, key, { required = false, min, max } = {}) {
    const x = body[key];
    if (x == null || x === '') { if (required) throw bad(`${key} is required`); return null; }
    const n = Number(x);
    if (!Number.isInteger(n)) throw bad(`${key} must be a whole number`);
    if (min != null && n < min) throw bad(`${key} must be at least ${min}`);
    if (max != null && n > max) throw bad(`${key} must be at most ${max}`);
    return n;
  },
  oneOf(body, key, options, { required = false, fallback = null } = {}) {
    const x = body[key];
    if (x == null || x === '') { if (required) throw bad(`${key} is required`); return fallback; }
    if (!options.includes(x)) throw bad(`${key} must be one of: ${options.join(', ')}`);
    return x;
  },
  bool: (body, key, fallback = false) => (body[key] == null ? fallback : body[key] === true || body[key] === 'true'),
};

/** Read ?from=&to= (Cairo dates). Defaults to the current month. */
export function range(req, today) {
  const from = req.query.from && DATE_RE.test(req.query.from) ? req.query.from : `${today.slice(0, 7)}-01`;
  const to = req.query.to && DATE_RE.test(req.query.to) ? req.query.to : today;
  if (from > to) throw bad('from must be before to');
  return { from, to };
}
