import { useCallback, useState } from 'react';
import { useApi, post, patch, del, money, num, pct, ratio, today, addDays, fmtDate, qs, usePref, notifyChanged, navigate } from '../lib.js';
import { Card, Stat, Btn, Banner, Empty, Loading, ErrorBox, Field, Input, Textarea, Select, MoneyInput, Tabs, RangePicker, resolveRange, Modal, Table, PageActions, useToast, useConfirm, useSession } from '../ui.jsx';
import { TimeChart } from '../charts.jsx';
import CodesTab from './MarketingCodes.jsx';
import PartnersTab from './MarketingPartners.jsx';
import AdsDetail from './MarketingAdsDetail.jsx';

const TABS = [['ads', 'Ads'], ['partners', 'IVY partners'], ['influencers', 'Influencers'], ['codes', 'Discount codes']];
const PLATFORMS = [['meta', 'Meta'], ['tiktok', 'TikTok'], ['google', 'Google'], ['snapchat', 'Snapchat'], ['other', 'Other']];
const PLATFORM_LABEL = Object.fromEntries(PLATFORMS);
const INF_PLATFORMS = [['instagram', 'Instagram'], ['tiktok', 'TikTok'], ['youtube', 'YouTube'], ['snapchat', 'Snapchat'], ['other', 'Other']];
const INF_PLATFORM_LABEL = Object.fromEntries(INF_PLATFORMS);
const INF_STATUS = [['planned', 'Planned'], ['sent', 'Sent'], ['posted', 'Posted'], ['done', 'Done']];
const STATUS_OPTIONS = INF_STATUS.map(([value, label]) => ({ value, label }));

// Form field setter: setF state, returns (key) => onChange handler.
const setField = (setF) => (k) => (e) => { const v = e.target.value; setF((s) => ({ ...s, [k]: v })); };
// Every YYYY-MM-DD day from `from` to `to` (inclusive). Empty when a bound is missing.
const dayList = (from, to) => {
  const ok = (x) => /^\d{4}-\d{2}-\d{2}$/.test(x || '');
  if (!ok(from) || !ok(to)) return [];
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
};

export default function Marketing({ sub }) {
  const tab = TABS.some(([k]) => k === sub) ? sub : 'ads';
  const [range, setRange] = usePref('marketing-range', { preset: '30d' });
  return (
    <>
      <Tabs value={tab} onChange={(v) => navigate('marketing', v)} tabs={TABS.map(([value, label]) => ({ value, label }))} />
      <div style={{ marginTop: 16 }}>
        {tab === 'ads' && <AdsTab range={range} setRange={setRange} />}
        {tab === 'partners' && <PartnersTab range={range} setRange={setRange} />}
        {tab === 'influencers' && <InfluencersTab />}
        {tab === 'codes' && <CodesTab range={range} setRange={setRange} />}
      </div>
    </>
  );
}

// ---------------- Ads ----------------
function AdsTab({ range, setRange }) {
  const { can } = useSession();
  const r = resolveRange(range);
  const { data, error, loading, reload } = useApi(`/marketing${qs(r)}`);
  const [adding, setAdding] = useState(false);
  const close = useCallback(() => setAdding(false), []);
  const saved = useCallback(() => { setAdding(false); reload(); }, [reload]);
  return (
    <>
      <PageActions>
        <RangePicker value={range} onChange={setRange} />
        {can('marketing:write') && <Btn kind="primary" icon="plus" onClick={() => setAdding(true)}>Add spend manually</Btn>}
      </PageActions>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Card><Loading rows={5} /></Card>}
      {data && <AdsBody d={data} />}
      {adding && <AddSpendModal onClose={close} onSaved={saved} />}
    </>
  );
}

const ctr = (c) => (c.impressions ? c.clicks / c.impressions : null);
const cpc = (c) => (c.clicks ? Math.round(c.spend / c.clicks) : null);
const roas = (c) => (c.spend ? c.purchase_value / c.spend : null);

function AdsBody({ d }) {
  const s = d.summary;
  const spendBy = new Map(d.daily.map((x) => [x.date, x.spend]));
  const revBy = new Map(d.revenue_daily.map((x) => [x.date, x.revenue]));
  const dates = dayList(d.from, d.to);
  return (
    <>
      {!(d.connected && d.tiktok_connected) && (
        <div style={{ marginBottom: 16 }}>
          <Banner tone="info">
            {!d.connected && !d.tiktok_connected ? 'Meta Ads and TikTok Ads are not connected.' : !d.connected ? 'Meta Ads is not connected.' : 'TikTok Ads is not connected.'}{' '}
            Connect in <a className="tap-link" href="#/settings/integrations">Settings → Integrations</a>, or add spend by hand. Spend from connected accounts updates by itself every few hours.
          </Banner>
        </div>
      )}
      <div className="grid g4">
        <Stat label="Ad spend" value={money(s.spend)} />
        <Stat label="Revenue" value={money(s.revenue)} foot={`${num(s.orders)} orders`} title="All Shopify sales in this period" />
        <Stat label="MER" value={ratio(s.mer)} title="Real return: all sales divided by all ad spend" />
        <Stat label="Meta-reported ROAS" value={ratio(s.reported_roas)} title="The return Meta reports for its own ads. It counts differently from your sales." />
        <Stat label="Cost per order" value={money(s.cpa)} />
      </div>
      <p className="faint" style={{ fontSize: 12.5, margin: '10px 0 0' }}>
        To avoid counting ads twice, profit uses the ad payments you record as expenses. These numbers are for judging ads.
      </p>

      <div style={{ marginTop: 16 }}>
        <Card title="Ad spend vs revenue" sub="Both in EGP on one scale">
          <TimeChart label="Ad spend vs revenue" dates={dates} series={[
            { key: 'spend', label: 'Ad spend', type: 'line', values: dates.map((x) => spendBy.get(x) || 0) },
            { key: 'rev', label: 'Revenue', type: 'line', values: dates.map((x) => revBy.get(x) || 0) },
          ]} />
        </Card>
      </div>

      <div style={{ marginTop: 16 }}>
        <Card title="Campaigns" sub="Spend by campaign in this period">
          <Table
            rows={d.campaigns}
            rowKey={(c) => `${c.platform}:${c.campaign_id}`}
            empty="No campaign spend in this period"
            columns={[
              { key: 'campaign_name', label: 'Campaign', render: (c) => c.campaign_name || c.campaign_id },
              { key: 'platform', label: 'Platform', render: (c) => PLATFORM_LABEL[c.platform] || c.platform },
              { key: 'spend', label: 'Spend', align: 'r', render: (c) => money(c.spend) },
              { key: 'impressions', label: 'Impressions', align: 'r', render: (c) => num(c.impressions) },
              { key: 'clicks', label: 'Clicks', align: 'r', render: (c) => num(c.clicks) },
              { key: 'ctr', label: 'CTR', align: 'r', sort: ctr, render: (c) => pct(ctr(c)) },
              { key: 'cpc', label: 'CPC', align: 'r', sort: cpc, render: (c) => money(cpc(c)) },
              { key: 'purchases', label: 'Purchases', align: 'r', render: (c) => num(c.purchases) },
              { key: 'roas', label: 'ROAS', align: 'r', sort: roas, render: (c) => ratio(roas(c)) },
            ]}
          />
        </Card>
      </div>
      {d.connected && <AdsDetail range={{ from: d.from, to: d.to }} />}
    </>
  );
}

function AddSpendModal({ onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState({ date: today(), platform: 'meta', campaign_name: '', spend: '', clicks: '', impressions: '', purchases: '', purchase_value: '' });
  const [saving, setSaving] = useState(false);
  const set = setField(setF);

  async function submit(e) {
    e.preventDefault();
    setSaving(true);
    try {
      await post('/ad-spend', f);
      toast('Spend saved');
      notifyChanged();
      onSaved();
    } catch (err) {
      toast(err.message, 'bad');
      setSaving(false);
    }
  }

  return (
    <Modal title="Add spend manually" onClose={onClose} footer={<>
      <Btn onClick={onClose}>Cancel</Btn>
      <Btn kind="primary" type="submit" form="adSpendForm" disabled={saving}>{saving ? 'Saving…' : 'Save'}</Btn>
    </>}>
      <form id="adSpendForm" className="form cols2" onSubmit={submit}>
        <Field label="Date"><Input type="date" required value={f.date} onChange={set('date')} /></Field>
        <Field label="Platform">
          <Select value={f.platform} onChange={set('platform')} options={PLATFORMS.map(([value, label]) => ({ value, label }))} />
        </Field>
        <Field label="Campaign name" full hint="Saving the same platform, day and campaign name again replaces that row. Leave empty for “Manual”.">
          <Input value={f.campaign_name} onChange={set('campaign_name')} />
        </Field>
        <Field label="Spend (EGP)" hint="What you paid for the ads.">
          <MoneyInput required value={f.spend} onChange={set('spend')} />
        </Field>
        <Field label="Clicks"><Input type="number" min="0" inputMode="numeric" value={f.clicks} onChange={set('clicks')} /></Field>
        <Field label="Impressions"><Input type="number" min="0" inputMode="numeric" value={f.impressions} onChange={set('impressions')} /></Field>
        <Field label="Purchases" hint="Orders the platform says the ads brought."><Input type="number" min="0" inputMode="numeric" value={f.purchases} onChange={set('purchases')} /></Field>
        <Field label="Purchase value (EGP)" hint="Sales value the platform reports for those purchases.">
          <MoneyInput value={f.purchase_value} onChange={set('purchase_value')} />
        </Field>
      </form>
    </Modal>
  );
}

// ---------------- Influencers ----------------
function InfluencersTab() {
  const { can } = useSession();
  const toast = useToast();
  const confirm = useConfirm();
  const { data, error, loading, reload } = useApi('/influencers');
  const [adding, setAdding] = useState(false);
  const [codeFor, setCodeFor] = useState(null); // influencer whose Shopify code is being created
  const close = useCallback(() => setAdding(false), []);
  const closeCode = useCallback(() => setCodeFor(null), []);
  const saved = useCallback(() => { setAdding(false); reload(); }, [reload]);
  const canWrite = can('marketing:write');
  const canShopify = can('integrations:manage');
  const canCosts = can('costs:read');
  const list = data?.influencers || [];

  async function setStatus(i, status) {
    try { await patch(`/influencers/${i.id}`, { status }); reload(); } catch (e) { toast(e.message, 'bad'); }
  }
  async function remove(i) {
    if (!(await confirm(`Delete ${i.name}? Their orders stay in your sales.`))) return;
    try { await del(`/influencers/${i.id}`); toast('Influencer deleted'); reload(); } catch (e) { toast(e.message, 'bad'); }
  }

  const columns = [
    { key: 'name', label: 'Name', render: (i) => (
      <>
        <strong>{i.name}</strong>
        {i.handle && <div className="faint" style={{ fontSize: 12.5 }}>@{i.handle.replace(/^@/, '')}</div>}
      </>
    ) },
    { key: 'platform', label: 'Platform', render: (i) => INF_PLATFORM_LABEL[i.platform] || i.platform || '—' },
    { key: 'followers', label: 'Followers', align: 'r', render: (i) => num(i.followers) },
    { key: 'date', label: 'Date', render: (i) => fmtDate(i.date) },
    { key: 'items_sent', label: 'Items sent', render: (i) => i.items_sent || '—' },
    { key: 'spent', label: 'Total cost', align: 'r', sort: (i) => (i.linked ? i.total_cost : i.cost + i.fee), render: (i) => (i.linked && i.total_cost === undefined ? '—' : money(i.linked ? i.total_cost : i.cost + i.fee)) },
    { key: 'discount_code', label: 'Code', render: (i) => (i.discount_code ? <span className="mono">{i.discount_code}</span> : '—') },
    { key: 'orders', label: 'Orders', align: 'r', render: (i) => num(i.orders) },
    { key: 'revenue', label: 'Revenue', align: 'r', render: (i) => money(i.revenue) },
    { key: 'roi', label: 'ROI', align: 'r', render: (i) => ratio(i.roi) },
    { key: 'status', label: 'Status', render: (i) => (
      <Select
        value={i.status}
        options={STATUS_OPTIONS}
        aria-label={`Status for ${i.name}`}
        disabled={!canWrite}
        style={{ width: 120 }}
        onChange={(e) => setStatus(i, e.target.value)}
      />
    ) },
  ];
  if (canWrite || canShopify) columns.push({ key: 'actions', label: 'Actions', nosort: true, render: (i) => (
    <span className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
      {canShopify && <Btn size="sm" onClick={() => setCodeFor(i)}>Create code in Shopify</Btn>}
      {canWrite && <Btn icon="trash" aria-label={`Delete ${i.name}`} onClick={() => remove(i)} />}
    </span>
  ) });

  return (
    <>
      <PageActions>
        {canWrite && <Btn kind="primary" icon="plus" onClick={() => setAdding(true)}>Add influencer</Btn>}
      </PageActions>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Card><Loading rows={4} /></Card>}
      {data && (list.length ? (
        <>
          <Card title="Influencers" sub="Give each influencer their own discount code to see the sales they bring. Creators with linked gifts or fees show computed totals.">
            <Table rows={list} columns={columns} />
          </Card>
          {list.filter((i) => i.linked).map((i) => (
            <Card key={i.id} title={i.name} sub="Gifts, courier fees and fees paid, against the sales from their code">
              <div className="grid g4">
                <Stat label="Gifts sent" value={num(i.gift_orders)} />
                {canCosts && i.product_cost !== undefined && <Stat label="Product cost" value={money(i.product_cost)} />}
                {canCosts && i.shipping_fees !== undefined && <Stat label="Shipping" value={money(i.shipping_fees)} title="Courier fees and return fees of the gifts" />}
                {canCosts && !!i.shipping_income && <Stat label="Less shipping paid" value={money(-i.shipping_income)} title="Shipping the recipients paid on their gifts" />}
                <Stat label="Fees paid" value={money(i.fees_paid)} title="Approved expenses linked to this creator" />
                {canCosts && i.total_cost !== undefined && <Stat label="Total cost" value={money(i.total_cost)} />}
                <Stat label="Sales from code" value={money(i.sales)} />
                {canCosts && i.roi !== undefined && <Stat label="Return" value={ratio(i.roi)} title="Sales from code divided by total cost" />}
              </div>
            </Card>
          ))}
        </>
      ) : (
        <Card>
          <Empty title="No influencers yet" action={canWrite && <Btn kind="primary" icon="plus" onClick={() => setAdding(true)}>Add influencer</Btn>}>
            Add the creators you work with and give each one a discount code.
          </Empty>
        </Card>
      ))}
      {adding && <AddInfluencerModal onClose={close} onSaved={saved} />}
      {codeFor && <CreateCodeModal influencer={codeFor} onClose={closeCode} onDone={() => { closeCode(); reload(); }} />}
    </>
  );
}

// Preview first (dry run); "Create in Shopify" only works for the exact code and percent that were previewed.
function CreateCodeModal({ influencer, onClose, onDone }) {
  const toast = useToast();
  const [f, setF] = useState({ code: (influencer.discount_code || '').toUpperCase(), percent: '10' });
  const [previewed, setPreviewed] = useState(null); // { key, code, percent }
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(null);
  const code = f.code.trim().toUpperCase();
  const pc = Number(f.percent);
  const valid = code.length > 0 && Number.isInteger(pc) && pc >= 1 && pc <= 100;
  const key = `${code}|${f.percent}`;
  const previewOk = previewed?.key === key;
  const body = { influencer_id: influencer.id, percent: pc, code };

  async function preview(e) {
    e.preventDefault();
    if (!valid) return;
    setBusy(true);
    setFailed(null);
    try {
      const r = await post('/shopify/actions/discount', { ...body, dry_run: true });
      setPreviewed({ key, code: r.input?.code || code, percent: pc });
    } catch (err) {
      setFailed(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function create() {
    if (!previewOk) return;
    setBusy(true);
    setFailed(null);
    try {
      const r = await post('/shopify/actions/discount', { ...body, dry_run: false });
      if (r.status === 'failed') {
        setFailed(r.reason || 'Shopify did not create the code.');
        setBusy(false);
        return;
      }
      toast(r.status === 'skipped' ? 'Already created' : 'Code created in Shopify');
      onDone();
    } catch (err) {
      setFailed(err.message);
      setBusy(false);
    }
  }

  return (
    <Modal title={`Create code for ${influencer.name}`} onClose={onClose} footer={<>
      <Btn onClick={onClose}>Cancel</Btn>
      {previewOk
        ? <Btn kind="primary" disabled={busy} onClick={create}>{busy ? 'Creating…' : 'Create in Shopify'}</Btn>
        : <Btn kind="primary" type="submit" form="createCodeForm" disabled={busy || !valid}>{busy ? 'Checking…' : 'Preview'}</Btn>}
    </>}>
      <form id="createCodeForm" className="form" onSubmit={preview}>
        {failed && <Banner tone="bad">{failed}</Banner>}
        <Field label="Code" hint="The code customers type at checkout. Letters and numbers.">
          <Input required maxLength={40} autoComplete="off" value={f.code} onChange={(e) => setF((s) => ({ ...s, code: e.target.value.toUpperCase() }))} />
        </Field>
        <Field label="Percent off" hint="A whole number from 1 to 100.">
          <Input type="number" min="1" max="100" inputMode="numeric" required value={f.percent} onChange={(e) => setF((s) => ({ ...s, percent: e.target.value }))} />
        </Field>
        {previewOk && (
          <Banner tone="info">Creates code {previewed.code} for {previewed.percent}% off everything, for all customers, starting now.</Banner>
        )}
      </form>
    </Modal>
  );
}

function AddInfluencerModal({ onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState({ name: '', handle: '', platform: 'instagram', followers: '', date: today(), items_sent: '', cost: '', fee: '', discount_code: '', status: 'planned', notes: '' });
  const [saving, setSaving] = useState(false);
  const set = setField(setF);

  async function submit(e) {
    e.preventDefault();
    setSaving(true);
    try {
      await post('/influencers', f);
      toast('Influencer added');
      onSaved();
    } catch (err) {
      toast(err.message, 'bad');
      setSaving(false);
    }
  }

  return (
    <Modal title="Add influencer" onClose={onClose} footer={<>
      <Btn onClick={onClose}>Cancel</Btn>
      <Btn kind="primary" type="submit" form="influencerForm" disabled={saving}>{saving ? 'Saving…' : 'Save'}</Btn>
    </>}>
      <form id="influencerForm" className="form cols2" onSubmit={submit}>
        <Field label="Name"><Input required value={f.name} onChange={set('name')} /></Field>
        <Field label="Handle" hint="Their username, without the @."><Input value={f.handle} onChange={set('handle')} /></Field>
        <Field label="Platform">
          <Select value={f.platform} onChange={set('platform')} options={INF_PLATFORMS.map(([value, label]) => ({ value, label }))} />
        </Field>
        <Field label="Followers"><Input type="number" min="0" inputMode="numeric" value={f.followers} onChange={set('followers')} /></Field>
        <Field label="Date"><Input type="date" value={f.date} onChange={set('date')} /></Field>
        <Field label="Items sent" hint="What you sent them."><Input value={f.items_sent} onChange={set('items_sent')} /></Field>
        <Field label="Product cost (EGP)" hint="What the items sent cost you."><MoneyInput value={f.cost} onChange={set('cost')} /></Field>
        <Field label="Fee (EGP)" hint="What you paid them."><MoneyInput value={f.fee} onChange={set('fee')} /></Field>
        <Field label="Discount code" hint="The Shopify code this influencer shares."><Input maxLength={40} value={f.discount_code} onChange={set('discount_code')} /></Field>
        <Field label="Status">
          <Select value={f.status} onChange={set('status')} options={STATUS_OPTIONS} />
        </Field>
        <Field label="Notes" full><Textarea rows={3} value={f.notes} onChange={set('notes')} /></Field>
      </form>
    </Modal>
  );
}
