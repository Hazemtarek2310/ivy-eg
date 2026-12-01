import { connect } from './db.js';
import { createApp, bootstrap } from './app.js';
import { generateRecurring } from './routes/money.js';

const PORT = Number(process.env.PORT || 5180);

await connect();
await bootstrap();
if (process.env.RESET_OWNER_EMAIL || process.env.RESET_OWNER_PASSWORD) {
  const { recoverOwner } = await import('./recovery.js');
  const r = await recoverOwner();
  console.log(`  Owner login recovery: ${r.done ? 'applied, sign in with RESET_OWNER_EMAIL and RESET_OWNER_PASSWORD' : r.reason}`);
}
const created = await generateRecurring();
if (created) console.log(`  Added ${created} recurring expense(s) for this month.`);
setInterval(() => generateRecurring().catch((e) => console.error('recurring', e)), 6 * 3600_000).unref();
// Keep Shopify data (and, when switched on, pack stock) fresh while the server runs. On a serverless host,
// call POST /api/integrations/shopify/sync from a cron job instead.
const SYNC_MIN = Number(process.env.SHOPIFY_SYNC_MINUTES || 15);
if (SYNC_MIN > 0) {
  const { credentials, syncShopify } = await import('./integrations/shopify.js');
  setInterval(async () => {
    try { if (await credentials()) await syncShopify(); } catch (e) { console.error('shopify sync', e.message); }
  }, SYNC_MIN * 60_000).unref();
}

const HOST = process.env.HOST || (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');
createApp().listen(PORT, HOST, () => console.log(`  IVY Admin API on http://localhost:${PORT}`));
