import crypto from 'node:crypto';
import { db } from './db.js';

// ---- Roles. Permissions are enforced on the server for every route. ----
const ALL = [
  'dashboard:read', 'orders:read', 'orders:write', 'products:read', 'products:write', 'costs:read', 'costs:write',
  'expenses:read', 'expenses:write', 'expenses:approve', 'money:read', 'money:write', 'reports:read',
  'marketing:read', 'marketing:write', 'tasks:read', 'tasks:write', 'settings:manage', 'users:manage',
  'integrations:manage', 'audit:read', 'books:close', 'books:reopen', 'backup:manage',
];
export const ROLES = {
  owner: ALL,
  partner: ALL.filter((p) => !['users:manage', 'books:reopen', 'backup:manage'].includes(p)),
  staff: ['orders:read', 'products:read', 'products:write', 'expenses:read', 'expenses:write', 'marketing:read', 'tasks:read', 'tasks:write'],
  viewer: ALL.filter((p) => p.endsWith(':read') && p !== 'audit:read'),
};
export const can = (user, perm) => !!user && (ROLES[user.role] || []).includes(perm);

// ---- Passwords (scrypt) ----
export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}
export function verifyPassword(pw, stored) {
  const [alg, saltHex, keyHex] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const key = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), 64, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(key, Buffer.from(keyHex, 'hex'));
}
export function validatePassword(pw) {
  if (typeof pw !== 'string' || pw.length < 10) return 'Password must be at least 10 characters';
  return null;
}
export const randomPassword = () => crypto.randomBytes(9).toString('base64url');

// ---- TOTP two-factor (RFC 6238, 30 s, 6 digits) ----
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function newTotpSecret() {
  const bytes = crypto.randomBytes(20);
  let bits = '', out = '';
  for (const b of bytes) bits += b.toString(2).padStart(8, '0');
  for (let i = 0; i + 5 <= bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)];
  return out;
}
function b32decode(s) {
  let bits = '';
  for (const c of s.replace(/=+$/, '').toUpperCase()) { const v = B32.indexOf(c); if (v < 0) continue; bits += v.toString(2).padStart(5, '0'); }
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
export function totp(secret, t = Date.now()) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(t / 1000 / 30)));
  const h = crypto.createHmac('sha1', b32decode(secret)).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  const code = ((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).toString().padStart(6, '0');
  return code;
}
export function verifyTotp(secret, code, t = Date.now()) {
  const c = String(code || '').replace(/\s/g, '');
  return [-1, 0, 1].some((w) => totp(secret, t + w * 30_000) === c);
}

// ---- Sessions ----
export const SESSION_COOKIE = 'ivy_admin_session';
const SESSION_DAYS = 14;

export async function createSession(userId, req) {
  const id = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_DAYS * 86400_000).toISOString();
  await db.query('insert into sessions(id, user_id, expires_at, ip, user_agent) values ($1,$2,$3,$4,$5)', [hashToken(id), userId, expires, req.ip, String(req.headers['user-agent'] || '').slice(0, 200)]);
  await db.query('update users set last_login_at = now() where id = $1', [userId]);
  return { id, expires };
}
export const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');

export async function destroySession(token) { if (token) await db.query('delete from sessions where id = $1', [hashToken(token)]); }

export async function userFromToken(token) {
  if (!token) return null;
  const u = await db.one(`select u.id, u.email, u.name, u.role, u.partner_id, u.active, u.must_change_password, (u.totp_secret is not null) as two_factor
    from sessions s join users u on u.id = s.user_id where s.id = $1 and s.expires_at > now()`, [hashToken(token)]);
  return u && u.active ? u : null;
}

// ---- Login rate limit: 8 failed attempts per email+ip per 15 minutes (stored in the database) ----
const WINDOW = "interval '15 minutes'";
export async function loginBlocked(key) {
  const a = await db.one(`select count, first_at > now() - ${WINDOW} as recent from login_attempts where key = $1`, [key]);
  return !!a && a.recent && a.count >= 8;
}
export async function loginFailed(key) {
  await db.query(`insert into login_attempts(key, count, first_at) values ($1, 1, now())
    on conflict (key) do update set
      count = case when login_attempts.first_at > now() - ${WINDOW} then login_attempts.count + 1 else 1 end,
      first_at = case when login_attempts.first_at > now() - ${WINDOW} then login_attempts.first_at else now() end`, [key]);
  if (Math.random() < 0.05) await db.query(`delete from login_attempts where first_at < now() - interval '1 day'`);
}
export const loginOk = (key) => db.query('delete from login_attempts where key = $1', [key]);
