import { useState } from 'react';
import { useApi, money, num, pct, ratio, qs } from '../lib.js';
import { Card, Stat, Badge, Empty, Loading, ErrorBox, Seg, Table } from '../ui.jsx';
import { HBars } from '../charts.jsx';

const SPLITS = [
  { value: 'platform', label: 'Platform' },
  { value: 'placement', label: 'Placement' },
  { value: 'device', label: 'Device' },
];
const PLATFORM_NAME = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  audience_network: 'Audience Network',
  messenger: 'Messenger',
  threads: 'Threads',
};
const GENDER_NAME = { female: 'Women', male: 'Men' };
const PAUSED = ['PAUSED', 'CAMPAIGN_PAUSED', 'ADSET_PAUSED'];

const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : 'Unknown');
const words = (s) => (s || '').replace(/_/g, ' ');
const platformName = (p) => PLATFORM_NAME[p] || cap(p);
const genderName = (g) => GENDER_NAME[g] || 'Unknown';

// Friendly name for one breakdown row.
function splitLabel(r, split) {
  if (split === 'platform') return platformName(r.publisher_platform);
  if (split === 'placement') return `${platformName(r.publisher_platform)} · ${words(r.platform_position)}`;
  return cap(words(r.impression_device));
}

function StatusBadge({ status }) {
  if (!status) return null;
  if (status === 'ACTIVE') return <Badge tone="good">Active</Badge>;
  if (PAUSED.includes(status)) return <Badge>Paused</Badge>;
  return <Badge>{words(status.toLowerCase())}</Badge>;
}

function AdName({ r }) {
  const sub = r.title || (r.body ? r.body.slice(0, 80) : '');
  return (
    <div className="row" style={{ gap: 10, flexWrap: 'nowrap' }}>
      {r.thumbnail && (
        <img src={r.thumbnail} alt="" width="48" height="48" style={{ objectFit: 'cover', borderRadius: 6, flex: 'none' }} loading="lazy" />
      )}
      <div style={{ minWidth: 0 }}>
        <strong>{r.ad_name || r.ad_id}</strong>
        {sub && <div className="faint" style={{ fontSize: 12.5 }}>{sub}</div>}
        <div style={{ marginTop: 4 }}><StatusBadge status={r.status} /></div>
      </div>
    </div>
  );
}

const DRILL_METRICS = [
  { key: 'spend', label: 'Spend', align: 'r', render: (r) => money(r.spend) },
  { key: 'impressions', label: 'Impressions', align: 'r', render: (r) => num(r.impressions) },
  { key: 'reach', label: 'Reach', align: 'r', render: (r) => num(r.reach) },
  { key: 'frequency', label: 'Frequency', align: 'r', sort: (r) => r.frequency ?? -1, render: (r) => (r.frequency != null ? r.frequency.toFixed(2) : '—') },
  { key: 'link_clicks', label: 'Link clicks', align: 'r', render: (r) => num(r.link_clicks) },
  { key: 'ctr', label: 'Click rate', align: 'r', sort: (r) => r.ctr ?? -1, render: (r) => pct(r.ctr, 2) },
  { key: 'cpc', label: 'Cost per click', align: 'r', sort: (r) => r.cpc ?? -1, render: (r) => money(r.cpc) },
  { key: 'landing_page_views', label: 'Landing page views', align: 'r', render: (r) => num(r.landing_page_views) },
  { key: 'add_to_cart', label: 'Add to cart', align: 'r', render: (r) => num(r.add_to_cart) },
  { key: 'checkouts', label: 'Checkouts', align: 'r', render: (r) => num(r.checkouts) },
  { key: 'purchases', label: 'Purchases', align: 'r', render: (r) => num(r.purchases) },
  { key: 'cost_per_purchase', label: 'Cost per purchase', align: 'r', sort: (r) => r.cost_per_purchase ?? -1, render: (r) => money(r.cost_per_purchase) },
  { key: 'purchase_value', label: 'Purchase value', align: 'r', render: (r) => money(r.purchase_value) },
  { key: 'roas', label: 'Return', align: 'r', sort: (r) => r.roas ?? -1, render: (r) => ratio(r.roas) },
];

export default function AdsDetail({ range }) {
  const { from, to } = range;

  // All hooks run unconditionally, before any early return.
  const account = useApi(`/ads/detail${qs({ from, to, level: 'account' })}`);
  const [split, setSplit] = useState('platform');
  const where = useApi(`/ads/detail${qs({ from, to, level: 'account', breakdown: split })}`);
  const ages = useApi(`/ads/detail${qs({ from, to, level: 'account', breakdown: 'age_gender' })}`);
  const [path, setPath] = useState({ campaign: null, adset: null });
  const level = path.adset ? 'ad' : path.campaign ? 'adset' : 'campaign';
  const scope = level === 'ad' ? { adset_id: path.adset.id } : level === 'adset' ? { campaign_id: path.campaign.id } : {};
  const drill = useApi(`/ads/detail${qs({ from, to, level, ...scope })}`);

  if (account.data?.connected === false) return null;

  const r = account.data?.rows?.[0];

  // Funnel steps: each shows its rate against the step before it.
  const funnelSteps = r ? [
    ['Impressions', r.impressions],
    ['Link clicks', r.link_clicks],
    ['Landing page views', r.landing_page_views],
    ['Added to cart', r.add_to_cart],
    ['Checkouts started', r.checkouts],
    ['Purchases', r.purchases],
  ].map(([label, v], i, all) => {
    const value = v ?? 0;
    const prev = i > 0 ? (all[i - 1][1] ?? 0) : 0;
    return { key: label, label, value, sub: i > 0 && prev > 0 ? `${pct(value / prev)} of previous` : undefined };
  }) : [];

  const whereRows = (where.data?.rows || []).map((row, i) => {
    const name = splitLabel(row, split);
    return { ...row, name, _k: `${name}-${i}` };
  });

  const drillLevelKey = (row) => (level === 'ad' ? row.ad_id : level === 'adset' ? row.adset_id : row.campaign_id);

  const drillCols = [
    {
      key: level === 'ad' ? 'ad_name' : level === 'adset' ? 'adset_name' : 'campaign_name',
      label: 'Name',
      render: (row) => {
        if (level === 'ad') return <AdName r={row} />;
        if (level === 'adset') return row.adset_name || row.adset_id;
        return row.campaign_name || row.campaign_id;
      },
    },
    ...DRILL_METRICS,
  ];

  function drillInto(row) {
    if (level === 'campaign') setPath({ campaign: { id: row.campaign_id, name: row.campaign_name || row.campaign_id }, adset: null });
    else if (level === 'adset') setPath({ campaign: path.campaign, adset: { id: row.adset_id, name: row.adset_name || row.adset_id } });
  }

  return (
    <>
      <div style={{ marginTop: 16 }}>
        <Card title="Ad funnel" sub="From Meta for these dates. Purchases and value are what Meta reports, which can differ from your Shopify sales.">
          <ErrorBox error={account.error} onRetry={account.reload} />
          {account.loading && !account.data && <Loading rows={3} />}
          {account.data && !r && <Empty title="No ad activity in these dates" />}
          {r && (
            <>
              <div className="grid g4">
                <Stat label="Spend" value={money(r.spend)} />
                <Stat
                  label="Reach"
                  value={num(r.reach)}
                  foot={r.frequency != null ? `Seen ${r.frequency.toFixed(1)}× each on average` : undefined}
                />
                <Stat label="Link clicks" value={num(r.link_clicks)} foot={`${pct(r.ctr, 2)} click rate`} />
                <Stat label="Cost per click" value={money(r.cpc)} />
                <Stat label="Cost per 1,000 views" value={money(r.cpm)} title="CPM" />
                <Stat
                  label="Purchases"
                  value={num(r.purchases)}
                  foot={r.cost_per_purchase != null ? `${money(r.cost_per_purchase)} each` : undefined}
                />
                <Stat label="Purchase value" value={money(r.purchase_value)} />
                <Stat label="Return" value={ratio(r.roas)} title="Purchase value divided by spend (ROAS)" />
              </div>
              <div style={{ marginTop: 16 }}>
                <HBars rows={funnelSteps} format={num} max={r.impressions || undefined} empty="No ad activity in these dates" />
              </div>
              {r.video_views > 0 && (
                <p className="faint" style={{ fontSize: 12.5, margin: '10px 0 0' }}>
                  Video: {num(r.video_views)} 3-second views, {num(r.thruplays)} watched to the end (ThruPlays).
                </p>
              )}
            </>
          )}
        </Card>
      </div>

      <div style={{ marginTop: 16 }}>
        <Card
          title="Where your ads ran"
          actions={<Seg value={split} onChange={setSplit} options={SPLITS} label="Split by" />}
        >
          <ErrorBox error={where.error} onRetry={where.reload} />
          {where.loading && <Loading rows={3} />}
          {!where.loading && where.data && (
            <>
              <HBars
                rows={whereRows.map((row) => ({ key: row._k, label: row.name, value: row.spend ?? 0 }))}
                format={money}
                empty="No spend in these dates"
              />
              <div style={{ marginTop: 16 }}>
                <Table
                  rows={whereRows}
                  rowKey={(row) => row._k}
                  empty="No spend in these dates"
                  columns={[
                    { key: 'name', label: 'Name' },
                    { key: 'spend', label: 'Spend', align: 'r', render: (row) => money(row.spend) },
                    { key: 'impressions', label: 'Impressions', align: 'r', render: (row) => num(row.impressions) },
                    { key: 'link_clicks', label: 'Link clicks', align: 'r', render: (row) => num(row.link_clicks) },
                    { key: 'ctr', label: 'Click rate', align: 'r', render: (row) => pct(row.ctr, 2) },
                    { key: 'purchases', label: 'Purchases', align: 'r', render: (row) => num(row.purchases) },
                    { key: 'cost_per_purchase', label: 'Cost per purchase', align: 'r', render: (row) => money(row.cost_per_purchase) },
                    { key: 'roas', label: 'Return', align: 'r', render: (row) => ratio(row.roas) },
                  ]}
                />
              </div>
            </>
          )}
        </Card>
      </div>

      <div style={{ marginTop: 16 }}>
        <Card title="Who saw your ads" sub="Age and gender, by spend">
          <ErrorBox error={ages.error} onRetry={ages.reload} />
          {ages.loading && !ages.data && <Loading rows={3} />}
          {ages.data && (
            <Table
              rows={ages.data.rows || []}
              rowKey={(row) => `${row.age}|${row.gender}`}
              initialSort={{ key: 'spend', dir: 'desc' }}
              empty="No spend in these dates"
              columns={[
                { key: 'age', label: 'Age', render: (row) => row.age || '—' },
                { key: 'gender', label: 'Gender', render: (row) => genderName(row.gender) },
                { key: 'spend', label: 'Spend', align: 'r', render: (row) => money(row.spend) },
                { key: 'reach', label: 'Reach', align: 'r', render: (row) => num(row.reach) },
                { key: 'link_clicks', label: 'Link clicks', align: 'r', render: (row) => num(row.link_clicks) },
                { key: 'ctr', label: 'Click rate', align: 'r', render: (row) => pct(row.ctr, 2) },
                { key: 'purchases', label: 'Purchases', align: 'r', render: (row) => num(row.purchases) },
                { key: 'cost_per_purchase', label: 'Cost per purchase', align: 'r', render: (row) => money(row.cost_per_purchase) },
                { key: 'roas', label: 'Return', align: 'r', render: (row) => ratio(row.roas) },
              ]}
            />
          )}
        </Card>
      </div>

      <div style={{ marginTop: 16 }}>
        <Card title="Campaigns, ad sets and ads">
          <div className="row" style={{ gap: 6, marginBottom: 12 }}>
            <button type="button" className="btn sm ghost" onClick={() => setPath({ campaign: null, adset: null })}>All campaigns</button>
            {path.campaign && (
              <>
                <span className="faint">/</span>
                <button type="button" className="btn sm ghost" onClick={() => setPath({ campaign: path.campaign, adset: null })}>{path.campaign.name}</button>
              </>
            )}
            {path.adset && (
              <>
                <span className="faint">/</span>
                <strong>{path.adset.name}</strong>
              </>
            )}
          </div>
          <ErrorBox error={drill.error} onRetry={drill.reload} />
          {drill.loading && <Loading rows={3} />}
          {!drill.loading && drill.data && (
            <Table
              rows={drill.data.rows || []}
              rowKey={drillLevelKey}
              onRowClick={level === 'ad' ? undefined : drillInto}
              empty="No spend in these dates"
              columns={drillCols}
            />
          )}
        </Card>
      </div>
    </>
  );
}
