import { Router } from 'express';
import { db } from '../db.js';
import { h, need, bad, v, audit, HttpError, notFound } from '../http.js';
import {
  ROLES, verifyPassword, hashPassword, validatePassword, createSession, destroySession, SESSION_COOKIE,
  loginBlocked, loginFailed, loginOk, newTotpSecret, verifyTotp, randomPassword, hashToken,
} from '../auth.js';

const r = Router();
const cookieOpts = (expires) => ({ httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', path: '/', expires: expires ? new Date(expires) : undefined });

r.post('/auth/login', h(async (req, res) => {
  const email = v.str(req.body, 'email', { required: true })?.toLowerCase();
  const password = String(req.body.password || '');
  const key = `${email}|${req.ip}`;
  if (await loginBlocked(key)) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
  const u = await db.one('select * from users where lower(email) = $1', [email]);
  if (!u || !u.active || !verifyPassword(password, u.password_hash)) { await loginFailed(key); throw new HttpError(401, 'Wrong email or password'); }
  if (u.totp_secret) {
    if (!req.body.code) return { two_factor_required: true };
    if (!verifyTotp(u.totp_secret, req.body.code)) { await loginFailed(key); throw new HttpError(401, 'Wrong two-factor code'); }
  }
  await loginOk(key);
  const s = await createSession(u.id, req);
  res.cookie(SESSION_COOKIE, s.id, cookieOpts(s.expires));
  req.user = u;
  await audit(req, 'login', 'user', u.id);
  return { ok: true };
}));

r.post('/auth/logout', h(async (req, res) => {
  await destroySession(req.cookies[SESSION_COOKIE]);
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  return { ok: true };
}));

r.get('/auth/me', h(async (req) => {
  if (!req.user) throw new HttpError(401, 'Sign in required');
  return { user: req.user, permissions: ROLES[req.user.role] };
}));

r.post('/auth/password', h(async (req) => {
  if (!req.user) throw new HttpError(401, 'Sign in required');
  const u = await db.one('select password_hash from users where id = $1', [req.user.id]);
  if (!verifyPassword(String(req.body.current || ''), u.password_hash)) throw bad('Current password is wrong');
  const err = validatePassword(req.body.next); if (err) throw bad(err);
  await db.query('update users set password_hash = $1, must_change_password = false where id = $2', [hashPassword(req.body.next), req.user.id]);
  await db.query('delete from sessions where user_id = $1 and id <> $2', [req.user.id, hashToken(req.cookies[SESSION_COOKIE] || '')]);
  await audit(req, 'password_change', 'user', req.user.id);
  return { ok: true };
}));

// Two-factor setup: step 1 returns a secret, step 2 confirms with a code.
r.post('/auth/2fa/setup', h(async (req) => {
  if (!req.user) throw new HttpError(401, 'Sign in required');
  const secret = newTotpSecret();
  return { secret, otpauth: `otpauth://totp/IVY%20Admin:${encodeURIComponent(req.user.email)}?secret=${secret}&issuer=IVY%20Admin` };
}));
r.post('/auth/2fa/enable', h(async (req) => {
  if (!req.user) throw new HttpError(401, 'Sign in required');
  const secret = v.str(req.body, 'secret', { required: true });
  if (!verifyTotp(secret, req.body.code)) throw bad('That code is not right. Check the time on your phone and try again.');
  await db.query('update users set totp_secret = $1 where id = $2', [secret, req.user.id]);
  await audit(req, '2fa_enabled', 'user', req.user.id);
  return { ok: true };
}));
r.post('/auth/2fa/disable', h(async (req) => {
  if (!req.user) throw new HttpError(401, 'Sign in required');
  const u = await db.one('select password_hash from users where id = $1', [req.user.id]);
  if (!verifyPassword(String(req.body.password || ''), u.password_hash)) throw bad('Password is wrong');
  await db.query('update users set totp_secret = null where id = $1', [req.user.id]);
  await audit(req, '2fa_disabled', 'user', req.user.id);
  return { ok: true };
}));

// ---- Users (owners only) ----
r.get('/users', need('users:manage'), h(async () => ({
  users: await db.rows(`select u.id, u.email, u.name, u.role, u.partner_id, p.name as partner_name, u.active, u.last_login_at, (u.totp_secret is not null) as two_factor, u.created_at
    from users u left join partners p on p.id = u.partner_id order by u.id`),
})));

r.post('/users', need('users:manage'), h(async (req) => {
  const email = v.str(req.body, 'email', { required: true }).toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('email is not valid');
  const name = v.str(req.body, 'name', { required: true, max: 100 });
  const role = v.oneOf(req.body, 'role', Object.keys(ROLES), { required: true });
  const partner_id = v.int(req.body, 'partner_id');
  if (await db.one('select 1 from users where lower(email) = $1', [email])) throw bad('A user with this email already exists');
  const temp = randomPassword();
  const u = await db.one('insert into users(email, name, role, partner_id, password_hash, must_change_password) values ($1,$2,$3,$4,$5,true) returning id', [email, name, role, partner_id, hashPassword(temp)]);
  await audit(req, 'create', 'user', u.id, { email, role });
  return { id: u.id, temporary_password: temp };
}));

r.patch('/users/:id', need('users:manage'), h(async (req) => {
  const id = Number(req.params.id);
  const cur = await db.one('select * from users where id = $1', [id]);
  if (!cur) throw notFound('User not found');
  const role = v.oneOf(req.body, 'role', Object.keys(ROLES), { fallback: cur.role });
  const active = v.bool(req.body, 'active', cur.active);
  if (cur.role === 'owner' && (role !== 'owner' || !active)) {
    const owners = await db.one("select count(*)::int n from users where role = 'owner' and active and id <> $1", [id]);
    if (!owners.n) throw bad('There must always be at least one active owner');
  }
  const partner_id = req.body.partner_id === undefined ? cur.partner_id : v.int(req.body, 'partner_id');
  const name = v.str(req.body, 'name', { max: 100 }) ?? cur.name;
  await db.query('update users set role=$1, active=$2, partner_id=$3, name=$4 where id=$5', [role, active, partner_id, name, id]);
  if (!active) await db.query('delete from sessions where user_id = $1', [id]);
  await audit(req, 'update', 'user', id, { role, active, partner_id });
  return { ok: true };
}));

r.post('/users/:id/reset-password', need('users:manage'), h(async (req) => {
  const id = Number(req.params.id);
  const temp = randomPassword();
  const r2 = await db.query('update users set password_hash = $1, must_change_password = true where id = $2', [hashPassword(temp), id]);
  if (!r2.affectedRows && r2.rowCount === 0) throw notFound('User not found');
  await db.query('delete from sessions where user_id = $1', [id]);
  await audit(req, 'reset_password', 'user', id);
  return { temporary_password: temp };
}));

export default r;
