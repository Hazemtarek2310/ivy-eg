// TikTok Ads: report requests, mapping, 30-day pieces, the auth-code swap, and syncing into ad_insights (pretend TikTok).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-tiktok-test-'));
process.env.DATA_DIR = tmp;
const { connect, db } = await import('../server/db.js');
const { mapRow, chunks, testConnection, exchangeAuthCode, syncTikTok, ttGet } = await import('../server/integrations/tiktok.js');

before(async () => { await connect({ memory: true }); });
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const row = (campaign, day, spend, extra = {}) => ({ dimensions: { campaign_id: campaign, stat_time_day: `${day} 00:00:00` }, metrics: { campaign_name: `Camp ${campaign}`, spend: String(spend), impressions: '1000', reach: '600', clicks: '30', complete_payment: '2', total_complete_payment_rate: '40.5', ...extra } });

test('mapRow: money in piastres (converted), counts, the day', () => {
  assert.deepEqual(mapRow(row('77', '2026-11-03', 12.5), 50), {
    platform: 'tiktok', date: '2026-11-03', campaign_id: '77', campaign_name: 'Camp 77', spend: 62500, impressions: 1000, reach: 600, clicks: 30, purchases: 2, purchase_value: 202500,
  });
});

test('chunks: long ranges become 30-day pieces', () => {
  assert.deepEqual(chunks('2026-01-01', '2026-01-10'), [['2026-01-01', '2026-01-10']]);
  assert.deepEqual(chunks('2026-01-01', '2026-03-05'), [['2026-01-01', '2026-01-30'], ['2026-01-31', '2026-03-01'], ['2026-03-02', '2026-03-05']]);
});

test('ttGet: token in the header, lists as JSON, TikTok errors shown as they come', async () => {
  let seen;
  const ok = async (url, opts) => { seen = { url: new URL(url), opts }; return { ok: true, json: async () => ({ code: 0, message: 'OK', data: { list: [] } }) }; };
  await ttGet('/report/integrated/get/', { metrics: ['spend', 'clicks'], page: 1 }, 'tok', ok);
  assert.equal(seen.opts.headers['Access-Token'], 'tok');
  assert.deepEqual(JSON.parse(seen.url.searchParams.get('metrics')), ['spend', 'clicks']);
  const bad = async () => ({ ok: true, json: async () => ({ code: 40105, message: 'Access token is incorrect or has been revoked.' }) });
  await assert.rejects(ttGet('/x/', {}, 'tok', bad), /TikTok: Access token is incorrect or has been revoked\. \(code 40105\)/);
});

test('testConnection and exchangeAuthCode', async () => {
  const info = async () => ({ ok: true, json: async () => ({ code: 0, data: { list: [{ name: 'IVY', currency: 'EGP', status: 'STATUS_ENABLE' }] } }) });
  assert.deepEqual(await testConnection({ access_token: 't', advertiser_id: '123' }, info), { name: 'IVY', currency: 'EGP', status: 'STATUS_ENABLE' });
  const none = async () => ({ ok: true, json: async () => ({ code: 0, data: { list: [] } }) });
  await assert.rejects(testConnection({ access_token: 't', advertiser_id: '123' }, none), /cannot see that advertiser/);
  let body;
  const swap = async (url, opts) => { body = JSON.parse(opts.body); return { ok: true, json: async () => ({ code: 0, data: { access_token: 'long', advertiser_ids: [7001] } }) }; };
  assert.deepEqual(await exchangeAuthCode({ app_id: 'a', secret: 's', auth_code: 'c' }, swap), { access_token: 'long', advertiser_ids: ['7001'] });
  assert.deepEqual(body, { app_id: 'a', secret: 's', auth_code: 'c' });
});

test('syncTikTok: every page of every 30-day piece lands in ad_insights, again without duplicates', async () => {
  const calls = [];
  const fake = async (url) => {
    const u = new URL(url); calls.push(u);
    if (u.pathname.endsWith('/advertiser/info/')) return { ok: true, json: async () => ({ code: 0, data: { list: [{ name: 'IVY', currency: 'USD' }] } }) };
    const page = Number(u.searchParams.get('page'));
    const start = u.searchParams.get('start_date');
    const list = page === 1 ? [row('1', start, 10), row('2', start, 5)] : [row('3', start, 1)];
    return { ok: true, json: async () => ({ code: 0, data: { list, page_info: { page, total_page: 2 } } }) };
  };
  const creds = { access_token: 't', advertiser_id: '123', fx_rate: 50 };
  const out = await syncTikTok({ since: '2026-10-01', until: '2026-11-05', creds, fetchImpl: fake });
  assert.deepEqual(out, { rows: 6, currency: 'USD' }); // two 30-day pieces x two pages
  const reports = calls.filter((u) => u.pathname.endsWith('/report/integrated/get/'));
  assert.deepEqual(reports.map((u) => [u.searchParams.get('start_date'), u.searchParams.get('end_date'), u.searchParams.get('page')]),
    [['2026-10-01', '2026-10-30', '1'], ['2026-10-01', '2026-10-30', '2'], ['2026-10-31', '2026-11-05', '1'], ['2026-10-31', '2026-11-05', '2']]);
  assert.equal(reports[0].searchParams.get('data_level'), 'AUCTION_CAMPAIGN');
  const saved = await db.rows("select campaign_id, date::text d, spend from ad_insights where platform = 'tiktok' order by d, campaign_id");
  assert.equal(saved.length, 6);
  assert.equal(Number(saved[0].spend), 50000); // 10 USD x 50
  await syncTikTok({ since: '2026-10-01', until: '2026-11-05', creds, fetchImpl: fake });
  assert.equal((await db.one("select count(*)::int n from ad_insights where platform = 'tiktok'")).n, 6);
  const run = await db.one("select ok, stats from sync_runs where integration = 'tiktok' order by id desc limit 1");
  assert.equal(run.ok, true);
});

test('syncTikTok: an account in another currency without a rate stops with a clear message, and is logged', async () => {
  const fake = async () => ({ ok: true, json: async () => ({ code: 0, data: { list: [{ name: 'IVY', currency: 'USD' }] } }) });
  await assert.rejects(syncTikTok({ since: '2026-11-01', until: '2026-11-02', creds: { access_token: 't', advertiser_id: '1' }, fetchImpl: fake }), /exchange rate/);
  const run = await db.one("select ok, error from sync_runs where integration = 'tiktok' order by id desc limit 1");
  assert.equal(run.ok, false);
  assert.match(run.error, /exchange rate/);
});
