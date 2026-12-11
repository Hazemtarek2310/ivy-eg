import { Fragment, useEffect, useMemo, useState } from 'react';
import { useApi, usePref, money, num, pct, fmtTime, qs, notifyChanged, navigate, patch, put } from '../lib.js';
import { Card, Stat, Badge, Banner, Empty, Loading, ErrorBox, Field, Input, Textarea, Select, Seg, Btn, Modal, Table, Tabs, RangePicker, resolveRange, PageActions, Icon, useToast, useSession } from '../ui.jsx';

const isCounted = (o) => !o.test && !o.excluded && !o.cancelled_at;
const isUnfulfilled = (o) => (o.fulfillment_status ?? 'unfulfilled') === 'unfulfilled';
const cap = (s) => (s ? String(s).replace(/_/g, ' ') : '—');

const PAYMENT = { paid: ['good', 'Paid'], pending: ['warn', 'Pending'], refunded: ['bad', 'Refunded'], partially_refunded: ['bad', 'Partly refunded'], voided: ['', 'Voided'] };
const payBadge = (s) => { const m = PAYMENT[s]; return <Badge tone={m ? m[0] : ''}>{m ? m[1] : cap(s)}</Badge>; };
const fulfilBadge = (s) => {
  if (s === 'fulfilled') return <Badge tone="good">Fulfilled</Badge>;
  if (s == null || s === 'unfulfilled') return <Badge tone="warn">Unfulfilled</Badge>;
  return <Badge>{cap(s)}</Badge>;
};
const RISK = { accept: ['good', 'Low risk'], investigate: ['warn', 'Check this order'], cancel: ['bad', 'High risk'] };
const riskBadge = (r) => { const m = RISK[r]; return m ? <Badge tone={m[0]}>{m[1]}</Badge> : null; };

// What an order was (see server/purpose.js). Words, not colour, say which it is.
const PURPOSE_LABEL = { sale: 'Sale', influencer: 'Influencer', ugc: 'UGC', giveaway: 'Giveaway', friends_family: 'Friends & family', other_gift: 'Other gift' };
const PURPOSE_OPTIONS = Object.entries(PURPOSE_LABEL).map(([value, label]) => ({ value, label }));
const GIFT_PURPOSES = ['influencer', 'ugc', 'giveaway', 'other_gift'];
const SOURCE_WORD = { default: 'Default (sale)', auto: 'Suggested by the rule, not checked yet', tag: 'From a Shopify tag', code: 'From the discount code', manual: 'Set by you' };

// Line properties come as jsonb: usually an object, sometimes an array of { name, value }.
function propsOf(it) {
  let p = it.properties;
  if (typeof p === 'string') { try { p = JSON.parse(p); } catch { p = null; } }
  if (!p) return [];
  const entries = Array.isArray(p) ? p.map((x) => (Array.isArray(x) ? x : [x?.name, x?.value])) : Object.entries(p);
  return entries
    .filter(([k, val]) => k && !String(k).startsWith('_') && val !== '' && val != null)
    .map(([k, val]) => `${k}: ${val}`);
}

// Order attributes from Shopify (cart notes, gift message, etc.): object, or a JSON string.
function attrsOf(a) {
  let x = a;
  if (typeof x === 'string') { try { x = JSON.parse(x); } catch { x = null; } }
  if (!x || typeof x !== 'object') return [];
  return Object.entries(x)
    .filter(([k, v]) => k && v !== '' && v != null)
    .map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : String(v)]);
}

// Only the path of the landing page, not the whole domain.
function landingPath(u) {
  if (!u) return null;
  try { return new URL(u, 'https://ivy-wear.com').pathname; } catch { return null; }
}

const hoursBetween = (a, b) => (Date.parse(b) - Date.parse(a)) / 3600000;
const daysAfter = (x) => { const d = Math.round(x * 10) / 10; return `${d} ${d === 1 ? 'day' : 'days'}`; };

const decodeKey = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

function useDebounced(value, ms) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

// Routes: #/orders (orders), #/orders/abandoned (abandoned checkouts), #/orders/to-classify (orders, To classify tab),
// #/orders/<encodeURIComponent(id)> (orders tab with that order open). `sub` is the rest of the hash.
export default function Orders({ sub }) {
  const tab = sub === 'abandoned' ? 'abandoned' : 'orders';
  const toClassify = sub === 'to-classify';
  const openId = tab === 'orders' && sub && !toClassify ? decodeKey(sub) : null;
  return (
    <>
      <Tabs
        value={tab}
        onChange={(v) => navigate('orders', v === 'abandoned' ? 'abandoned' : '')}
        tabs={[{ value: 'orders', label: 'Orders' }, { value: 'abandoned', label: 'Abandoned checkouts' }]}
      />
      {tab === 'abandoned' ? <AbandonedTab /> : <OrdersTab openId={openId} toClassify={toClassify} />}
    </>
  );
}

function OrdersTab({ openId, toClassify }) {
  const { can } = useSession();
  const [range, setRange] = usePref('orders-range', { preset: '30d' });
  const [status, setStatus] = useState('all');
  const [search, setSearch] = useState('');
  const [governorate, setGovernorate] = useState('');
  const [govs, setGovs] = useState([]);
  const q = useDebounced(search.trim(), 300);
  const closeOrder = () => navigate('orders');
  // Opened from the Overview "Needs attention" link: show the To classify tab.
  useEffect(() => { if (toClassify) setStatus('to_classify'); }, [toClassify]);

  const r = resolveRange(range);
  // To classify is all-time: an order waiting for a choice does not drop out because of the date range.
  const dated = status !== 'to_classify';
  const { data, error, loading, reload } = useApi(`/orders${qs({ from: dated ? r.from : '', to: dated ? r.to : '', status: status === 'all' ? '' : status, q, governorate })}`);
  // The count on the tab: the same all-time list (open months, not test, excluded or cancelled).
  const pending = useApi('/orders?status=to_classify');
  const pendingN = pending.data ? pending.data.orders.length : null;
  const reloadAll = () => { reload(); pending.reload(); };

  // Keep every governorate seen so far, so the list does not shrink when one is picked.
  useEffect(() => {
    if (!data) return;
    setGovs((prev) => {
      const s = new Set(prev);
      for (const o of data.orders) if (o.governorate) s.add(o.governorate);
      return s.size === prev.length ? prev : [...s].sort();
    });
  }, [data]);

  const orders = data?.orders || [];
  const rows = orders;
  const counted = orders.filter(isCounted);
  const nonTest = orders.filter((o) => !o.test);
  const revenue = counted.reduce((s, o) => s + o.subtotal - o.discounts - o.refunded + o.shipping, 0);
  const toShip = counted.filter(isUnfulfilled).length;
  const returns = nonTest.filter((o) => o.cancelled_at || o.refunded > 0).length;
  const filtered = status !== 'all' || q !== '' || governorate !== '';

  const columns = useMemo(() => [
    { key: 'name', label: 'Order', render: (o) => (
      <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <strong>{o.name}</strong>
        {o.test && <Badge tone="warn">test</Badge>}
        {o.excluded && <Badge>excluded</Badge>}
        {o.source === 'sample' && <Badge tone="info">sample</Badge>}
        {o.purpose && o.purpose !== 'sale' && <Badge>{PURPOSE_LABEL[o.purpose] || o.purpose}</Badge>}
        {o.purpose_source === 'auto' && <Badge tone="warn">To classify</Badge>}
      </span>
    ) },
    { key: 'created_at', label: 'Date', render: (o) => fmtTime(o.created_at) },
    { key: 'customer_name', label: 'Customer', render: (o) => (
      <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <span>{o.customer_name || '—'}{o.city && <span className="faint"> · {o.city}</span>}</span>
        {o.customer_blocked && <Badge tone="bad">Blocked customer</Badge>}
      </span>
    ) },
    { key: 'governorate', label: 'Governorate', render: (o) => o.governorate || '—' },
    { key: 'units', label: 'Items', align: 'r', render: (o) => num(o.units) },
    { key: 'total', label: 'Total', align: 'r', render: (o) => money(o.total) },
    { key: 'financial_status', label: 'Payment', render: (o) => payBadge(o.financial_status) },
    { key: 'fulfillment_status', label: 'Fulfilment', render: (o) => fulfilBadge(o.fulfillment_status) },
    ...(can('costs:read') ? [{ key: 'gross_profit', label: 'Profit', align: 'r', render: (o) => (
      o.gross_profit == null ? '—' : (
        <span className={o.gross_profit < 0 ? 'bad' : 'good'}>
          {money(o.gross_profit)}
          {o.cogs_missing && <span className="faint" title="Some items have no cost" aria-label="Some items have no cost"> ?</span>}
        </span>
      )
    ) }] : []),
  ], [can]);

  return (
    <>
      <PageActions>
        <RangePicker value={range} onChange={setRange} />
        <a className="btn ghost" href={`/api/export/orders${qs({ from: r.from, to: r.to })}`}><Icon name="download" />Download CSV</a>
      </PageActions>

      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <div className="grid g4">{[0, 1, 2, 3].map((i) => <div key={i} className="card"><Loading rows={2} /></div>)}</div>}

      {data && (
        <>
          <div className="grid g4">
            <Stat label="Orders" value={num(counted.length)} foot="Not test, excluded or cancelled" title="Counts the orders in this view (status and search applied)" />
            <Stat label="Revenue" value={money(revenue)} foot="After discounts and refunds, plus shipping" />
            <Stat label="To ship" value={num(toShip)} foot="Paid or not, not yet fulfilled" />
            <Stat label="Return / cancel rate" value={nonTest.length ? pct(returns / nonTest.length) : '—'} foot={`${num(returns)} of ${num(nonTest.length)} orders`} title="Cancelled orders plus orders with a refund, out of all orders except test orders" />
          </div>

          <div className="row" style={{ flexWrap: 'wrap', gap: 12, margin: '16px 0' }}>
            <Seg label="Order status" value={status} onChange={setStatus} options={[
              { value: 'all', label: 'All' },
              { value: 'unfulfilled', label: 'To ship' },
              { value: 'gifts', label: 'Gifts' },
              { value: 'to_classify', label: pendingN == null ? 'To classify' : `To classify (${num(pendingN)})` },
              { value: 'refunded', label: 'Refunded' },
              { value: 'cancelled', label: 'Cancelled' },
              { value: 'excluded', label: 'Test & excluded' },
            ]} />
            <Field label="Search">
              <Input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Order number, customer or city" style={{ minWidth: 240 }} />
            </Field>
            <Field label="Governorate">
              <Select value={governorate} onChange={(e) => setGovernorate(e.target.value)} placeholder="All governorates" options={govs} />
            </Field>
          </div>

          <Card title="Orders" sub={`${num(rows.length)} shown`}>
            {rows.length === 0 ? (
              <Empty
                title={status === 'to_classify' ? 'Nothing to classify' : filtered ? 'No orders match these filters' : 'No orders in this period'}
                action={!filtered && can('integrations:manage') ? <Btn kind="primary" onClick={() => navigate('settings', 'integrations')}>Open integrations</Btn> : null}
              >
                {!filtered && 'Connect Shopify in Settings → Integrations.'}
              </Empty>
            ) : (
              <Table columns={columns} rows={rows} onRowClick={(o) => navigate('orders', encodeURIComponent(o.id))} />
            )}
          </Card>
        </>
      )}

      {openId && <OrderModal key={openId} id={openId} onClose={closeOrder} onChanged={reloadAll} />}
    </>
  );
}

// What the order was: a sale, a creator gift, UGC, giveaway, other gift or friends & family.
function PurposeCard({ o, can, onChanged }) {
  const toast = useToast();
  const canEdit = can('orders:write');
  const canLink = can('marketing:read');
  const creators = useApi(canLink ? '/influencers' : null);
  const current = o.purpose || 'sale';
  const currentCreator = o.influencer_id ? String(o.influencer_id) : '';
  const [purpose, setPurpose] = useState(current);
  const [creator, setCreator] = useState(currentCreator);
  const [saving, setSaving] = useState(false);
  const isGift = GIFT_PURPOSES.includes(purpose);
  const dirty = purpose !== current || creator !== currentCreator;
  const creatorName = creators.data?.influencers.find((i) => String(i.id) === currentCreator)?.name;

  const save = async (e) => {
    e.preventDefault();
    const body = { purpose };
    if (isGift && canLink) body.influencer_id = creator ? Number(creator) : null;
    else if (!isGift && o.influencer_id) body.influencer_id = null; // a sale is not linked to a creator
    setSaving(true);
    try {
      await patch(`/orders/${encodeURIComponent(o.id)}`, body);
      toast('Saved');
      notifyChanged();
      onChanged?.();
    } catch (err) { toast(err.message, 'bad'); } // e.g. 409: the month is closed
    finally { setSaving(false); }
  };

  const sourceWord = SOURCE_WORD[o.purpose_source] || '—';

  return (
    <Card title="What this order was" sub={PURPOSE_LABEL[current]}>
      {o.purpose_source === 'auto' && (
        <Banner tone="info">Suggested automatically: every item was fully discounted. Choose what it was to take it off To classify.</Banner>
      )}
      {canEdit ? (
        <form className="form" onSubmit={save}>
          <Field label="Purpose" hint={`How it was set: ${sourceWord}`}>
            <Select value={purpose} onChange={(e) => setPurpose(e.target.value)} options={PURPOSE_OPTIONS} />
          </Field>
          {isGift && canLink && (
            <Field label="Creator" hint="Optional. Who the order went to.">
              <Select value={creator} onChange={(e) => setCreator(e.target.value)} placeholder="No creator" options={(creators.data?.influencers || []).map((i) => ({ value: String(i.id), label: i.handle ? `${i.name} (${i.handle})` : i.name }))} />
            </Field>
          )}
          <div className="row end"><Btn kind="primary" type="submit" disabled={saving || !dirty}>{saving ? 'Saving…' : 'Save'}</Btn></div>
        </form>
      ) : (
        <dl className="kv">
          <dt>Purpose</dt><dd>{PURPOSE_LABEL[current]}</dd>
          <dt>How it was set</dt><dd>{sourceWord}</dd>
          {o.influencer_id && <><dt>Creator</dt><dd>{creatorName || 'Linked'}</dd></>}
        </dl>
      )}
    </Card>
  );
}

const CHECKOUT_SEG = [
  { value: 'open', label: 'Open' },
  { value: 'recovered', label: 'Recovered' },
  { value: 'all', label: 'All' },
];

function AbandonedTab() {
  const { can } = useSession();
  const toast = useToast();
  const [range, setRange] = usePref('abandoned-range', { preset: '30d' });
  const [seg, setSeg] = useState('open');
  const r = resolveRange(range);
  const { data, error, loading, reload } = useApi(`/abandoned${qs({ from: r.from, to: r.to })}`);

  const rows = data?.checkouts || [];
  const s = data?.summary;
  const shown = rows.filter((c) => seg === 'all' || (seg === 'recovered' ? c.recovered : !c.recovered));

  const setContacted = async (c, contacted) => {
    try {
      await patch(`/abandoned/${encodeURIComponent(c.id)}`, { contacted });
      toast(contacted ? 'Marked as contacted' : 'Contacted mark removed');
      notifyChanged();
      reload();
    } catch (e) { toast(e.message, 'bad'); }
  };

  const copyLink = async (url) => {
    try { await navigator.clipboard.writeText(url); toast('Link copied'); }
    catch { toast('Could not copy the link', 'bad'); }
  };

  const columns = [
    { key: 'created_at', label: 'When', render: (c) => fmtTime(c.created_at) },
    { key: 'customer_name', label: 'Customer', nosort: true, render: (c) => (
      <>
        <div>{c.customer_name || '—'}</div>
        {c.phone && <div className="faint" style={{ fontSize: 12.5 }}>{c.phone}</div>}
      </>
    ) },
    { key: 'governorate', label: 'Governorate', render: (c) => c.governorate || '—' },
    { key: 'items_text', label: 'Items', nosort: true, render: (c) => c.items_text || '—' },
    { key: 'total', label: 'Total', align: 'r', render: (c) => money(c.total) },
    { key: 'status', label: 'Status', nosort: true, render: (c) => (
      c.recovered ? (
        <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <Badge tone="good">Recovered</Badge>
          {c.recovered_order && <span className="faint">Order {c.recovered_order}</span>}
        </span>
      ) : c.contacted_at ? (
        <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <Badge tone="info">Contacted</Badge>
          {c.contacted_by_name && <span className="faint">{c.contacted_by_name}</span>}
        </span>
      ) : <Badge tone="warn">Open</Badge>
    ) },
    { key: 'actions', label: 'Actions', nosort: true, render: (c) => (
      <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        {c.whatsapp && (
          <a
            className="btn sm"
            href={c.whatsapp}
            target="_blank"
            rel="noopener"
            onClick={() => { if (can('orders:write') && !c.contacted_at) setContacted(c, true); }}
          >WhatsApp</a>
        )}
        {c.url && <Btn size="sm" onClick={() => copyLink(c.url)}>Copy link</Btn>}
        {can('orders:write') && (c.contacted_at
          ? <Btn size="sm" onClick={() => setContacted(c, false)}>Undo</Btn>
          : !c.recovered && <Btn size="sm" onClick={() => setContacted(c, true)}>Mark contacted</Btn>)}
      </span>
    ) },
  ];

  return (
    <>
      <PageActions>
        <RangePicker value={range} onChange={setRange} />
      </PageActions>

      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <div className="grid g4">{[0, 1, 2, 3].map((i) => <div key={i} className="card"><Loading rows={2} /></div>)}</div>}

      {data && (
        <>
          <div className="grid g4">
            <Stat label="Open checkouts" value={num(s.open)} foot="Not bought yet" title="Carts left at checkout that were not bought later" />
            <Stat label="Open value" value={money(s.open_value)} foot="Total of the open checkouts" />
            <Stat label="Recovered rate" value={pct(s.rate)} foot={`${num(s.recovered)} of ${num(s.total)} bought later`} title="Checkouts that were bought later, out of all checkouts in this period" />
            <Stat label="Contacted" value={num(s.contacted)} foot="Marked as contacted" />
          </div>

          <div className="row" style={{ flexWrap: 'wrap', gap: 12, margin: '16px 0' }}>
            <Seg label="Checkout status" value={seg} onChange={setSeg} options={CHECKOUT_SEG} />
          </div>

          <Card title="Checkouts" sub={`${num(shown.length)} shown`}>
            {rows.length === 0 ? (
              <Empty
                title="No abandoned checkouts in this period"
                action={can('integrations:manage') ? <Btn kind="primary" onClick={() => navigate('settings', 'integrations')}>Open integrations</Btn> : null}
              >
                Abandoned checkouts appear here after Shopify is connected with the read_orders permission.
              </Empty>
            ) : (
              <Table
                columns={columns}
                rows={shown}
                rowKey={(c) => c.id}
                empty={seg === 'recovered' ? 'No recovered checkouts' : seg === 'open' ? 'No open checkouts' : 'Nothing to show'}
              />
            )}
          </Card>

          {can('settings:manage') && <TemplateCard template={data.template} onSaved={reload} />}
        </>
      )}
    </>
  );
}

function TemplateCard({ template, onSaved }) {
  const toast = useToast();
  const [draft, setDraft] = useState(template || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => { setDraft(template || ''); }, [template]);

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await put('/abandoned/template', { template: draft.trim() });
      toast('Message saved');
      onSaved?.();
    } catch (err) { setError(err.message); }
    finally { setSaving(false); }
  };

  return (
    <Card title="Message" sub="WhatsApp">
      <form className="form" onSubmit={save}>
        <Field label="WhatsApp message" hint="Placeholders: {name} first name, {items} bag items, {total} total, {link} checkout link. Keep {link} so the customer can finish the order." full>
          <Textarea rows={4} maxLength={600} value={draft} onChange={(e) => setDraft(e.target.value)} />
        </Field>
        {error && <Banner tone="bad">{error}</Banner>}
        <div className="row end"><Btn kind="primary" type="submit" disabled={saving || !draft.trim()}>{saving ? 'Saving…' : 'Save'}</Btn></div>
      </form>
    </Card>
  );
}

function OrderModal({ id, onClose, onChanged }) {
  const { can } = useSession();
  const { data, error, loading, reload } = useApi(`/orders/${encodeURIComponent(id)}`);
  // Saving here refreshes this order and the list behind it.
  const saved = () => { reload(); onChanged?.(); };
  return (
    <Modal title={data ? data.order.name : 'Order'} onClose={onClose} wide>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Loading rows={6} />}
      {data && <OrderBody d={data} can={can} onChanged={saved} />}
    </Modal>
  );
}

function OrderBody({ d, can, onChanged }) {
  const toast = useToast();
  const { order: o, items } = d;
  const [excluded, setExcluded] = useState(!!o.excluded);
  const [reason, setReason] = useState(o.exclude_reason || '');
  const [saving, setSaving] = useState(false);
  // Same customer key the server uses: customer_id, or a guest key built from the name.
  const customerKey = o.customer_id || `guest:${o.customer_name || o.name}`;
  const customer = useApi(`/customers/${encodeURIComponent(customerKey)}`);
  const blocked = !!customer.data?.note?.blocked;

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await patch(`/orders/${encodeURIComponent(o.id)}`, { excluded, exclude_reason: excluded ? reason.trim() : '' });
      toast('Saved');
      notifyChanged();
      onChanged?.();
    } catch (err) { toast(err.message, 'bad'); }
    finally { setSaving(false); }
  };

  const area = [o.city, o.governorate].filter(Boolean).join(', ');

  // Delivery: times come from Shopify's fulfilment; hours and days are measured from the previous step.
  const shipH = o.fulfilled_at && o.created_at ? hoursBetween(o.created_at, o.fulfilled_at) : null;
  const deliverD = o.fulfilled_at && o.delivered_at ? hoursBetween(o.fulfilled_at, o.delivered_at) / 24 : null;
  const hasDelivery = !!(o.fulfilled_at || o.delivered_at || o.tracking_company || o.tracking_number);
  const from = o.journey?.last || o.journey?.first || null;
  const landing = landingPath(from?.landing);
  const attrs = attrsOf(o.attributes);
  const hasDetails = !!(from || o.risk || o.note || attrs.length);

  return (
    <>
      {blocked && (
        <Banner tone="warn">
          This customer is blocked for cash on delivery. Ask for prepayment. <a className="tap-link" href={`#/customers/${encodeURIComponent(customerKey)}`}>Open customer</a>
        </Banner>
      )}
      <PurposeCard o={o} can={can} onChanged={onChanged} />

      <div className="grid g2">
        <Card title="Customer">
          <dl className="kv">
            <dt>Name</dt><dd>{o.customer_name || '—'}</dd>
            <dt>Delivery area</dt><dd>{area || '—'}</dd>
            <dt>Placed</dt><dd>{fmtTime(o.created_at)}</dd>
            {o.cancelled_at && <><dt>Cancelled</dt><dd>{fmtTime(o.cancelled_at)}{o.cancel_reason ? ` · ${o.cancel_reason}` : ''}</dd></>}
          </dl>
        </Card>
        <Card title="Payment">
          <dl className="kv">
            <dt>Method</dt><dd>{o.payment_method || '—'}</dd>
            <dt>Payment</dt><dd>{payBadge(o.financial_status)}</dd>
            <dt>Fulfilment</dt><dd>{fulfilBadge(o.fulfillment_status)}</dd>
            <dt>Discount codes</dt><dd>{o.discount_codes?.length ? o.discount_codes.map((c) => <Badge key={c}>{c}</Badge>) : '—'}</dd>
          </dl>
        </Card>
      </div>

      <Card title="Items">
        <Table
          rowKey={(it) => it.id}
          empty="No items"
          columns={[
            { key: 'title', label: 'Item', render: (it) => (
              <>
                <div>{it.title}</div>
                {propsOf(it).map((p) => <div key={p} className="faint" style={{ fontSize: 12.5 }}>{p}</div>)}
              </>
            ) },
            { key: 'variant_title', label: 'Variant', render: (it) => it.variant_title || '—' },
            { key: 'quantity', label: 'Qty', align: 'r', render: (it) => num(it.quantity) },
            { key: 'refunded_quantity', label: 'Refunded', align: 'r', render: (it) => num(it.refunded_quantity) },
            { key: 'price', label: 'Price', align: 'r', render: (it) => money(it.price) },
            { key: 'line_total', label: 'Line total', align: 'r', sort: (it) => it.quantity * it.price - it.discount, render: (it) => money(it.quantity * it.price - it.discount) },
          ]}
          rows={items}
        />
      </Card>

      {(hasDelivery || hasDetails) && (
        <div className="grid g2">
          {hasDelivery && (
            <Card title="Delivery">
              <dl className="kv">
                <dt>Shipped</dt>
                <dd>
                  {fmtTime(o.fulfilled_at)}
                  {shipH != null && shipH >= 0 && <span className="faint"> · {shipH < 1 ? 'under 1' : Math.round(shipH)} h after the order</span>}
                </dd>
                <dt>Delivered</dt>
                <dd>
                  {fmtTime(o.delivered_at)}
                  {deliverD != null && deliverD >= 0 && <span className="faint"> · {daysAfter(deliverD)} after shipping</span>}
                </dd>
                <dt>Courier</dt><dd>{o.tracking_company || '—'}</dd>
                <dt>Tracking number</dt><dd>{o.tracking_number || '—'}</dd>
              </dl>
            </Card>
          )}
          {hasDetails && (
            <Card title="Details">
              <dl className="kv">
                {from && <><dt>Came from</dt><dd>{from.source || from.type || '—'}{from.utm?.campaign && <span className="faint"> · {from.utm.campaign}</span>}</dd></>}
                {landing && <><dt>Landing page</dt><dd>{landing}</dd></>}
                {o.risk && <><dt>Shopify risk</dt><dd>{riskBadge(o.risk)}</dd></>}
                {o.note && <><dt>Order note</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{o.note}</dd></>}
              </dl>
              {attrs.length > 0 && (
                <>
                  <p className="hint" style={{ margin: '14px 0 6px' }}>Order attributes</p>
                  <dl className="kv" style={{ fontSize: 12.5 }}>
                    {attrs.map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v}</dd></Fragment>)}
                  </dl>
                </>
              )}
            </Card>
          )}
        </div>
      )}

      <div className="grid g2">
        <Card title="Totals">
          <table className="pnl">
            <tbody>
              <tr><td>Subtotal</td><td>{money(o.subtotal)}</td></tr>
              <tr className="sub"><td>Discounts</td><td>{o.discounts ? `−${money(o.discounts)}` : money(0)}</td></tr>
              <tr className="sub"><td>Shipping</td><td>{money(o.shipping)}</td></tr>
              <tr className="sub"><td>Refunded</td><td>{o.refunded ? `−${money(o.refunded)}` : money(0)}</td></tr>
              <tr className="grand"><td>Total</td><td>{money(o.total)}</td></tr>
            </tbody>
          </table>
        </Card>

        {can('orders:write') ? (
          <Card title="Reports">
            <form className="form" onSubmit={save}>
              <Field label="Exclude from reports" hint="Use this for your own test orders or orders that should not count in sales." full>
                <input type="checkbox" checked={excluded} onChange={(e) => setExcluded(e.target.checked)} style={{ width: 'auto' }} />
              </Field>
              {excluded && (
                <Field label="Reason" full>
                  <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="For example: own test order" />
                </Field>
              )}
              <div className="row end"><Btn kind="primary" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save'}</Btn></div>
            </form>
          </Card>
        ) : (
          o.excluded && <Banner tone="info">Excluded from reports{o.exclude_reason ? `: ${o.exclude_reason}` : '.'}</Banner>
        )}
      </div>
    </>
  );
}
