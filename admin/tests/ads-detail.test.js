// Ads detail from Meta: mapping of one insights row, and the request adsDetail builds (pretend Meta, no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapDetail, adsDetail } from '../server/integrations/meta.js';

const row = {
  campaign_id: '11', campaign_name: 'Drop 3', adset_id: '22', adset_name: 'Cairo 18-34', ad_id: '33', ad_name: 'Video A',
  spend: '100.50', impressions: '20000', reach: '8000', frequency: '2.5', clicks: '500', inline_link_clicks: '400',
  actions: [{ action_type: 'landing_page_view', value: '300' }, { action_type: 'omni_add_to_cart', value: '40' }, { action_type: 'add_to_cart', value: '39' },
    { action_type: 'omni_initiated_checkout', value: '12' }, { action_type: 'omni_purchase', value: '5' }, { action_type: 'video_view', value: '7000' }],
  action_values: [{ action_type: 'omni_purchase', value: '250.25' }],
  video_thruplay_watched_actions: [{ action_type: 'video_view', value: '1500' }],
};

test('mapDetail: funnel counts, money in piastres (converted), and the ratios', () => {
  const m = mapDetail(row, 50); // ad account in USD at 50 EGP
  assert.equal(m.spend, 502500); // 100.50 USD = 5,025 EGP
  assert.equal(m.purchase_value, 1251250);
  assert.deepEqual([m.impressions, m.reach, m.frequency, m.clicks, m.link_clicks], [20000, 8000, 2.5, 500, 400]);
  assert.deepEqual([m.landing_page_views, m.add_to_cart, m.checkouts, m.purchases], [300, 40, 12, 5]); // omni_ first, never added twice
  assert.deepEqual([m.video_views, m.thruplays], [7000, 1500]);
  assert.equal(m.ctr, 0.02);
  assert.equal(m.cpc, Math.round(502500 / 400));
  assert.equal(m.cpm, Math.round((502500 / 20000) * 1000));
  assert.equal(m.cost_per_purchase, 100500);
  assert.equal(m.roas, 1251250 / 502500);
  const empty = mapDetail({ spend: '0' });
  assert.deepEqual([empty.ctr, empty.cpc, empty.cpm, empty.cost_per_purchase, empty.roas], [null, null, null, null, null]);
  assert.equal(mapDetail({ ...row, publisher_platform: 'instagram', age: '18-24', gender: 'female' }).publisher_platform, 'instagram');
});

test('adsDetail: asks Meta for the right level, filter and breakdown, and adds the ad pictures', async () => {
  const calls = [];
  const fake = async (url) => {
    calls.push(url);
    const u = new URL(url);
    let body;
    if (u.pathname.endsWith('/act_123')) body = { name: 'IVY', currency: 'EGP', account_status: 1 };
    else if (u.pathname.endsWith('/insights')) body = { data: [{ ...row, ad_id: '33', spend: '10' }, { ...row, ad_id: '34', spend: '90' }] };
    else body = { 33: { effective_status: 'ACTIVE', creative: { thumbnail_url: 'https://x/33.jpg', title: 'T' } }, 34: { effective_status: 'PAUSED', creative: { image_url: 'https://x/34.jpg' } } };
    return { ok: true, json: async () => body };
  };
  const out = await adsDetail({ creds: { access_token: 'tok', ad_account_id: '123' }, since: '2026-11-01', until: '2026-11-17', level: 'ad', campaignId: '11', fetchImpl: fake });
  assert.equal(out.currency, 'EGP');
  assert.deepEqual(out.rows.map((r) => [r.ad_id, r.spend, r.status, r.thumbnail]), [['34', 9000, 'PAUSED', 'https://x/34.jpg'], ['33', 1000, 'ACTIVE', 'https://x/33.jpg']]);
  const q = new URL(calls[1]).searchParams;
  assert.equal(q.get('level'), 'ad');
  assert.deepEqual(JSON.parse(q.get('filtering')), [{ field: 'campaign.id', operator: 'EQUAL', value: '11' }]);
  assert.deepEqual(JSON.parse(q.get('time_range')), { since: '2026-11-01', until: '2026-11-17' });
  assert.equal(new URL(calls[2]).searchParams.get('ids'), '34,33');
  assert.ok(q.get('fields').startsWith('campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend'));

  calls.length = 0;
  await adsDetail({ creds: { access_token: 'tok', ad_account_id: 'act_123' }, since: '2026-11-01', until: '2026-11-17', level: 'account', breakdown: 'age_gender', fetchImpl: fake });
  assert.equal(new URL(calls[1]).searchParams.get('breakdowns'), 'age,gender');
  assert.equal(calls.length, 2); // no picture lookup for breakdowns
  assert.ok(new URL(calls[1]).searchParams.get('fields').startsWith('spend,')); // no id fields at account level
  calls.length = 0;
  await adsDetail({ creds: { access_token: 'tok', ad_account_id: '123' }, since: '2026-11-01', until: '2026-11-17', level: 'campaign', fetchImpl: fake });
  assert.ok(new URL(calls[1]).searchParams.get('fields').startsWith('campaign_id,campaign_name,spend'));
});

test('adsDetail: an account in another currency needs the exchange rate', async () => {
  const fake = async () => ({ ok: true, json: async () => ({ name: 'IVY', currency: 'USD' }) });
  await assert.rejects(adsDetail({ creds: { access_token: 't', ad_account_id: '1' }, since: '2026-11-01', until: '2026-11-02', fetchImpl: fake }), /exchange rate/);
});
