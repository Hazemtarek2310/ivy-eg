// Shared set-up for the end-to-end checks: a fake Shopify HTTP server (test/fake.js) and the helper
// running in Cloudflare's real local runtime (`wrangler dev`). Nothing here talks to the real store.
import http from 'node:http';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { FakeShopify } = await import(path.join(ROOT, 'test/fake.js'));

export const SECRET = 'shh-secret';
export const ADMIN = 'admin-key-0123456789';
export const SHOPD = 'ivy-test.myshopify.com';
export const SHOP_PORT = 8798;
export const HELPER_PORT = 8799;
export const H = `http://127.0.0.1:${HELPER_PORT}`;
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const until = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await wait(200); } return false; };

/** Start fake Shopify + wrangler dev. Returns { shop, hook, admin, stop, logs }. */
export async function start({ vars = {} } = {}) {
  const shop = new FakeShopify();
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    try {
      const r = await shop.fetch(`http://x${req.url}`, { method: req.method, body });
      res.writeHead(r.status, { 'Content-Type': 'application/json' });
      res.end(await r.text());
    } catch { req.socket.destroy(); } // simulates a lost reply
  });
  await new Promise((r) => server.listen(SHOP_PORT, '127.0.0.1', r));

  // Test-only secrets for the local runtime. Never put real values here; the file is deleted on stop.
  const devVars = path.join(ROOT, '.dev.vars');
  if (fs.existsSync(devVars)) throw new Error('.dev.vars already exists. Remove it first (it may hold real secrets).');
  fs.writeFileSync(devVars, `SHOPIFY_CLIENT_ID=id\nSHOPIFY_CLIENT_SECRET=${SECRET}\nADMIN_KEY=${ADMIN}\n`);
  const all = { SHOP: SHOPD, START_AT: '2026-11-01T00:00:00Z', DRY_RUN: 'false', LOCATION_ID: 'gid://shopify/Location/1', SHOPIFY_BASE_URL: `http://127.0.0.1:${SHOP_PORT}`, ...vars };
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-pack-stock-'));
  const wr = spawn('npx', ['wrangler', 'dev', '--port', String(HELPER_PORT), '--test-scheduled', '--persist-to', state, ...Object.entries(all).flatMap(([k, v]) => ['--var', `${k}:${v}`])], { cwd: ROOT, env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
  let logs = '';
  wr.stdout.on('data', (d) => { logs += d; });
  wr.stderr.on('data', (d) => { logs += d; });
  for (let i = 0; i < 60; i++) { try { await fetch(H); break; } catch { await wait(1000); } }

  const hook = (topic, payload, secret = SECRET) => {
    const body = JSON.stringify(payload);
    return fetch(`${H}/webhooks`, { method: 'POST', body, headers: { 'X-Shopify-Hmac-Sha256': crypto.createHmac('sha256', secret).update(body).digest('base64'), 'X-Shopify-Topic': topic, 'X-Shopify-Shop-Domain': SHOPD } });
  };
  const admin = (p, method = 'GET') => fetch(H + p, { method, headers: { Authorization: `Bearer ${ADMIN}` } }).then((r) => r.json());
  const stop = () => {
    wr.kill('SIGTERM');
    server.close();
    fs.rmSync(devVars, { force: true });
    fs.rmSync(state, { recursive: true, force: true });
  };
  return { shop, hook, admin, stop, logs: () => logs };
}

/** Tiny pass/fail reporter. */
export function reporter() {
  let fails = 0;
  let count = 0;
  const ok = (name, cond, extra = '') => { count++; if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ` - ${extra}` : ''}`); };
  const done = (logs = '') => {
    console.log(`\n${count - fails}/${count} passed`);
    if (fails && logs) console.log(logs.split('\n').filter((l) => /error|Error|✘/.test(l)).slice(-15).join('\n'));
    process.exit(fails ? 1 : 0);
  };
  return { ok, done, fail: () => { fails++; } };
}
