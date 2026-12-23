import express from 'express';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { db } from './db.js';
import { SESSION_COOKIE, userFromToken, hashPassword, randomPassword } from './auth.js';
import { HttpError } from './http.js';
import { cairoDate } from './money.js';
import { setSetting } from './settings.js';
import { orderMoneySettings } from './ordermoney.js';
import { migrateCouriersOnce } from './couriers.js';
import { SWITCH_KEY } from './costs.js';
import authRoutes from './routes/auth.js';
import moneyRoutes from './routes/money.js';
import commerceRoutes from './routes/commerce.js';
import opsRoutes from './routes/ops.js';
import booksRoutes from './routes/books.js';
import insightsRoutes from './routes/insights.js';
import shopifyRoutes from './routes/shopify.js';
import cronRoutes from './routes/cron.js';
import partnerRoutes from './routes/partners.js';
import adsRoutes from './routes/ads.js';
import orderMoneyRoutes from './routes/ordermoney.js';
import courierRoutes, { bostaWebhook } from './routes/couriers.js';
import whatsappRoutes from './routes/whatsapp.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/** First run: default categories, accounts, 3 equal partners and one owner login (printed once). */
export async function bootstrap({ log = console.log } = {}) {
  // Couriers: the live order money prices move into the courier tables once (server/couriers.js).
  await migrateCouriersOnce(orderMoneySettings);
  // Packs switch to their pieces' costs from a day: set once (on the first run of this version) to today, if absent.
  if (!(await db.one('select 1 as x from settings where key = $1', [SWITCH_KEY]))) await setSetting(SWITCH_KEY, cairoDate());
  const has = await db.one('select count(*)::int n from users');
  if (has.n) return null;
  const cats = [
    ['Ads & marketing', '#2563eb', 'opex'], ['Influencers & gifting', '#7c3aed', 'opex'], ['Photo & video shoots', '#db2777', 'opex'],
    ['Production (stock)', '#059669', 'inventory'], ['Packaging', '#0d9488', 'cogs'], ['Courier & delivery', '#d97706', 'cogs'],
    ['Website & apps', '#4f46e5', 'opex'], ['Salaries', '#dc2626', 'opex'], ['Rent & utilities', '#9333ea', 'opex'],
    ['Bank & payment fees', '#64748b', 'opex'], ['Legal & admin', '#475569', 'opex'], ['Other', '#6b7280', 'opex'],
  ];
  for (const [i, [name, color, type]] of cats.entries()) await db.query('insert into categories(name, color, pnl_type, sort) values ($1,$2,$3,$4)', [name, color, type, i]);
  const ids = [];
  for (const n of ['Partner 1', 'Partner 2', 'Partner 3']) ids.push((await db.one('insert into partners(name) values ($1) returning id', [n])).id);
  const plan = await db.one("insert into share_plans(effective_from, note) values ('2026-01-01', 'Equal split (default, edit in Partners)') returning id");
  for (const [i, id] of ids.entries()) await db.query('insert into share_plan_items(plan_id, partner_id, bp) values ($1,$2,$3)', [plan.id, id, 3333]);
  for (const [name, kind] of [['Bank account', 'bank'], ['InstaPay', 'instapay'], ['Courier (COD held)', 'courier'], ['Cash box', 'cash']]) await db.query('insert into accounts(name, kind) values ($1,$2)', [name, kind]);
  const email = (process.env.ADMIN_EMAIL || 'owner@ivy-wear.com').toLowerCase();
  const password = process.env.ADMIN_PASSWORD || randomPassword();
  await db.query("insert into users(email, name, role, partner_id, password_hash, must_change_password) values ($1,'Owner','owner',$2,$3,$4)", [email, ids[0], hashPassword(password), !process.env.ADMIN_PASSWORD]);
  log(`\n  IVY Admin first run. Sign in with:\n    email:    ${email}\n    password: ${password}\n  (shown only once; change it after signing in)\n`);
  return { email, password };
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });
  // Bosta's webhook: a server, not a signed-in browser, so it comes before the session and X-IVY-Admin checks, with
  // its own small body limit. It is checked by its own secret header instead (server/routes/couriers.js).
  app.post('/api/couriers/bosta/webhook', express.json({ limit: '64kb' }), bostaWebhook);
  app.use(express.json({
    limit: '6mb',
    verify: (req, _res, buf) => { req.rawBody = buf; },
  }));
  app.use(cookieParser());

  // CSRF: browsers only send our SameSite=strict cookie from our own pages, and every
  // state-changing request must also carry this header, which other sites cannot set.
  // Meta's WhatsApp webhook is the exception: it posts from Facebook, not from our admin.
  app.use('/api', (req, _res, next) => {
    const path = req.path || '';
    if (path === '/whatsapp/webhook' || path.endsWith('/whatsapp/webhook')) return next();
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && req.get('X-IVY-Admin') !== '1') return next(new HttpError(403, 'Missing request header'));
    next();
  });
  app.use('/api', async (req, _res, next) => {
    try { req.user = await userFromToken(req.cookies[SESSION_COOKIE]); next(); } catch (e) { next(e); }
  });
  app.use('/api', cronRoutes, authRoutes, moneyRoutes, commerceRoutes, opsRoutes, booksRoutes, insightsRoutes, shopifyRoutes, partnerRoutes, adsRoutes, orderMoneyRoutes, courierRoutes, whatsappRoutes);
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));

  const dist = path.join(here, '..', 'dist');
  if (fs.existsSync(dist)) {
    app.use(express.static(dist, { index: false, maxAge: '1h' }));
    app.get(/^(?!\/api).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    // Failed half-way through a streamed download: cut it off so nobody keeps a broken file.
    if (res.headersSent) { console.error(err); res.destroy(err); return; }
    const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
    if (status >= 500) console.error(err);
    const pgMsg = err.code === '23503' ? 'That item is linked to other records' : err.code === '23505' ? 'That already exists' : err.code === '23514' ? 'Some values are not allowed together' : null;
    res.status(status).json({ error: status >= 500 && !pgMsg ? 'Something went wrong on the server' : pgMsg || err.message, details: err.details });
  });
  return app;
}
