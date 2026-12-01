// Scheduled jobs for hosts without a long-running server (Vercel).
// Called by Vercel Cron (daily) and by an outside scheduler such as cron-job.org (every 15 minutes),
// always with the header  Authorization: Bearer <CRON_SECRET>.  No session cookie, no other access.
import { Router } from 'express';
import crypto from 'node:crypto';
import { db, withLock } from '../db.js';
import { h, HttpError } from '../http.js';
import { cairoDate } from '../money.js';
import { generateRecurring } from './money.js';
import * as shopify from '../integrations/shopify.js';
import * as meta from '../integrations/meta.js';
import * as tiktok from '../integrations/tiktok.js';
import { getSecret } from '../settings.js';

/**
 * Ad spend (Meta, TikTok): the last 7 days again, at most every 3 hours per platform, so late numbers settle.
 * A failure is logged in sync_runs and never stops the Shopify sync.
 */
export async function syncAdsIfStale(today = cairoDate()) {
  const out = {};
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - 7 * 86400_000).toISOString().slice(0, 10);
  for (const [name, fn] of [['meta', meta.syncMeta], ['tiktok', tiktok.syncTikTok]]) {
    if (!(await getSecret(name))) continue;
    const last = await db.one('select started_at from sync_runs where integration = $1 order by started_at desc limit 1', [name]);
    if (last && Date.now() - Date.parse(last.started_at) < 3 * 3600_000) { out[name] = 'recent'; continue; }
    try { out[name] = await fn({ since, until: today }); } catch (e) { out[name] = { error: e.message }; }
  }
  return out;
}

const r = Router();

function allowed(req) {
  const secret = String(process.env.CRON_SECRET || '').trim();
  if (secret.length < 16) throw new HttpError(503, 'Scheduled jobs are not set up (CRON_SECRET is missing)');
  // Forgive copy-paste slips (spaces, line breaks, "bearer" in any case); the key itself must match exactly.
  const m = /^\s*bearer\s+(\S+)\s*$/i.exec(String(req.get('authorization') || ''));
  const given = Buffer.from(m ? m[1] : '');
  const want = Buffer.from(secret);
  if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) throw new HttpError(401, 'Not allowed');
}

/** Run a job unless the same job is already running on another instance. */
async function job(req, res, name, fn) {
  allowed(req);
  const started = Date.now();
  try {
    const out = await withLock(`job:${name}`, fn, { wait: false });
    return { ok: true, job: name, ...(out?.skipped ? { skipped: 'already running' } : { result: out }), ms: Date.now() - started };
  } catch (e) {
    console.error(`cron ${name}`, e);
    res.status(500);
    return { ok: false, job: name, error: e.message };
  }
}

// Shopify orders and products (and pack stock, if switched on). Incremental: only what changed.
r.get('/cron/sync', h((req, res) => job(req, res, 'sync', async () => {
  const ads = await syncAdsIfStale();
  if (!(await shopify.credentials())) {
    const { syncOrderMoney } = await import('../ordermoney.js');
    let money; try { const m = await syncOrderMoney(); money = m.off ? 'off' : { added: m.added, changed: m.changed, removed: m.removed }; } catch (e) { money = { error: e.message }; }
    return { shopify: 'not connected', ads, order_money: money };
  }
  return { shopify: await shopify.syncShopify(), ads };
})));

// Recurring expenses due up to today (Cairo time). Safe to run many times: each month is added once.
r.get('/cron/recurring', h((req, res) => job(req, res, 'recurring', async () => ({ created: await generateRecurring(cairoDate()) }))));

// For uptime checks: the server answers and the database responds. Says nothing else.
r.get('/health', h(async () => { await db.one('select 1 as ok'); return { ok: true }; }));

export default r;
