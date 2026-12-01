// TikTok Ads (TikTok API for Business, v1.3) adapter. Read-only: daily spend and results per campaign.
// Settings secret 'tiktok' = { access_token, advertiser_id, fx_rate }.
// Note: TikTok's docs only render in a browser, so the request shapes here follow TikTok's official SDK and
// common use; every TikTok error message is shown as it comes, so a wrong field shows up at the first connection.
import { db } from '../db.js';
import { getSecret } from '../settings.js';

export const TT = 'https://business-api.tiktok.com/open_api/v1.3';
// Purchases reported by the TikTok pixel / events: count and total value.
export const METRICS = ['campaign_name', 'spend', 'impressions', 'reach', 'clicks', 'complete_payment', 'total_complete_payment_rate'];
const MAX_DAYS = 30; // TikTok limits daily-breakdown reports to 30 days per request

/** GET with the token header; list parameters are sent as JSON arrays. Throws TikTok's own message on errors. */
export async function ttGet(path, params, token, fetchImpl = fetch) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null) q.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  const res = await fetchImpl(`${TT}${path}?${q}`, { headers: { 'Access-Token': token } });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || (j.code != null && j.code !== 0)) throw new Error(`TikTok: ${j.message || `error ${res.status}`}${j.code ? ` (code ${j.code})` : ''}`);
  return j.data || {};
}

/** Check the token and advertiser: returns { name, currency }. */
export async function testConnection(c, fetchImpl = fetch) {
  const d = await ttGet('/advertiser/info/', { advertiser_ids: [String(c.advertiser_id)], fields: ['name', 'currency', 'status'] }, c.access_token, fetchImpl);
  const a = (d.list || [])[0];
  if (!a) throw new Error('TikTok: this token cannot see that advertiser id. Check the id, and that the advertiser authorised your app.');
  return { name: a.name || null, currency: a.currency || null, status: a.status || null };
}

/** Swap the auth code from TikTok's authorisation page for an access token (and the advertisers it covers). */
export async function exchangeAuthCode({ app_id, secret, auth_code }, fetchImpl = fetch) {
  const res = await fetchImpl(`${TT}/oauth2/access_token/`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ app_id, secret, auth_code }) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || (j.code != null && j.code !== 0) || !j.data?.access_token) throw new Error(`TikTok: ${j.message || 'the auth code was not accepted'} (codes work once and only for a short time; make a new one)`);
  return { access_token: j.data.access_token, advertiser_ids: (j.data.advertiser_ids || []).map(String) };
}

const addDays = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
/** Pure: split a date range into pieces of at most `days` days. */
export function chunks(since, until, days = MAX_DAYS) {
  const out = [];
  for (let a = since; a <= until; a = addDays(a, days)) { const b = addDays(a, days - 1); out.push([a, b < until ? b : until]); }
  return out;
}

/** Pure: one report row -> an ad_insights row. fx = EGP per 1 unit of the advertiser's currency. */
export function mapRow(r, fx = 1) {
  const d = r.dimensions || {}, m = r.metrics || {};
  const egp = (x) => Math.round(Number(x || 0) * fx * 100);
  return {
    platform: 'tiktok', date: String(d.stat_time_day || '').slice(0, 10), campaign_id: String(d.campaign_id), campaign_name: m.campaign_name || null,
    spend: egp(m.spend), impressions: Number(m.impressions || 0), reach: Number(m.reach || 0), clicks: Number(m.clicks || 0),
    purchases: Math.round(Number(m.complete_payment || 0)), purchase_value: egp(m.total_complete_payment_rate),
  };
}

/** Daily campaign rows for a range (any length): split into 30-day requests, every page. */
export async function fetchDaily(c, since, until, fetchImpl = fetch) {
  const rows = [];
  for (const [a, b] of chunks(since, until)) {
    for (let page = 1, total = 1; page <= total && page <= 50; page++) {
      const d = await ttGet('/report/integrated/get/', {
        advertiser_id: String(c.advertiser_id), report_type: 'BASIC', data_level: 'AUCTION_CAMPAIGN',
        dimensions: ['campaign_id', 'stat_time_day'], metrics: METRICS, start_date: a, end_date: b, page, page_size: 1000,
      }, c.access_token, fetchImpl);
      rows.push(...(d.list || []));
      total = d.page_info?.total_page || 1;
    }
  }
  return rows;
}

/** Sync TikTok spend into ad_insights (same table as Meta, platform 'tiktok'), logged in sync_runs. */
export async function syncTikTok({ since, until, fetchImpl = fetch, creds } = {}) {
  const c = creds || await getSecret('tiktok');
  if (!c?.access_token || !c?.advertiser_id) throw new Error('TikTok Ads is not connected. Add it in Settings → Integrations.');
  const run = await db.one("insert into sync_runs(integration) values ('tiktok') returning id");
  try {
    const acc = await testConnection(c, fetchImpl);
    const fx = !acc.currency || acc.currency === 'EGP' ? 1 : Number(c.fx_rate);
    if (!fx || fx <= 0) throw new Error(`The TikTok ad account is in ${acc.currency}. Set the exchange rate (EGP per 1 ${acc.currency}) in Settings → Integrations.`);
    let rows = 0;
    for (const r of await fetchDaily(c, since, until, fetchImpl)) {
      const m = mapRow(r, fx);
      if (!m.date || !m.campaign_id || m.campaign_id === 'undefined') continue;
      await db.query(`insert into ad_insights(platform, date, campaign_id, campaign_name, spend, impressions, reach, clicks, purchases, purchase_value, source)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'api') on conflict (platform, date, campaign_id) do update set campaign_name=coalesce(excluded.campaign_name, ad_insights.campaign_name), spend=excluded.spend,
        impressions=excluded.impressions, reach=excluded.reach, clicks=excluded.clicks, purchases=excluded.purchases, purchase_value=excluded.purchase_value, source='api'`,
      [m.platform, m.date, m.campaign_id, m.campaign_name, m.spend, m.impressions, m.reach, m.clicks, m.purchases, m.purchase_value]);
      rows++;
    }
    await db.query('update sync_runs set finished_at = now(), ok = true, stats = $1 where id = $2', [JSON.stringify({ rows, currency: acc.currency }), run.id]);
    return { rows, currency: acc.currency };
  } catch (e) {
    await db.query('update sync_runs set finished_at = now(), ok = false, error = $1 where id = $2', [e.message, run.id]);
    throw e;
  }
}
