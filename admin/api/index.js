// Vercel entry point: every /api/* request comes here (see vercel.json).
// The long-running server (server/index.js) is NOT used on Vercel: its timers become
// scheduled calls to /api/cron/* instead.
import { connect, db, withLock } from '../server/db.js';
import { createApp, bootstrap } from '../server/app.js';

process.env.NODE_ENV ||= 'production'; // secure cookies

class SetupError extends Error {}
let app;
let ready;

async function init() {
  // Preview deployments (test copies of unfinished code) must never touch the real books.
  if (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production') throw new SetupError('This is a preview copy. It is not connected to the real data; use admin.ivy-wear.com.');
  const missing = ['DATABASE_URL', 'ADMIN_SECRET_KEY'].filter((k) => !process.env[k]);
  if (!process.env.BLOB_STORE_ID && !process.env.BLOB_READ_WRITE_TOKEN) missing.push('a connected private Blob store (BLOB_STORE_ID)');
  if (missing.length) throw new SetupError(`Missing in Vercel → Settings → Environment Variables: ${missing.join(', ')}`);
  await connect(); // applies new migrations once, under a lock
  // First start on an empty database: create the owner from ADMIN_EMAIL / ADMIN_PASSWORD.
  // Never generate a password here: it would only ever appear in Vercel's logs.
  await withLock('bootstrap', async () => {
    if ((await db.one('select count(*)::int n from users')).n) return;
    if (!process.env.ADMIN_EMAIL || !process.env.ADMIN_PASSWORD) throw new SetupError('Set ADMIN_EMAIL and ADMIN_PASSWORD in Vercel for the first sign-in, then redeploy.');
    await bootstrap({ log: () => {} });
  });
  // Locked out: RESET_OWNER_EMAIL + RESET_OWNER_PASSWORD in Vercel reset the main owner login once (server/recovery.js).
  if (process.env.RESET_OWNER_EMAIL || process.env.RESET_OWNER_PASSWORD) {
    await withLock('owner-recovery', async () => {
      const { recoverOwner } = await import('../server/recovery.js');
      const r = await recoverOwner();
      console.log(`owner recovery: ${r.done ? 'applied' : r.reason}`);
    });
  }
  app = createApp();
}

export default async function handler(req, res) {
  try {
    await (ready ||= init());
  } catch (e) {
    ready = undefined; // try again on the next request
    console.error('startup', e);
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: e instanceof SetupError ? e.message : 'The server could not start. See the Vercel logs.' }));
    return;
  }
  return app(req, res);
}
