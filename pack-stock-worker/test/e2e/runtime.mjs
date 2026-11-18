// End-to-end in Cloudflare's real local runtime: webhooks, signatures, the Durable Object queue and alarms,
// lost replies, the hourly sweep. Run: npm run test:runtime
import { start, reporter, until, wait, H } from './harness.mjs';

const { packAttrs } = await import('../fake.js');
const { ok, done, fail } = reporter();
const env = await start();
const { shop, hook, admin } = env;

try {
  const setup = await admin('/setup', 'POST');
  ok('setup registers 5 webhooks at the helper', setup.hooks?.created?.length === 5 && shop.hooks[0].uri === `${H}/webhooks`);
  ok('owner routes need the admin key', (await fetch(`${H}/status`)).status === 404);

  const O = 'gid://shopify/Order/1';
  shop.addOrder({ id: O, createdAt: new Date().toISOString(), lines: [{ customAttributes: packAttrs('Black Essential Basics (Black / M)', 'Black Essential Basics (Black / M)', 'Pink Cotton Candy (Pink / S)') }] });
  ok('forged webhook rejected', (await hook('orders/create', { id: 1 }, 'guess')).status === 401);
  const t0 = Date.now();
  const r = await hook('orders/create', { id: 1, admin_graphql_api_id: O, created_at: new Date().toISOString() });
  ok('signed webhook answered fast', r.status === 200 && Date.now() - t0 < 2000, `${Date.now() - t0}ms`);
  ok('the queue took the boxers off', await until(() => shop.level('Black Essential Basics', 'M') === 8 && shop.level('Pink Cotton Candy', 'S') === 9));

  shop.cancel(O);
  await Promise.all([hook('orders/cancelled', { id: 1 }), hook('refunds/create', { id: 5, order_id: 1 }), hook('orders/updated', { id: 1 })]);
  ok('cancel: put back exactly once', (await until(() => shop.level('Black Essential Basics', 'M') === 10)) && (await wait(1500), shop.level('Black Essential Basics', 'M') === 10 && shop.applied === 2), `applied=${shop.applied}`);

  const O2 = 'gid://shopify/Order/2';
  shop.addOrder({ id: O2, createdAt: new Date().toISOString(), lines: [{ customAttributes: packAttrs('White Essential Basics (White / L)') }] });
  shop.loseNextReply = 1;
  await hook('orders/create', { id: 2, created_at: new Date().toISOString() });
  await until(() => shop.adjustCalls >= 3);
  ok('lost reply: applied once', shop.level('White Essential Basics', 'L') === 9);
  await admin('/run', 'POST');
  const st = await admin('/status');
  ok('lost reply: retried with the same key, not doubled', shop.level('White Essential Basics', 'L') === 9 && shop.applied === 3 && st.log.some((x) => x.note === 'finished an interrupted change'));

  const O3 = 'gid://shopify/Order/3';
  shop.addOrder({ id: O3, createdAt: new Date().toISOString(), lines: [{ customAttributes: packAttrs('Blue Cotton Candy (Blue / M)') }] });
  await fetch(`${H}/__scheduled?cron=17+*+*+*+*`); // wrangler's way to fire the hourly cron
  ok('hourly sweep catches an order with no webhook', await until(() => shop.level('Blue Cotton Candy', 'M') === 9));
  ok('storage survives across requests', (await admin('/status')).log.length >= 3);
} catch (e) {
  fail(); console.log('ERROR', e);
} finally {
  env.stop();
  done(env.logs());
}
