// Browser check of the screen (Shopify admin → Apps → IVY pack stock) in Cloudflare's local runtime.
// App Bridge is replaced by a stub that hands out real, freshly signed session tokens.
// Needs Google Chrome (or set CHROME_PATH). Screenshots go to test/e2e/shots/. Run: npm run test:screen
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { start, reporter, until, wait, H, SECRET, SHOPD, ROOT } from './harness.mjs';

const { packAttrs } = await import('../fake.js');
const { signSessionToken } = await import('../../src/auth.js');
const SHOTS = path.join(ROOT, 'test/e2e/shots');
fs.mkdirSync(SHOTS, { recursive: true });
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const mint = () => { const t = Math.floor(Date.now() / 1000); return signSessionToken({ iss: `https://${SHOPD}/admin`, dest: `https://${SHOPD}`, aud: 'id', sub: '42', exp: t + 60, nbf: t - 1, iat: t - 1, jti: crypto.randomUUID(), sid: 's' }, SECRET); };
// Cairo wall-clock "YYYY-MM-DDTHH:mm" for the start-time input, `days` from now.
const cairoInput = (days) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(Date.now() + days * 86400_000)).replace(' ', 'T');

const { ok, done, fail } = reporter();
const env = await start();
const { shop, hook, admin } = env;
const b = await puppeteer.launch({ executablePath: CHROME, headless: 'new' });

try {
  // Data: three pack orders (one later cancelled) and one with an unknown boxer.
  const now = new Date().toISOString();
  const orders = [
    ['gid://shopify/Order/11', ['Black Essential Basics (Black / M)', 'Black Essential Basics (Black / M)', 'Pink Cotton Candy (Pink / S)']],
    ['gid://shopify/Order/12', ['White Essential Basics (White / L)', 'Blue Cotton Candy (Blue / M)', 'Orange Tropical Society (Orange / S)', 'Black Essential Basics (Black / L)']],
    ['gid://shopify/Order/13', ['Pink Cotton Candy (Pink / M)', 'Blue Cotton Candy (Blue / S)', 'White Essential Basics (White / M)']],
    ['gid://shopify/Order/14', ['Black Essential Basics (Black / M)', 'Green Mystery (Green / M)', 'Pink Cotton Candy (Pink / S)']],
  ];
  for (const [id, items] of orders) {
    shop.addOrder({ id, createdAt: now, lines: [{ customAttributes: packAttrs(...items) }] });
    await hook('orders/create', { id: Number(id.split('/').pop()), admin_graphql_api_id: id, created_at: now });
  }
  await until(() => shop.applied >= 3);
  shop.cancel('gid://shopify/Order/13');
  await hook('orders/cancelled', { id: 13 });
  await until(() => shop.applied >= 4);
  ok('seed: 3 packs off, 1 cancelled back, 1 not handled', shop.applied === 4 && shop.level('Black Essential Basics', 'M') === 8 && shop.level('Pink Cotton Candy', 'M') === 10);

  // Opened outside Shopify admin (no App Bridge).
  const raw = await b.newPage();
  await raw.setRequestInterception(true);
  raw.on('request', (r) => (r.url().startsWith('https://cdn.shopify.com/') ? r.respond({ status: 200, contentType: 'text/javascript', body: '' }) : r.continue()));
  await raw.goto(`${H}/app`, { waitUntil: 'networkidle0' });
  ok('outside Shopify admin: tells you where to open it', /Open this from Shopify/.test(await raw.evaluate(() => document.body.innerText)));
  await raw.close();

  // Inside the admin (App Bridge stub).
  const p = await b.newPage();
  await p.setViewport({ width: 1280, height: 900 });
  const errs = [];
  p.on('pageerror', (e) => errs.push(`pageerror: ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/409|Conflict/.test(m.text())) errs.push(m.text()); });
  const dialogs = [];
  p.on('dialog', (d) => { dialogs.push(d.message()); d.dismiss(); }); // the screen must never use pop-ups
  await p.exposeFunction('__mint', mint);
  await p.setRequestInterception(true);
  p.on('request', (r) => (r.url() === 'https://cdn.shopify.com/shopifycloud/app-bridge.js'
    ? r.respond({ status: 200, contentType: 'text/javascript', body: 'window.shopify = { idToken: () => window.__mint(), toast: { show: (m) => { window.__toasts = (window.__toasts || []).concat(m); } } };' })
    : r.continue()));
  await p.goto(`${H}/app`, { waitUntil: 'networkidle0' });
  await wait(700);
  const txt = () => p.evaluate(() => document.body.innerText);
  const click = (sel, t) => p.evaluate((sel, t) => { const el = [...document.querySelectorAll(sel)].find((e) => e.textContent.trim().toLowerCase().includes(t.toLowerCase()) && !e.disabled); if (el) { el.click(); return true; } return false; }, sel, t);

  // Overview
  const t0 = await txt();
  ok('status shows Live, location and refund rule', /Live/.test(t0) && /Shop location/.test(t0) && /Restock items/.test(t0));
  const stats = await p.$$eval('.stat .v', (els) => els.map((e) => e.textContent));
  ok('overview numbers', JSON.stringify(stats) === JSON.stringify(['3', '10', '3', '7']), JSON.stringify(stats));
  ok('chart drawn', (await p.$$('.chart .bar')).length >= 1);
  const bb = await (await p.$$('.chart rect')).at(-1).boundingBox();
  await p.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
  await wait(250);
  ok('hover tooltip', await p.$eval('.tip', (e) => e.classList.contains('on') && /taken off/.test(e.textContent)));
  ok('tooltip stays inside the chart', await p.$eval('.tip', (e) => { const a = e.getBoundingClientRect(); const c = e.parentElement.getBoundingClientRect(); return a.right <= c.right + 1 && a.left >= c.left - 1; }));
  ok('most picked list', (await p.$eval('.hbar .name', (e) => e.textContent)) === 'Black Essential Basics (Black / M)' && (await p.$$('.hbar .fill')).length >= 3 && !/object HTML/.test(await txt()));
  ok('size split', (await p.$$('.share div')).length === 3);
  await p.screenshot({ path: path.join(SHOTS, 'overview.png'), fullPage: true });
  await click('.linkbtn', 'Show as table'); await wait(200);
  ok('table view', (await p.$$('.card table tbody tr')).length >= 1);
  await click('.seg button', '7 days'); await wait(600);
  ok('period switch', /last 7 days/.test(await txt()));

  // Needs a look
  ok('needs-a-look count', (await p.$eval('#look-count', (e) => e.textContent)) === '1');
  await click('.tab', 'Needs a look'); await wait(400);
  ok('shows the reason and the order link', /Green Mystery/.test(await txt()) && (await p.$eval('.look a', (a) => a.href)) === 'https://admin.shopify.com/store/ivy-test/orders/14');
  ok('order link opens the full admin window', (await p.$eval('.look a', (a) => a.target)) === '_top');
  await p.screenshot({ path: path.join(SHOTS, 'needs-a-look.png'), fullPage: true });
  await click('.look .btn', 'I fixed it by hand'); await wait(300);
  ok('fixed-by-hand asks on the page first', /leave the whole order alone/.test(await txt()) && (await p.$eval('#look-count', (e) => e.textContent)) === '1');
  await click('.look .btn', 'Cancel'); await wait(200);
  ok('cancel keeps it', /I fixed it by hand/.test(await txt()));
  await click('.look .btn', 'I fixed it by hand'); await wait(200);
  await click('.look .btn', 'Yes, I fixed it'); await wait(900);
  ok('confirming clears it', (await p.$eval('#look-count', (e) => e.textContent)) === '0' && /All clear/.test(await txt()));

  // History
  await click('.tab', 'History'); await wait(400);
  const rows = await p.$$eval('tbody tr', (r) => r.length);
  const th = await txt();
  ok('history lists changes', rows >= 4 && /Stock changed/i.test(th) && /Fixed by hand/i.test(th), `${rows} rows`);
  ok('history chips', /Black Essential Basics \(Black \/ M\) -2/.test(th));
  await p.screenshot({ path: path.join(SHOTS, 'history.png'), fullPage: true });

  // Settings
  await click('.tab', 'Settings'); await wait(400);
  await p.screenshot({ path: path.join(SHOTS, 'settings.png'), fullPage: true });
  ok('once live, Preview is not offered', !(await p.$('input[name="mode"][value="preview"]')) && /use Paused/.test(await txt()));
  await p.evaluate(() => document.querySelector('input[name="mode"][value="paused"]').click()); await wait(800);
  ok('pause', /Paused/.test(await p.$eval('.pill', (e) => e.textContent)));
  shop.addOrder({ id: 'gid://shopify/Order/15', createdAt: new Date().toISOString(), lines: [{ customAttributes: packAttrs('Orange Tropical Society (Orange / M)') }] });
  await hook('orders/create', { id: 15, created_at: new Date().toISOString() });
  await wait(1500);
  ok('paused: order waits, stock untouched', shop.level('Orange Tropical Society', 'M') === 10);
  await click('.btn', 'Resume'); await wait(400);
  ok('resume: the waiting order is handled', await until(() => shop.level('Orange Tropical Society', 'M') === 9));
  await wait(300);
  ok('back to Live', /Live/.test(await p.$eval('.pill', (e) => e.textContent)));
  await click('.tab', 'Settings'); await wait(300);
  await p.evaluate(() => document.querySelector('input[name="refund"][value="always"]').click()); await wait(800);
  ok('refund rule saved', /every refund puts boxers back/.test(await txt()));
  await p.evaluate((v) => { document.querySelector('input[type="datetime-local"]').value = v; }, cairoInput(-60));
  await click('.btn', 'Save start'); await wait(800);
  ok('an earlier start asks to confirm', await p.evaluate(() => [...document.querySelectorAll('label.row')].some((l) => l.style.display === 'flex')));
  ok('the reason shows on the page', /earlier start would also take boxers off/.test(await p.$eval('#msg', (e) => e.textContent)));
  const later = cairoInput(20);
  await p.evaluate((v) => { document.querySelector('input[type="datetime-local"]').value = v; }, later);
  await click('.btn', 'Save start'); await wait(800);
  const st = await admin('/status');
  const shown = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(st.config.start)).replace(' ', 'T');
  ok('a later start is saved in Cairo time', shown === later, `${st.config.start} = ${shown}`);
  ok('no browser errors', errs.length === 0, errs.join(' | '));
  ok('no pop-ups used', dialogs.length === 0, dialogs.join(' | '));

  // Brand rule: black, white and greys only.
  const hued = await p.evaluate(() => {
    const bad = [];
    const sat = (c) => { const m = c.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)/); if (!m) return 0; const v = [m[1], m[2], m[3]].map(Number); return Math.max(...v) - Math.min(...v); };
    for (const el of document.querySelectorAll('*')) { const cs = getComputedStyle(el); for (const k of ['color', 'backgroundColor', 'borderTopColor', 'fill']) if (sat(cs[k]) > 6) bad.push(`${el.tagName}.${el.className} ${k}=${cs[k]}`); }
    return bad.slice(0, 5);
  });
  ok('monochrome only', hued.length === 0, hued.join(' | '));

  // Phone width
  await p.setViewport({ width: 390, height: 844 });
  await click('.tab', 'Overview'); await wait(700);
  const over = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok('phone: no sideways scrolling', over <= 0, `${over}px`);
  await p.screenshot({ path: path.join(SHOTS, 'phone.png'), fullPage: true });
} catch (e) {
  fail(); console.log('ERROR', e);
} finally {
  await b.close();
  env.stop();
  done(env.logs());
}
