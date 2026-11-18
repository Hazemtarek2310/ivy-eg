import { useState } from 'react';
import { useApi, money, num, fmtDate, qs } from '../lib.js';
import { Card, Stat, Btn, Badge, Banner, Loading, ErrorBox, Table, PageActions, RangePicker, resolveRange } from '../ui.jsx';

// Label for the discount a code gives.
function valueLabel(v) {
  if (!v) return '—';
  switch (v.type) {
    case 'percent': return `${v.percent}% off`;
    case 'amount': return `${money(v.amount)} off`;
    case 'free_shipping': return 'Free delivery';
    case 'buy_x_get_y': return 'Buy X get Y';
    case 'app': return 'App discount';
    default: return '—';
  }
}

// Status badge: words plus tone, never colour alone.
function statusBadge(c, shopifyOk = true) {
  if (!c.in_shopify && !shopifyOk) return '—'; // the Shopify list could not be loaded, so nothing is known
  if (!c.in_shopify) return <Badge title="Seen on orders but not found in Shopify (deleted or renamed)">Not in Shopify</Badge>;
  if (c.status === 'active') return <Badge tone="good">Active</Badge>;
  if (c.status === 'scheduled') return <Badge tone="info">Scheduled</Badge>;
  if (c.status === 'expired') return <Badge>Expired</Badge>;
  return '—';
}

// Plain-text status, used for sorting.
function statusText(c) {
  if (!c.in_shopify) return 'Not in Shopify';
  return { active: 'Active', scheduled: 'Scheduled', expired: 'Expired' }[c.status] || '';
}

// Code cell: the code, the Shopify title when it differs, and the partner when there is one.
function codeCell(c) {
  const showTitle = c.title && c.title.trim().toLowerCase() !== c.code.toLowerCase();
  return (
    <>
      <span className="mono">{c.code}</span>
      {(showTitle || c.partner) && (
        <div className="faint" style={{ fontSize: 12.5 }}>
          {showTitle && <span>{c.title}</span>}
          {showTitle && c.partner && <span> · </span>}
          {c.partner && <span>Partner: <a href="#/marketing/partners">{c.partner.name}</a></span>}
        </div>
      )}
    </>
  );
}

export default function CodesTab({ range, setRange }) {
  const r = resolveRange(range);
  const [fresh, setFresh] = useState(0);
  const { data, error, loading, reload } = useApi('/marketing/codes' + qs({ ...r, fresh: fresh ? '1' : '' }), [fresh]);

  const codes = data?.codes || [];
  const sales = codes.filter((c) => c.group === 'sale');
  const gifts = codes.filter((c) => c.group === 'gift');
  const shopifyCount = codes.filter((c) => c.in_shopify).length;
  const activeCount = codes.filter((c) => c.in_shopify && c.status === 'active').length;
  const usedCount = codes.filter((c) => c.orders + c.gift_orders > 0).length;
  const salesRevenue = sales.reduce((s, c) => s + (c.revenue || 0), 0);
  const salesOrders = sales.reduce((s, c) => s + (c.orders || 0), 0);
  const discountGiven = sales.reduce((s, c) => s + (c.discount || 0), 0);

  const salesColumns = [
    { key: 'code', label: 'Code', render: codeCell },
    { key: 'value', label: 'Discount', sort: (c) => valueLabel(c.value), render: (c) => valueLabel(c.value) },
    { key: 'status', label: 'Status', sort: statusText, render: (c) => statusBadge(c, data?.shopify?.ok !== false) },
    { key: 'orders', label: 'Orders', align: 'r', render: (c) => num(c.orders) },
    { key: 'customers', label: 'Customers', align: 'r', render: (c) => num(c.customers) },
    { key: 'revenue', label: 'Revenue', align: 'r', render: (c) => money(c.revenue) },
    { key: 'discount', label: 'Discount given', align: 'r', render: (c) => money(c.discount) },
    { key: 'orders_all_time', label: 'Orders, all time', align: 'r', render: (c) => num(c.orders_all_time) },
    { key: 'last_used', label: 'Last used', sort: (c) => c.last_used || '', render: (c) => (c.last_used ? fmtDate(c.last_used) : '—') },
  ];

  const giftColumns = [
    { key: 'code', label: 'Code', render: codeCell },
    { key: 'value', label: 'Discount', sort: (c) => valueLabel(c.value), render: (c) => valueLabel(c.value) },
    { key: 'status', label: 'Status', sort: statusText, render: (c) => statusBadge(c, data?.shopify?.ok !== false) },
    { key: 'gift_orders', label: 'Gift orders', align: 'r', render: (c) => num(c.gift_orders) },
    { key: 'orders', label: 'Orders', align: 'r', render: (c) => num(c.orders) },
    { key: 'orders_all_time', label: 'Orders, all time', align: 'r', render: (c) => num(c.orders_all_time) },
    { key: 'last_used', label: 'Last used', sort: (c) => c.last_used || '', render: (c) => (c.last_used ? fmtDate(c.last_used) : '—') },
  ];

  return (
    <>
      <PageActions>
        <RangePicker value={range} onChange={setRange} />
        <Btn icon="refresh" onClick={() => setFresh((n) => n + 1)}>Refresh from Shopify</Btn>
      </PageActions>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Card><Loading rows={4} /></Card>}
      {data && (
        <>
          {!data.shopify.ok && <div style={{ marginBottom: 16 }}><Banner tone="info">{data.shopify.error}</Banner></div>}
          <div className="grid g4">
            <Stat label="Codes in Shopify" value={num(shopifyCount)} foot={`${num(activeCount)} active`} />
            <Stat label="Used in this period" value={num(usedCount)} />
            <Stat label="Sales from codes" value={money(salesRevenue)} foot={`${num(salesOrders)} orders`} />
            <Stat label="Discount given" value={money(discountGiven)} />
          </div>

          <div style={{ marginTop: 16 }}>
            <Card title="Sales codes" sub="Every code customers can use, with the orders that used it in this period. Revenue is products after discounts, minus refunds, without delivery.">
              <Table
                rows={sales}
                rowKey={(c) => c.code}
                empty="No sales codes yet. Create codes in Shopify or from Marketing → IVY partners."
                columns={salesColumns}
              />
            </Card>
          </div>

          <div style={{ marginTop: 16 }}>
            <Card title="Gift codes" sub="GIFT-… and FF-… codes. Their orders are gifts or friends & family, so they never count as sales.">
              <Table
                rows={gifts}
                rowKey={(c) => c.code}
                empty="No gift codes yet"
                columns={giftColumns}
              />
            </Card>
          </div>
        </>
      )}
    </>
  );
}
