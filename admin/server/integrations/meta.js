// Meta (Facebook / Instagram) Marketing API adapter. Read-only: ads_read is enough.
import { db } from '../db.js';
import { getSecret } from '../settings.js';

export const GRAPH = `https://graph.facebook.com/${process.env.META_API_VERSION || 'v23.0'}`;
const PURCHASE_TYPES = ['omni_purchase', 'purchase', 'offsite_conversion.fb_pixel_purchase'];

const pick = (list, types) => {
  for (const t of types) { const a = (list || []).find((x) => x.action_type === t); if (a) return Number(a.value); }
  return 0;
};

/** Map one insights row (level=campaign, time_increment=1). fx = EGP per 1 unit of the ad account currency. */
export function mapInsight(row, fx = 1) {
  const egp = (x) => Math.round(Number(x || 0) * fx * 100);
  return {
    platform: 'meta', date: row.date_start, campaign_id: row.campaign_id, campaign_name: row.campaign_name,
    spend: egp(row.spend), impressions: Number(row.impressions || 0), reach: Number(row.reach || 0), clicks: Number(row.clicks || 0),
    purchases: Math.round(pick(row.actions, PURCHASE_TYPES)), purchase_value: egp(pick(row.action_values, PURCHASE_TYPES)),
  };
}

async function get(url, fetchImpl) {
  const res = await fetchImpl(url);
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.error) throw new Error(`Meta: ${j.error?.message || res.status}`);
  return j;
}

export async function testConnection(c, fetchImpl = fetch) {
  const id = c.ad_account_id.startsWith('act_') ? c.ad_account_id : `act_${c.ad_account_id}`;
  return get(`${GRAPH}/${id}?fields=name,currency,account_status&access_token=${encodeURIComponent(c.access_token)}`, fetchImpl);
}

export async function syncMeta({ since, until, fetchImpl = fetch, creds } = {}) {
  const c = creds || await getSecret('meta');
  if (!c?.access_token || !c?.ad_account_id) throw new Error('Meta Ads is not connected. Add it in Settings → Integrations.');
  const run = await db.one("insert into sync_runs(integration) values ('meta') returning id");
  try {
    const acc = await testConnection(c, fetchImpl);
    const fx = acc.currency === 'EGP' ? 1 : Number(c.fx_rate);
    if (!fx || fx <= 0) throw new Error(`The ad account is in ${acc.currency}. Set the exchange rate (EGP per 1 ${acc.currency}) in Settings → Integrations.`);
    const id = c.ad_account_id.startsWith('act_') ? c.ad_account_id : `act_${c.ad_account_id}`;
    const params = new URLSearchParams({
      level: 'campaign', time_increment: '1', limit: '500', access_token: c.access_token,
      fields: 'campaign_id,campaign_name,spend,impressions,reach,clicks,actions,action_values',
      time_range: JSON.stringify({ since, until }),
    });
    let url = `${GRAPH}/${id}/insights?${params}`;
    let rows = 0;
    while (url) {
      const j = await get(url, fetchImpl);
      for (const r of j.data || []) {
        const m = mapInsight(r, fx);
        await db.query(`insert into ad_insights(platform, date, campaign_id, campaign_name, spend, impressions, reach, clicks, purchases, purchase_value, source)
          values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'api') on conflict (platform, date, campaign_id) do update set campaign_name=excluded.campaign_name, spend=excluded.spend,
          impressions=excluded.impressions, reach=excluded.reach, clicks=excluded.clicks, purchases=excluded.purchases, purchase_value=excluded.purchase_value, source='api'`,
        [m.platform, m.date, m.campaign_id, m.campaign_name, m.spend, m.impressions, m.reach, m.clicks, m.purchases, m.purchase_value]);
        rows++;
      }
      url = j.paging?.next || null;
    }
    await db.query('update sync_runs set finished_at = now(), ok = true, stats = $1 where id = $2', [JSON.stringify({ rows, currency: acc.currency }), run.id]);
    return { rows, currency: acc.currency };
  } catch (e) {
    await db.query('update sync_runs set finished_at = now(), ok = false, error = $1 where id = $2', [e.message, run.id]);
    throw e;
  }
}

// ---------------- Ads detail (read live from Meta for the chosen dates; nothing is stored) ----------------
// Campaign -> ad set -> ad drill-down with the funnel, and splits by where the ads ran and who saw them.
const ATC_TYPES = ['omni_add_to_cart', 'add_to_cart', 'offsite_conversion.fb_pixel_add_to_cart'];
const CHECKOUT_TYPES = ['omni_initiated_checkout', 'initiate_checkout', 'offsite_conversion.fb_pixel_initiate_checkout'];
const LPV_TYPES = ['landing_page_view', 'omni_landing_page_view'];
const METRIC_FIELDS = 'spend,impressions,reach,frequency,clicks,inline_link_clicks,actions,action_values,video_thruplay_watched_actions';
const LEVEL_FIELDS = { account: '', campaign: 'campaign_id,campaign_name,', adset: 'campaign_id,campaign_name,adset_id,adset_name,', ad: 'campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,' };
/** The fields to ask for at one level: only the names that exist at that level, then the numbers. */
export const detailFields = (level) => `${LEVEL_FIELDS[level] ?? ''}${METRIC_FIELDS}`;
export const LEVELS = ['account', 'campaign', 'adset', 'ad'];
export const BREAKDOWNS = { platform: 'publisher_platform', placement: 'publisher_platform,platform_position', age_gender: 'age,gender', device: 'impression_device' };

/** Pure: one insights row (any level or breakdown) -> numbers in piastres (EGP) with the ratios worked out. */
export function mapDetail(row, fx = 1) {
  const egp = (x) => Math.round(Number(x || 0) * fx * 100);
  const spend = egp(row.spend);
  const impressions = Number(row.impressions || 0);
  const linkClicks = Number(row.inline_link_clicks || 0);
  const purchases = Math.round(pick(row.actions, PURCHASE_TYPES));
  const value = egp(pick(row.action_values, PURCHASE_TYPES));
  const out = {
    campaign_id: row.campaign_id ?? null, campaign_name: row.campaign_name ?? null, adset_id: row.adset_id ?? null, adset_name: row.adset_name ?? null,
    ad_id: row.ad_id ?? null, ad_name: row.ad_name ?? null,
    spend, impressions, reach: Number(row.reach || 0), frequency: row.frequency != null ? Number(row.frequency) : null,
    clicks: Number(row.clicks || 0), link_clicks: linkClicks,
    landing_page_views: Math.round(pick(row.actions, LPV_TYPES)), add_to_cart: Math.round(pick(row.actions, ATC_TYPES)),
    checkouts: Math.round(pick(row.actions, CHECKOUT_TYPES)), purchases, purchase_value: value,
    video_views: Math.round(pick(row.actions, ['video_view'])), thruplays: Math.round(pick(row.video_thruplay_watched_actions, ['video_view'])),
    ctr: impressions ? linkClicks / impressions : null,
    cpc: linkClicks ? Math.round(spend / linkClicks) : null,
    cpm: impressions ? Math.round((spend / impressions) * 1000) : null,
    cost_per_purchase: purchases ? Math.round(spend / purchases) : null,
    roas: spend ? value / spend : null,
  };
  for (const k of ['publisher_platform', 'platform_position', 'age', 'gender', 'impression_device']) if (row[k] != null) out[k] = row[k];
  return out;
}

const accountId = (c) => (c.ad_account_id.startsWith('act_') ? c.ad_account_id : `act_${c.ad_account_id}`);
const fxFor = (acc, c) => {
  const fx = acc.currency === 'EGP' ? 1 : Number(c.fx_rate);
  if (!fx || fx <= 0) throw new Error(`The ad account is in ${acc.currency}. Set the exchange rate (EGP per 1 ${acc.currency}) in Settings → Integrations.`);
  return fx;
};

async function allPages(url, fetchImpl) {
  const out = [];
  for (let page = 0; url && page < 20; page++) { const j = await get(url, fetchImpl); out.push(...(j.data || [])); url = j.paging?.next || null; }
  return out;
}

/**
 * Insights for a date range at one level (account | campaign | adset | ad), optionally inside one campaign or ad set,
 * or split by a breakdown (platform | placement | age_gender | device). Rows are sorted by spend, biggest first.
 */
export async function adsDetail({ creds, since, until, level = 'campaign', campaignId = null, adsetId = null, breakdown = null, fetchImpl = fetch }) {
  const c = creds;
  const acc = await testConnection(c, fetchImpl);
  const fx = fxFor(acc, c);
  const filtering = [];
  if (campaignId) filtering.push({ field: 'campaign.id', operator: 'EQUAL', value: String(campaignId) });
  if (adsetId) filtering.push({ field: 'adset.id', operator: 'EQUAL', value: String(adsetId) });
  const params = new URLSearchParams({ level, limit: '500', access_token: c.access_token, fields: detailFields(level), time_range: JSON.stringify({ since, until }) });
  if (filtering.length) params.set('filtering', JSON.stringify(filtering));
  if (breakdown) params.set('breakdowns', BREAKDOWNS[breakdown]);
  const rows = (await allPages(`${GRAPH}/${accountId(c)}/insights?${params}`, fetchImpl)).map((r) => mapDetail(r, fx)).sort((a, b) => b.spend - a.spend);
  if (level === 'ad' && !breakdown && rows.length) {
    // Picture, status and text of each ad (50 ids per request).
    const ids = rows.map((r) => r.ad_id).filter(Boolean);
    for (let i = 0; i < ids.length; i += 50) {
      const q = new URLSearchParams({ ids: ids.slice(i, i + 50).join(','), fields: 'effective_status,creative{thumbnail_url,image_url,title,body}', access_token: c.access_token });
      const j = await get(`${GRAPH}/?${q}`, fetchImpl);
      for (const r of rows) {
        const a = j[r.ad_id];
        if (a) Object.assign(r, { status: a.effective_status || null, thumbnail: a.creative?.thumbnail_url || a.creative?.image_url || null, title: a.creative?.title || null, body: a.creative?.body || null });
      }
    }
  }
  return { currency: acc.currency, fx, rows };
}
