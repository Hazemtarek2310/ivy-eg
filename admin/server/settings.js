// App settings and encrypted integration secrets.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db, DATA_DIR } from './db.js';

export const DEFAULTS = {
  business_name: 'IVY',
  currency: 'EGP',
  timezone: 'Africa/Cairo',
  approval_threshold: null, // piastres; null = no approval needed (staff expenses always need approval)
  low_stock_threshold: 5,
  ads_cost_source: 'expenses', // 'expenses' = ad payments recorded as expenses; Meta API data is analytics only
  delivery_fees: { 'Cairo & Giza': 10500, 'Alexandria & Damietta': 13500 },
  restock_lead_days: 21, // days from ordering a batch to having it in stock
  restock_cover_days: 30, // how many days of sales a reorder should cover after it arrives
  last_backup_at: null,
};

export async function getSetting(key, fallback = DEFAULTS[key], q = db) {
  const row = (await q.query('select value from settings where key = $1', [key])).rows[0];
  return row ? row.value : fallback;
}
export async function setSetting(key, value) {
  await db.query(`insert into settings(key, value, updated_at) values ($1, $2, now())
    on conflict (key) do update set value = excluded.value, updated_at = now()`, [key, JSON.stringify(value)]);
}
export async function allSettings() {
  const rows = await db.rows("select key, value from settings where key not like 'secret:%'");
  return { ...DEFAULTS, ...Object.fromEntries(rows.map((r) => [r.key, r.value])) };
}

// ---- Secrets: AES-256-GCM with a key from ADMIN_SECRET_KEY or data/secret.key ----
function key() {
  if (process.env.ADMIN_SECRET_KEY) return crypto.createHash('sha256').update(process.env.ADMIN_SECRET_KEY).digest();
  // A hosted database must always use the same key: a key file on a server's disk can vanish
  // (and on Vercel every instance would make its own), which silently disconnects Shopify and Meta.
  if (process.env.DATABASE_URL || process.env.VERCEL) throw new Error('ADMIN_SECRET_KEY is not set. Set it (the same value everywhere) before using a hosted database.');
  const file = path.join(DATA_DIR, 'secret.key');
  if (!fs.existsSync(file)) { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600 }); }
  return Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
}
export async function setSecret(name, value) {
  if (value == null || value === '') { await db.query('delete from settings where key = $1', [`secret:${name}`]); return; }
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
  await setSetting(`secret:${name}`, { iv: iv.toString('hex'), tag: c.getAuthTag().toString('hex'), data: enc.toString('hex') });
}
export async function getSecret(name) {
  const v = await getSetting(`secret:${name}`, null);
  if (!v) return null;
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(v.iv, 'hex'));
    d.setAuthTag(Buffer.from(v.tag, 'hex'));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(v.data, 'hex')), d.final()]).toString('utf8'));
  } catch {
    // Encrypted with another key (e.g. data restored on a new server): treat as not connected, so it can be reconnected.
    return null;
  }
}
