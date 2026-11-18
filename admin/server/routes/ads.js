// Ads detail: read live from Meta for the chosen dates (campaign -> ad set -> ad, and splits by platform, placement,
// age & gender, device). Nothing is stored; answers are kept 10 minutes per server instance to stay fast and polite.
import { Router } from 'express';
import { h, need, bad, range } from '../http.js';
import { cairoDate } from '../money.js';
import { getSecret } from '../settings.js';
import { adsDetail, LEVELS, BREAKDOWNS } from '../integrations/meta.js';

const r = Router();
const cache = new Map(); // key -> { at, value }
const TTL = 10 * 60_000;
const ID = /^\d{1,30}$/;

r.get('/ads/detail', need('marketing:read'), h(async (req) => {
  const { from, to } = range(req, cairoDate());
  const level = req.query.level || 'campaign';
  if (!LEVELS.includes(level)) throw bad(`level must be one of: ${LEVELS.join(', ')}`);
  const breakdown = req.query.breakdown || null;
  if (breakdown && !BREAKDOWNS[breakdown]) throw bad(`breakdown must be one of: ${Object.keys(BREAKDOWNS).join(', ')}`);
  const campaignId = req.query.campaign_id || null, adsetId = req.query.adset_id || null;
  if ((campaignId && !ID.test(campaignId)) || (adsetId && !ID.test(adsetId))) throw bad('Unknown campaign or ad set');
  const creds = await getSecret('meta');
  if (!creds?.access_token || !creds?.ad_account_id) return { connected: false, from, to, rows: [] };
  const key = JSON.stringify([creds.ad_account_id, creds.fx_rate, from, to, level, campaignId, adsetId, breakdown]);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL && req.query.fresh !== '1') return hit.value;
  let out;
  try {
    out = await adsDetail({ creds, since: from, until: to, level, campaignId, adsetId, breakdown });
  } catch (e) {
    throw bad(e.message.startsWith('Meta') || e.message.startsWith('The ad account') ? e.message : `Meta: ${e.message}`);
  }
  const value = { connected: true, from, to, level, breakdown, ...out };
  if (cache.size > 200) cache.clear();
  cache.set(key, { at: Date.now(), value });
  return value;
}));

export default r;
