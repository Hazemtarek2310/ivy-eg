// Owner login recovery, for when nobody can sign in. The owners set two Vercel settings themselves:
//   RESET_OWNER_EMAIL     the email to sign in with
//   RESET_OWNER_PASSWORD  a temporary password (at least 10 characters)
// On the next start the main owner account (or the owner with that email) gets that email and password, two-factor
// sign-in is switched off for it, its old sessions end, and it must choose a new password at sign-in.
// It runs once per pair of values (a fingerprint is kept), so a later restart never undoes a new password.
// Delete both settings from Vercel after signing in.
import crypto from 'node:crypto';
import { db } from './db.js';
import { hashPassword } from './auth.js';
import { getSetting, setSetting } from './settings.js';

export async function recoverOwner(env = process.env) {
  const email = String(env.RESET_OWNER_EMAIL || '').trim().toLowerCase();
  const password = String(env.RESET_OWNER_PASSWORD || '');
  if (!email && !password) return { done: false, reason: 'not requested' };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { done: false, reason: 'RESET_OWNER_EMAIL is not an email address' };
  if (password.length < 10) return { done: false, reason: 'RESET_OWNER_PASSWORD needs at least 10 characters' };
  const print = crypto.createHash('sha256').update(`${email}\n${password}`).digest('hex');
  if ((await getSetting('owner_recovery', null))?.print === print) return { done: false, reason: 'already applied' };
  const owner = (await db.one("select id from users where role = 'owner' and lower(email) = $1", [email]))
    || (await db.one("select id from users where role = 'owner' order by id limit 1"));
  if (!owner) return { done: false, reason: 'no owner account' };
  const other = await db.one('select id from users where lower(email) = $1 and id <> $2', [email, owner.id]);
  if (other) return { done: false, reason: 'that email belongs to another, non-owner user' };
  await db.tx(async (t) => {
    await t.query('update users set email = $1, password_hash = $2, must_change_password = true, totp_secret = null, active = true where id = $3', [email, hashPassword(password), owner.id]);
    await t.query('delete from sessions where user_id = $1', [owner.id]);
    await t.query('delete from login_attempts');
    await t.query("insert into audit_log(user_id, action, entity, entity_id, data) values (null, 'owner_recovery', 'user', $1, $2)", [String(owner.id), JSON.stringify({ email })]);
  });
  await setSetting('owner_recovery', { print, at: new Date().toISOString(), user_id: owner.id });
  return { done: true, user_id: owner.id };
}
