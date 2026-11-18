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
  if (!(await shopify.credentials())) return { shopify: 'not connected' };
  return { shopify: await shopify.syncShopify() };
})));

// Recurring expenses due up to today (Cairo time). Safe to run many times: each month is added once.
r.get('/cron/recurring', h((req, res) => job(req, res, 'recurring', async () => ({ created: await generateRecurring(cairoDate()) }))));

// For uptime checks: the server answers and the database responds. Says nothing else.
r.get('/health', h(async () => { await db.one('select 1 as ok'); return { ok: true }; }));

export default r;
