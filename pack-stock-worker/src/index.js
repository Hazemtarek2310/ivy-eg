// IVY pack stock helper (Cloudflare Worker).
// Shopify calls POST /webhooks when an order is placed, changed, cancelled or refunded. The helper
// checks the signature, notes the order, and answers at once; the Durable Object does the stock work.
// Owner-only routes (Authorization: Bearer <ADMIN_KEY>): GET /status, POST /setup, POST /run, POST /resolve.
export { PackStock } from './ledger.js';
import { verifySessionToken } from './auth.js';
import { appHtml } from './app.js';

const text = (s, status = 200) => new Response(s, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

function b64ToBytes(s) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Shopify signs the raw body with the app's client secret (HMAC-SHA256, base64). Constant-time check. */
export async function verifyShopifyHmac(rawBytes, header, secret) {
  if (!header || !secret) return false;
  let sig;
  try { sig = b64ToBytes(header.trim()); } catch { return false; }
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  return crypto.subtle.verify('HMAC', key, sig, rawBytes);
}

async function sameSecret(a, b) {
  if (!a || !b) return false;
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
  const p = new Uint8Array(x);
  const q = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < p.length; i++) diff |= p[i] ^ q[i];
  return diff === 0;
}

const orderGid = (id) => (id == null ? null : /^gid:\/\//.test(String(id)) ? String(id) : `gid://shopify/Order/${id}`);

/** Which order a webhook is about. */
export function orderFromWebhook(topic, p) {
  if (!p || typeof p !== 'object') return null;
  if (topic === 'refunds/create') return { orderId: orderGid(p.order_id), createdAt: null };
  if (topic === 'orders/edited') return { orderId: orderGid(p.order_edit?.order_id), createdAt: null };
  if (topic?.startsWith('orders/')) return { orderId: orderGid(p.admin_graphql_api_id || p.id), createdAt: p.created_at || null };
  return null;
}

const main = (env) => env.PACK.get(env.PACK.idFromName('main'));

async function webhook(req, env) {
  const raw = new Uint8Array(await req.arrayBuffer());
  if (!(await verifyShopifyHmac(raw, req.headers.get('X-Shopify-Hmac-Sha256'), env.SHOPIFY_CLIENT_SECRET))) return text('bad signature', 401);
  if (env.SHOP && req.headers.get('X-Shopify-Shop-Domain') !== env.SHOP) return text('wrong shop', 401);
  let payload;
  try { payload = JSON.parse(new TextDecoder().decode(raw)); } catch { return text('ok'); }
  const ref = orderFromWebhook(req.headers.get('X-Shopify-Topic'), payload);
  if (!ref?.orderId) return text('ok');
  // Only a quick note is made here (Shopify waits at most 5 seconds). If it fails, Shopify sends it again.
  const r = await main(env).fetch('https://pack/enqueue', { method: 'POST', body: JSON.stringify(ref) });
  return r.ok ? text('ok') : text('try again', 500);
}

/** The screen. It holds no data itself; it only loads inside the IVY store's Shopify admin. */
function page(env) {
  return new Response(appHtml(env), {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': `frame-ancestors https://${env.SHOP} https://admin.shopify.com;`,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

const API = {
  'GET /api/status': '/status',
  'GET /api/overview': '/overview',
  'PUT /api/settings': '/settings',
  'POST /api/resolve': '/resolve',
  'POST /api/retry': '/retry',
  'POST /api/dismiss': '/dismiss',
  'POST /api/run': '/sweep',
};

/** The screen's data. Every call carries Shopify's one-minute session token for a user of this store. */
async function api(req, env, url) {
  const route = API[`${req.method} ${url.pathname}`];
  if (!route) return Response.json({ error: 'not found' }, { status: 404 });
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const claims = await verifySessionToken(token, env);
  if (!claims) return Response.json({ error: 'Not signed in. Open this from the Shopify admin.' }, { status: 401 });
  const init = { method: req.method === 'GET' ? 'GET' : 'POST' };
  if (req.method !== 'GET') init.body = await req.text();
  const r = await main(env).fetch(`https://pack${route}${url.search}`, init);
  return new Response(r.body, { status: r.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === 'POST' && url.pathname === '/webhooks') return webhook(req, env);
    if (req.method === 'GET' && url.pathname === '/') return text('IVY pack stock helper');
    if (req.method === 'GET' && (url.pathname === '/app' || url.pathname === '/app/')) return page(env);
    if (url.pathname.startsWith('/api/')) return api(req, env, url);

    const bearer = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    if (!env.ADMIN_KEY || env.ADMIN_KEY.length < 16 || !(await sameSecret(bearer, env.ADMIN_KEY))) return text('not found', 404);
    const stub = main(env);
    if (req.method === 'GET' && url.pathname === '/status') return stub.fetch('https://pack/status');
    if (req.method === 'POST' && url.pathname === '/setup') return stub.fetch(`https://pack/setup?origin=${encodeURIComponent(url.origin)}`, { method: 'POST' });
    if (req.method === 'POST' && url.pathname === '/run') return stub.fetch('https://pack/sweep', { method: 'POST' });
    if (req.method === 'POST' && url.pathname === '/resolve') return stub.fetch('https://pack/resolve', { method: 'POST', body: await req.text() });
    return text('not found', 404);
  },

  // Hourly: keep the webhooks registered and re-check recent orders.
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(main(env).fetch('https://pack/sweep', { method: 'POST' }));
  },
};
