import { useCallback, useState } from 'react';
import { useApi, get, post, del, money, num, pct, fmtDate, fmtTime, monthName, qs, today, addDays, usePref, navigate, notifyChanged } from '../lib.js';
import { toneOf, Card, Stat, Btn, Banner, Empty, Loading, ErrorBox, Field, Input, Select, Tabs, Icon, RangePicker, resolveRange, PageActions, Table, Badge, Money, useToast, useConfirm, useSession, Modal, Sheet, usePrint } from '../ui.jsx';
import { MonthBars, HBars, Columns, Heatmap, ShareBar } from '../charts.jsx';

const TABS = [
  { value: 'pnl', label: 'Profit & loss' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'sales', label: 'Sales analysis', perm: 'orders:read' },
  { value: 'delivery', label: 'Delivery', perm: 'orders:read' },
  { value: 'channels', label: 'Channels', perm: 'orders:read' },
  { value: 'cashflow', label: 'Cash flow', perm: 'money:read' },
  { value: 'close', label: 'Month close', perm: 'reports:read' },
  { value: 'exports', label: 'Exports' },
];
const YEAR_NOW = Number(today().slice(0, 4));
const YEARS = [0, 1, 2, 3].map((i) => YEAR_NOW - i);
// A cost shown as a deduction: "−1,234 EGP".
const less = (x) => (x ? (x > 0 ? `−${money(x)}` : `+${money(-x)}`) : money(0));
// The last `n` complete months, newest first ("YYYY-MM").
const pastMonths = (n) => {
  const out = [];
  let m = today().slice(0, 7);
  for (let i = 0; i < n; i++) { m = addDays(`${m}-01`, -1).slice(0, 7); out.push(m); }
  return out;
};
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
// Hours in 12-hour form for the "best hours" chart: 12a, 1a … 11p.
const hourLabel = (h) => (h === 0 ? '12a' : h < 12 ? `${h}a` : h === 12 ? '12p' : `${h - 12}p`);

export default function Reports({ sub }) {
  const { can } = useSession();
  const [range, setRange] = usePref('reports-range', { preset: 'month' });
  const visible = TABS.filter((t) => !t.perm || can(t.perm));
  const tab = visible.some((t) => t.value === sub) ? sub : 'pnl';
  return (
    <>
      <div className="no-print"><Tabs value={tab} onChange={(v) => navigate('reports', v)} tabs={visible} /></div>
      {tab === 'pnl' && <PnlTab range={range} setRange={setRange} />}
      {tab === 'monthly' && <MonthlyTab />}
      {tab === 'sales' && <SalesTab />}
      {tab === 'delivery' && <DeliveryTab />}
      {tab === 'channels' && <ChannelsTab />}
      {tab === 'cashflow' && <CashTab />}
      {tab === 'close' && <CloseTab />}
      {tab === 'exports' && <ExportsTab can={can} />}
    </>
  );
}

function PnlTab({ range, setRange }) {
  const r = resolveRange(range);
  const { data, error, loading, reload } = useApi(`/reports/pnl${qs(r)}`);
  return (
    <>
      <PageActions>
        <RangePicker value={range} onChange={setRange} />
        <Btn icon="print" onClick={() => window.print()}>Print</Btn>
      </PageActions>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Loading rows={6} />}
      {data && <PnlStatement from={data.from} to={data.to} p={data.pnl} />}
    </>
  );
}

function PnlStatement({ from, to, p }) {
  return (
    <>
      <div className="grid g3">
        <Stat label="Orders" value={num(p.orders)} />
        <Stat label="Items sold" value={num(p.units)} />
        <Stat label="Average order" value={money(p.aov)} />
      </div>

      {p.cogs_missing_units > 0 && (
        <Banner tone="warn">
          {`${num(p.cogs_missing_units)} items sold have no product cost, so profit looks higher than it really is. `}
          <a className="tap-link" href="#/products">Add product costs</a>
        </Banner>
      )}

      <Card title="Profit and loss" sub={`${fmtDate(from)} – ${fmtDate(to)}`}>
        <table className="pnl">
          <tbody>
            <tr><td>Gross sales</td><td>{money(p.gross_sales)}</td></tr>
            <tr className="sub"><td>less Discounts</td><td>{less(p.discounts)}</td></tr>
            <tr className="sub"><td>less Refunds</td><td>{less(p.refunds)}</td></tr>
            <tr className="total"><td>= Net sales</td><td>{money(p.net_sales)}</td></tr>
            <tr className="sub"><td>plus Shipping charged</td><td>{money(p.shipping_income)}</td></tr>
            <tr className="total"><td>= Revenue</td><td>{money(p.revenue)}</td></tr>
            {p.friends_family_revenue > 0 && <tr className="sub"><td>of which friends & family</td><td>{money(p.friends_family_revenue)}</td></tr>}
            <tr className="sub">
              <td>
                less Product cost of items sold (COGS)
                <div className="faint" style={{ fontSize: 12, padding: '2px 0 0' }}>What the sold items cost us, from the cost entered for each product.</div>
              </td>
              <td>{less(p.cogs)}</td>
            </tr>
            <tr className="sub"><td>less Packaging & delivery</td><td>{less(p.direct_costs)}</td></tr>
            <tr className="total">
              <td>= Gross profit <span className="faint" style={{ fontWeight: 500, fontSize: 13 }}>{pct(p.gross_margin)} margin</span></td>
              <td className={toneOf(p.gross_profit)}>{money(p.gross_profit)}</td>
            </tr>
            {p.opex_by_category.map((c) => (
              <tr key={c.category_id} className="sub">
                <td>
                  <span className="dot" style={{ background: c.color, marginRight: 8 }} />{c.name}
                  {c.category_id === 'gifts' && p.gifts_missing_units > 0 && <div className="faint" style={{ fontSize: 12, padding: '2px 0 0' }}>{num(p.gifts_missing_units)} gifted pieces have no product cost</div>}
                </td>
                <td>{less(c.amount)}</td>
              </tr>
            ))}
            {p.gifts_missing_units > 0 && !p.opex_by_category.some((c) => c.category_id === 'gifts') && (
              <tr className="sub"><td><div className="faint" style={{ fontSize: 12, padding: '2px 0 0' }}>{num(p.gifts_missing_units)} gifted pieces have no product cost</div></td><td /></tr>
            )}
            <tr className="total"><td>= Operating expenses</td><td>{less(p.opex)}</td></tr>
            <tr className="grand">
              <td>= Net profit <span className="faint" style={{ fontWeight: 500, fontSize: 13 }}>{pct(p.net_margin)} margin</span></td>
              <td className={toneOf(p.net_profit)}>{money(p.net_profit)}</td>
            </tr>
          </tbody>
        </table>
      </Card>

      <Banner tone="info">Stock purchases (Production category) are not counted here when paid. They count when the items are sold, as COGS.</Banner>
    </>
  );
}

function MonthlyTab() {
  const [year, setYear] = useState(YEAR_NOW);
  const { data, error, loading, reload } = useApi(`/reports/monthly${qs({ year })}`);
  const nowKey = today().slice(0, 7);
  // Future months of the current year have no data yet, so they are hidden.
  const months = (data?.months || []).filter((m) => m.month <= nowKey);
  const rows = months.map((m) => ({
    month: m.month,
    label: monthName(m.month),
    revenue: m.revenue,
    cogs: m.cogs,
    gross: m.gross_profit,
    expenses: m.opex + m.direct_costs,
    net: m.net_profit,
    margin: m.revenue ? m.net_profit / m.revenue : null,
  }));
  const sum = (k) => rows.reduce((s, r) => s + r[k], 0);
  const totRevenue = sum('revenue');
  const totNet = sum('net');

  return (
    <>
      <div style={{ maxWidth: 160 }}>
        <Field label="Year">
          <Select value={year} onChange={(e) => setYear(Number(e.target.value))} options={YEARS} />
        </Field>
      </div>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Loading rows={5} />}
      {data && rows.length > 0 && (
        <Card title="Net profit by month" sub={String(year)}>
          <MonthBars label="Net profit" months={months.map((m) => m.month)} values={months.map((m) => m.net_profit)} posColor="var(--profit)" negColor="var(--loss)" />
        </Card>
      )}
      {data && (
        <Card title="Month by month" sub="All amounts in EGP">
          <Table
            rowKey={(r) => r.month}
            empty="No months to show yet"
            rows={rows}
            columns={[
              { key: 'label', label: 'Month', nosort: true },
              { key: 'revenue', label: 'Revenue', align: 'r', nosort: true, render: (r) => money(r.revenue) },
              { key: 'cogs', label: 'COGS', align: 'r', nosort: true, render: (r) => money(r.cogs) },
              { key: 'gross', label: 'Gross profit', align: 'r', nosort: true, render: (r) => <span className={toneOf(r.gross)}>{money(r.gross)}</span> },
              { key: 'expenses', label: 'Expenses', align: 'r', nosort: true, render: (r) => money(r.expenses) },
              { key: 'net', label: 'Net profit', align: 'r', nosort: true, render: (r) => <span className={toneOf(r.net)}>{money(r.net)}</span> },
              { key: 'margin', label: 'Net margin', align: 'r', nosort: true, render: (r) => pct(r.margin) },
            ]}
            footer={['Total', money(totRevenue), money(sum('cogs')), money(sum('gross')), money(sum('expenses')), <span className={toneOf(totNet)}>{money(totNet)}</span>, pct(totRevenue ? totNet / totRevenue : null)]}
          />
        </Card>
      )}
    </>
  );
}

// ---------- Sales analysis ----------
function SalesTab() {
  const [range, setRange] = usePref('reports-sales-range', { preset: '30d' });
  const r = resolveRange(range);
  const sales = useApi(`/reports/sales${qs(r)}`);
  const cohorts = useApi('/reports/cohorts?months=6');
  return (
    <>
      <PageActions><RangePicker value={range} onChange={setRange} /></PageActions>
      <ErrorBox error={sales.error} onRetry={sales.reload} />
      {sales.loading && !sales.data && <Loading rows={6} />}
      {sales.data && <SalesBody s={sales.data} />}
      <ErrorBox error={cohorts.error} onRetry={cohorts.reload} />
      {cohorts.loading && !cohorts.data && <Loading rows={4} />}
      {cohorts.data && <CohortsCard list={cohorts.data.cohorts || []} />}
    </>
  );
}

function SalesBody({ s }) {
  const c = s.customers;
  const totalOrders = c.new + c.returning;
  const sizes = s.size_grid.sizes;
  const heatRows = s.size_grid.rows.map((row) => ({
    key: row.key,
    label: row.title || row.key,
    values: sizes.map((z) => row.sizes[z] ?? null),
  }));
  const products = s.by_product.map((p) => ({ key: p.key, title: p.title || p.key, units: p.units, revenue: p.revenue, returned: p.returned, rate: p.return_rate }));
  const dc = s.discounts;

  return (
    <>
      <div className="grid g3">
        <Stat label="Orders" value={num(s.orders)} title="Orders placed in this period" />
        <Stat label="Refund rate" value={pct(s.returns.refund_rate)} foot={`${money(s.returns.refunded_amount)} refunded`} title="Share of orders that were refunded" />
        <Stat label="Cancellation rate" value={pct(s.cancellations.rate)} foot={`${num(s.cancellations.count)} cancelled`} title="Share of orders that were cancelled" />
        <Stat label="Shipping lost on returns" value={money(s.returns.shipping_lost)} foot={`${num(s.returns.courier_returned)} shipments returned by courier`} title="Courier fees paid on parcels that came back" />
        <Stat label="Returning customers" value={pct(totalOrders ? c.returning / totalOrders : null)} foot={`${num(c.returning)} of ${num(totalOrders)} orders`} title="Share of orders placed by customers who had ordered before" />
      </div>

      <div className="grid g2">
        <Card title="Sales by size" sub="units">
          <HBars
            format={num}
            empty="No sales in this period"
            rows={s.by_size.map((x) => ({ key: x.key, label: x.title || x.key, value: x.units, sub: `${pct(x.return_rate)} returned` }))}
          />
        </Card>
        <Card title="Best sellers" sub="by revenue">
          <Table
            rowKey={(r) => r.key}
            empty="No sales in this period"
            rows={products}
            columns={[
              { key: 'title', label: 'Product' },
              { key: 'units', label: 'Units', align: 'r', render: (r) => num(r.units) },
              { key: 'revenue', label: 'Revenue', align: 'r', render: (r) => money(r.revenue) },
              { key: 'returned', label: 'Returned', align: 'r', render: (r) => num(r.returned) },
              { key: 'rate', label: 'Return rate', align: 'r', render: (r) => pct(r.rate) },
            ]}
          />
        </Card>
      </div>

      <Card title="Size × product">
        <p className="faint" style={{ fontSize: 13, margin: '0 0 12px' }}>Units sold. Use it to plan how many of each size to produce.</p>
        <Heatmap label="Units sold by size and product" rows={heatRows} columns={sizes} format={num} cellLabel="units" />
      </Card>

      <div className="grid g3">
        <Card title="Packs vs single items" sub="revenue">
          <ShareBar
            label="Packs vs single items"
            format={money}
            parts={s.by_type.map((t) => ({ key: t.key, label: t.title || t.key, value: t.revenue }))}
          />
        </Card>
        <Card title="New vs returning customers" sub="orders">
          <ShareBar
            label="New vs returning customers"
            format={num}
            parts={[{ key: 'new', label: 'New', value: c.new }, { key: 'returning', label: 'Returning', value: c.returning }]}
          />
        </Card>
        <Card title="Colours" sub="units">
          <HBars
            format={num}
            empty="No sales in this period"
            rows={s.by_colour.map((x) => ({ key: x.key, label: x.title || x.key, value: x.units }))}
          />
        </Card>
      </div>

      <div className="grid g2">
        <Card title="Best days" sub="orders">
          <Columns
            label="Orders"
            format={num}
            axisFormat={num}
            rows={s.by_weekday.map((d) => ({ key: d.key, label: d.key, value: d.orders, sub: `${money(d.revenue)} revenue` }))}
          />
        </Card>
        <Card title="Best hours (Cairo time)" sub="orders">
          <p className="faint" style={{ fontSize: 13, margin: '0 0 12px' }}>Use this to time posts and ads.</p>
          <Columns
            label="Orders"
            format={num}
            axisFormat={num}
            rows={s.by_hour.map((h) => ({ key: h.key, label: hourLabel(h.key), title: hourLabel(h.key), value: h.orders, sub: `${money(h.revenue)} revenue` }))}
          />
        </Card>
      </div>

      <Card title="Governorates">
        <Table
          rowKey={(r) => r.key}
          empty="No orders in this period"
          rows={s.by_governorate}
          columns={[
            { key: 'key', label: 'Governorate' },
            { key: 'orders', label: 'Orders', align: 'r', render: (r) => num(r.orders) },
            { key: 'revenue', label: 'Revenue', align: 'r', render: (r) => money(r.revenue) },
            { key: 'aov', label: 'Average order', align: 'r', render: (r) => money(r.aov) },
            { key: 'refund_rate', label: 'Refund rate', align: 'r', render: (r) => pct(r.refund_rate) },
          ]}
        />
      </Card>

      <div className="grid g2">
        <Card title="Discount codes" sub="average order">
          <div className="grid g2">
            <Stat label="With a code" value={money(dc.with_code.aov)} foot={`${num(dc.with_code.orders)} orders`} />
            <Stat label="Without a code" value={money(dc.without_code.aov)} foot={`${num(dc.without_code.orders)} orders`} />
          </div>
        </Card>
        <Card title="Cancellation reasons">
          <HBars
            format={num}
            empty="No cancellations in this period"
            rows={s.cancellations.reasons.map((x) => ({ key: x.key, label: cap(x.key), value: x.n }))}
          />
        </Card>
      </div>
    </>
  );
}

function CohortsCard({ list }) {
  const longest = Math.max(0, ...list.map((c) => c.months.length));
  const columns = Array.from({ length: longest }, (_, i) => `Month ${i + 1}`);
  const rows = list.filter((c) => c.size > 0).map((c) => ({
    key: c.month,
    label: `${monthName(c.month)} · ${num(c.size)} customers`,
    values: columns.map((_, i) => {
      const m = c.months.find((x) => x.offset === i);
      return m ? Math.round(m.rate * 100) : null;
    }),
  }));
  return (
    <Card title="Customer cohorts" sub="repeat orders">
      <p className="faint" style={{ fontSize: 13, margin: '0 0 12px' }}>Of the customers who first ordered in a month, the share who ordered again in each later month.</p>
      <Heatmap label="Customer cohorts" rows={rows} columns={columns} format={(x) => `${x}%`} cellLabel="of customers" />
    </Card>
  );
}

// ---------- Delivery ----------
// Hours as "x h" under two days, then "x.x days".
const shipTime = (h) => (h == null ? '—' : h < 48 ? `${h < 10 ? h.toFixed(1) : Math.round(h)} h` : `${(h / 24).toFixed(1)} days`);
const dayCount = (d) => (d == null ? '—' : `${d.toFixed(1)} days`);

function DeliveryTab() {
  const [range, setRange] = usePref('reports-delivery-range', { preset: '30d' });
  const r = resolveRange(range);
  const { data, error, loading, reload } = useApi(`/reports/fulfillment${qs(r)}`);
  return (
    <>
      <PageActions><RangePicker value={range} onChange={setRange} /></PageActions>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Loading rows={6} />}
      {data && (data.has_data
        ? <DeliveryBody d={data} />
        : <Empty title="No delivery times yet">Delivery times come from Shopify's fulfilment data. They appear after Shopify is connected and orders are marked shipped.</Empty>)}
    </>
  );
}

function DeliveryBody({ d }) {
  const s = d.summary;
  const timeColumns = (first) => [
    { key: 'key', label: first },
    { key: 'orders', label: 'Orders', align: 'r', render: (r) => num(r.orders) },
    { key: 'shipped', label: 'Shipped', align: 'r', render: (r) => num(r.shipped) },
    { key: 'ship_hours', label: 'Median ship time', align: 'r', render: (r) => shipTime(r.ship_hours) },
    { key: 'delivered', label: 'Delivered', align: 'r', render: (r) => num(r.delivered) },
    { key: 'delivery_days', label: 'Median delivery', align: 'r', render: (r) => dayCount(r.delivery_days) },
  ];
  const govBars = d.by_governorate
    .filter((g) => g.delivery_days != null)
    .map((g) => ({ key: g.key, label: g.key, value: g.delivery_days }))
    .sort((a, b) => b.value - a.value);

  return (
    <>
      <div className="grid g4">
        <Stat label="Median time to ship" value={shipTime(s.ship_hours)} title="Middle value of the time from order to shipped" />
        <Stat label="Shipped within 24 hours" value={pct(s.within_24h)} foot="of shipped orders" title="Share of shipped orders that left within a day of the order" />
        <Stat label="Median delivery time" value={dayCount(s.delivery_days)} title="Middle value of the time from shipped to delivered" />
        <Stat label="Delivered" value={`${num(s.delivered)} of ${num(s.shipped)}`} foot="of shipped orders" />
      </div>

      <Card title="By governorate">
        <Table rowKey={(r) => r.key} empty="No orders in this period" rows={d.by_governorate} columns={timeColumns('Governorate')} />
      </Card>

      <Card title="Median delivery by governorate" sub="days">
        <HBars rows={govBars} format={(x) => `${x.toFixed(1)} days`} empty="No delivered orders in this period" />
      </Card>

      <Card title="By courier">
        <Table rowKey={(r) => r.key} empty="No orders in this period" rows={d.by_courier} columns={timeColumns('Courier')} />
      </Card>
    </>
  );
}

// ---------- Channels ----------
const orDefault = (k, fallback) => k || fallback;

function ChannelsTab() {
  const [range, setRange] = usePref('reports-channels-range', { preset: '30d' });
  const r = resolveRange(range);
  const { data, error, loading, reload } = useApi(`/reports/channels${qs(r)}`);
  return (
    <>
      <PageActions><RangePicker value={range} onChange={setRange} /></PageActions>
      <p style={{ margin: 0 }}>Where buyers came from, from Shopify's own visit data (the last visit before the order).</p>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Loading rows={6} />}
      {data && <ChannelsBody c={data} />}
    </>
  );
}

function ChannelsBody({ c }) {
  const byRevenue = [...c.channels].sort((a, b) => b.revenue - a.revenue);
  const top = byRevenue[0];
  const campaigns = c.campaigns.map((x) => ({ ...x, avg: x.orders ? Math.round(x.revenue / x.orders) : null }));

  return (
    <>
      <div className="grid g3">
        <Stat label="Orders with source data" value={`${num(c.with_data)} of ${num(c.orders)}`} title="Orders that Shopify recorded a visit for" />
        <Stat label="Top channel by revenue" value={top ? orDefault(top.key, 'Unknown') : '—'} foot={top ? money(top.revenue) : undefined} />
        <Stat label="Average days from first visit to order" value={dayCount(c.days_to_convert)} title="Average time from a buyer's first visit to their order" />
      </div>

      {c.with_data === 0 ? (
        <Empty title="No visit data yet">Shopify adds where each buyer came from to new orders once the store is connected (it needs the read_orders permission).</Empty>
      ) : (
        <>
          <Card title="Revenue by channel">
            <HBars
              empty="No sales in this period"
              rows={byRevenue.map((x) => ({ key: x.key, label: orDefault(x.key, 'Unknown'), value: x.revenue, sub: `${num(x.orders)} orders` }))}
            />
          </Card>

          <Card title="Campaigns (UTM)">
            <Table
              rowKey={(r) => r.key ?? 'none'}
              empty="No campaign tags in this period"
              rows={campaigns}
              columns={[
                { key: 'key', label: 'Campaign', render: (r) => orDefault(r.key, 'No campaign tag') },
                { key: 'orders', label: 'Orders', align: 'r', render: (r) => num(r.orders) },
                { key: 'revenue', label: 'Revenue', align: 'r', render: (r) => money(r.revenue) },
                { key: 'avg', label: 'Average order', align: 'r', render: (r) => money(r.avg) },
              ]}
            />
          </Card>

          <Card title="Landing pages">
            <Table
              rowKey={(r) => r.key ?? 'none'}
              empty="No landing pages in this period"
              rows={c.landing_pages}
              columns={[
                { key: 'key', label: 'Page', render: (r) => orDefault(r.key, 'Unknown') },
                { key: 'orders', label: 'Orders', align: 'r', render: (r) => num(r.orders) },
                { key: 'revenue', label: 'Revenue', align: 'r', render: (r) => money(r.revenue) },
              ]}
            />
          </Card>
        </>
      )}

      <p style={{ margin: 0 }}><a className="tap-link" href="#/marketing">Compare with ads</a></p>
    </>
  );
}

// ---------- Cash flow ----------
function CashTab() {
  const [year, setYear] = useState(YEAR_NOW);
  const cf = useApi(`/reports/cashflow${qs({ year })}`);
  const fc = useApi('/reports/forecast');
  const nowKey = today().slice(0, 7);
  // Future months have no data yet, so they are hidden (same as the monthly tab).
  const months = (cf.data?.months || []).filter((m) => m.month <= nowKey);
  const sum = (k) => months.reduce((s, m) => s + m[k], 0);

  return (
    <>
      <p style={{ margin: 0 }}>Cash flow is money that actually moved in or out of your accounts. Expenses a partner paid personally are not here (they are in Partners).</p>

      <ErrorBox error={fc.error} onRetry={fc.reload} />
      {fc.loading && !fc.data && <Loading rows={4} />}
      {fc.data && <Forecast f={fc.data} />}

      <div style={{ maxWidth: 160 }}>
        <Field label="Year">
          <Select value={year} onChange={(e) => setYear(Number(e.target.value))} options={YEARS} />
        </Field>
      </div>
      <ErrorBox error={cf.error} onRetry={cf.reload} />
      {cf.loading && !cf.data && <Loading rows={5} />}
      {cf.data && months.length > 0 && (
        <Card title="Net cash flow" sub={String(year)}>
          <MonthBars label="Net cash flow" months={months.map((m) => m.month)} values={months.map((m) => m.net)} posColor="var(--profit)" negColor="var(--loss)" />
        </Card>
      )}
      {cf.data && (
        <Card title="Month by month" sub="All amounts in EGP">
          <Table
            rowKey={(r) => r.month}
            empty="No months to show yet"
            rows={months}
            columns={[
              { key: 'month', label: 'Month', render: (r) => monthName(r.month) },
              { key: 'opening', label: 'Opening', align: 'r', render: (r) => money(r.opening) },
              { key: 'sales', label: 'Sales in', align: 'r', render: (r) => money(r.sales) },
              { key: 'other_income', label: 'Other income', align: 'r', render: (r) => money(r.other_income) },
              { key: 'capital_in', label: 'Partner money in', align: 'r', render: (r) => money(r.capital_in) },
              { key: 'expenses', label: 'Expenses', align: 'r', render: (r) => money(r.expenses) },
              { key: 'stock_purchases', label: 'Stock purchases', align: 'r', render: (r) => money(r.stock_purchases) },
              { key: 'withdrawals', label: 'Partner withdrawals', align: 'r', render: (r) => money(r.withdrawals) },
              { key: 'net', label: 'Net', align: 'r', render: (r) => <Money v={r.net} tone /> },
              { key: 'closing', label: 'Closing', align: 'r', render: (r) => money(r.closing) },
            ]}
            footer={['Total', '', money(sum('sales')), money(sum('other_income')), money(sum('capital_in')), money(sum('expenses')), money(sum('stock_purchases')), money(sum('withdrawals')), money(sum('net')), '']}
          />
        </Card>
      )}
    </>
  );
}

function Forecast({ f }) {
  const horizons = f.horizons;
  const h90 = horizons.find((x) => x.days === 90);
  const lines = [
    { key: 'recurring', label: 'Recurring costs due', hint: 'Recurring costs due before the date.', get: (x) => x.recurring },
    { key: 'factory', label: 'Factory owed', hint: 'What we owe the factories for stock. Same at every date.', get: (x) => x.factory_owed },
    { key: 'known', label: 'Expected cash (known)', hint: 'Cash we can count on by the date.', get: (x) => x.known },
    { key: 'pace', label: 'At recent pace', hint: 'Cash if the last 60 days of sales and spending continue.', get: (x) => x.at_pace },
  ];
  const columns = [
    { key: 'label', label: 'Measure', nosort: true, render: (r) => (<>{r.label}<div className="faint" style={{ fontSize: 12.5 }}>{r.hint}</div></>) },
    ...horizons.map((x) => ({
      key: `d${x.days}`,
      label: <>{`${x.days} days`}<div className="faint" style={{ fontSize: 12, fontWeight: 400 }}>to {fmtDate(x.until)}</div></>,
      mobileLabel: `${x.days} days · to ${fmtDate(x.until, { day: 'numeric', month: 'short' })}`,
      align: 'r',
      nosort: true,
      render: (r) => <span className={r.get(x) < 0 ? 'bad' : undefined}>{money(r.get(x))}</span>,
    })),
  ];

  return (
    <Card title="Forecast" sub={`as of ${fmtDate(f.today)}`}>
      <div className="grid g4">
        <Stat label="Cash in accounts" tone={f.cash < 0 ? 'bad' : undefined} value={money(f.cash)} title="Balance of all accounts except the courier" />
        <Stat label="Held by courier" value={money(f.courier_held)} title="Cash collected by couriers and not yet paid to us" />
        <Stat label="COD not yet collected" value={money(f.pending_cod)} foot={`${num(f.pending_cod_orders)} orders`} title="Cash on delivery for orders that have not been paid yet" />
        <Stat label="Owed to factories" value={money(f.factory_owed)} title="Stock payments still owed to factories" />
      </div>

      <div style={{ marginTop: 16 }}>
        <Table rowKey={(r) => r.key} empty="No forecast yet" rows={lines} columns={columns} />
      </div>
      <p className="faint" style={{ fontSize: 13, margin: '10px 0 0' }}>
        Expected cash = cash + held by courier + COD not yet collected − recurring costs due − factory owed. At recent pace = cash + held by courier + the average daily change of the last 60 days × days.
      </p>

      {h90 && (
        <div style={{ marginTop: 20 }}>
          <h3 style={{ fontSize: 15, margin: '0 0 8px' }}>Recurring costs in the next 90 days</h3>
          <Table
            rowKey={(r) => r.key}
            empty="No recurring costs due in the next 90 days"
            rows={h90.recurring_items.map((x, i) => ({ ...x, key: `${i}` }))}
            columns={[
              { key: 'date', label: 'Date', nosort: true, render: (r) => fmtDate(r.date) },
              { key: 'description', label: 'Description', nosort: true },
              { key: 'amount', label: 'Amount', align: 'r', nosort: true, render: (r) => money(r.amount) },
            ]}
          />
        </div>
      )}
    </Card>
  );
}

// ---------- Month close ----------
function CloseTab() {
  const { can } = useSession();
  const toast = useToast();
  const confirm = useConfirm();
  const locks = useApi('/locks');
  const list = locks.data?.locks || [];
  const closed = new Set(list.map((l) => l.month));
  const options = pastMonths(12);
  const [month, setMonth] = useState(options[0]);
  const [check, setCheck] = useState(null);
  const [checking, setChecking] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  // A result only counts for the month it was run for.
  const current = check && check.month === month ? check : null;
  const isClosed = closed.has(month);

  async function runCheck(m) {
    setChecking(true);
    setCheck(null);
    try { setCheck(await get(`/locks/${m}/check`)); }
    catch (e) { toast(e.message, 'bad'); }
    finally { setChecking(false); }
  }

  async function closeMonth() {
    if (!(await confirm(`Close ${monthName(month)}? Nothing dated in it can be added, edited or deleted until an owner reopens it.`, { confirmLabel: 'Close month' }))) return;
    setBusy(true);
    try {
      await post('/locks', { month, note: note.trim() || undefined });
      toast(`${monthName(month)} closed`);
      setNote('');
      locks.reload();
      notifyChanged();
      runCheck(month);
    } catch (e) { toast(e.message, 'bad'); }
    finally { setBusy(false); }
  }

  async function reopen(l) {
    if (!(await confirm(`Reopen ${monthName(l.month)}? Its numbers can change again until it is closed.`, { confirmLabel: 'Reopen' }))) return;
    setBusy(true);
    try {
      await del(`/locks/${l.month}`);
      toast(`${monthName(l.month)} reopened`);
      locks.reload();
      notifyChanged();
      if (check?.month === l.month) runCheck(l.month);
    } catch (e) { toast(e.message, 'bad'); }
    finally { setBusy(false); }
  }

  return (
    <>
      <p style={{ margin: 0 }}>Closing a month freezes your own records in it: expenses, money movements, settlements, courier statements, product costs and share changes dated in it can't be added, edited or deleted until an owner reopens it. Shopify still syncs late refunds and cancellations on old orders, so the table shows if a closed month's profit has changed since it was closed. Close a month after the courier statement and all receipts are in.</p>

      {can('books:close') && (
        <Card title="Check and close a month">
          <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div style={{ maxWidth: 240, flex: '1 1 200px' }}>
              <Field label="Month">
                <Select
                  value={month}
                  onChange={(e) => { setMonth(e.target.value); setCheck(null); }}
                  options={options.map((m) => ({ value: m, label: closed.has(m) ? `${monthName(m)} (closed)` : monthName(m) }))}
                />
              </Field>
            </div>
            <Btn onClick={() => runCheck(month)} disabled={checking || busy}>{checking ? 'Checking…' : 'Check'}</Btn>
          </div>

          {!current && !checking && <p className="faint" style={{ fontSize: 13, marginBottom: 0 }}>Run a check to see the numbers and anything still open for this month.</p>}

          {current && (
            <div style={{ marginTop: 16, display: 'grid', gap: 14 }}>
              <div className="grid g3">
                <Stat label="Revenue" value={money(current.pnl.revenue)} />
                <Stat label="Net profit" tone={toneOf(current.pnl.net_profit)} value={money(current.pnl.net_profit)} foot={`${pct(current.pnl.net_margin)} margin`} />
                <Stat label="Orders" value={num(current.pnl.orders)} />
              </div>

              <div style={{ display: 'grid', gap: 8 }}>
                {current.issues.length === 0 && <p style={{ margin: 0 }}>No issues found.</p>}
                {current.issues.map((i, n) => (
                  <div className="row" style={{ gap: 8, alignItems: 'flex-start' }} key={n}>
                    <Badge tone={i.level === 'block' ? 'bad' : 'warn'}>{i.level === 'block' ? 'Must fix' : 'Check'}</Badge>
                    <span>{i.text}</span>
                  </div>
                ))}
              </div>

              {current.pending.length > 0 && (
                <div>
                  <p style={{ margin: '0 0 8px' }}>{num(current.pending.length)} {current.pending.length > 1 ? 'expenses are' : 'expense is'} still waiting for approval. <a className="tap-link" href="#/expenses">Review expenses</a></p>
                  <Table
                    rowKey={(r) => r.id}
                    rows={current.pending}
                    columns={[
                      { key: 'date', label: 'Date', nosort: true, render: (r) => fmtDate(r.date) },
                      { key: 'description', label: 'Description', nosort: true },
                      { key: 'amount', label: 'Amount', align: 'r', nosort: true, render: (r) => money(r.amount) },
                    ]}
                  />
                </div>
              )}

              {isClosed && <p style={{ margin: 0 }}>This month is already closed.</p>}
              {!isClosed && !current.can_close && <p style={{ margin: 0 }}>This month cannot be closed yet. Fix the items marked Must fix first.</p>}

              <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                <div style={{ flex: '1 1 220px' }}>
                  <Field label="Note" hint="Optional. Saved with the month.">
                    <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />
                  </Field>
                </div>
                <Btn kind="primary" onClick={closeMonth} disabled={busy || isClosed || !current.can_close || !can('books:close')}>Close month</Btn>
              </div>
            </div>
          )}
        </Card>
      )}

      <ErrorBox error={locks.error} onRetry={locks.reload} />
      {locks.loading && !locks.data && <Loading rows={3} />}
      {locks.data && (
        <Card title="Closed months" sub={`${list.length} closed`}>
          <Table
            rowKey={(r) => r.month}
            empty="No months closed yet"
            rows={list}
            columns={[
              { key: 'month', label: 'Month', nosort: true, render: (r) => monthName(r.month) },
              { key: 'locked_by_name', label: 'Closed by', nosort: true, render: (r) => r.locked_by_name || '—' },
              { key: 'locked_at', label: 'When', nosort: true, render: (r) => fmtTime(r.locked_at) },
              { key: 'net', label: 'Net profit at close', align: 'r', nosort: true, render: (r) => <Money v={r.snapshot?.net_profit} tone /> },
              { key: 'now', label: 'Net profit now', align: 'r', nosort: true, render: (r) => (r.current_net_profit == null ? '—' : r.current_net_profit === r.snapshot?.net_profit ? <span className="faint">Unchanged</span> : <span><Badge tone="warn">Changed</Badge> <Money v={r.current_net_profit} tone /></span>) },
              { key: 'note', label: 'Note', nosort: true, render: (r) => r.note || '—' },
              ...(can('books:reopen') ? [{ key: 'reopen', label: 'Action', nosort: true, render: (r) => <Btn size="sm" disabled={busy} onClick={() => reopen(r)}>Reopen</Btn> }] : []),
            ]}
          />
        </Card>
      )}
    </>
  );
}

function ExportsTab({ can }) {
  const [tx, setTx] = useState({ preset: 'month' });
  const [orders, setOrders] = useState({ preset: 'month' });
  const [year, setYear] = useState(YEAR_NOW);
  const txRange = resolveRange(tx);
  const orderRange = resolveRange(orders);

  return (
    <>
      <div className="grid g2">
        {can('money:read') && (
          <ExportCard title="Transactions" sub="Expenses, income, capital, withdrawals and settlements" href={`/api/export/transactions${qs(txRange)}`} label="Download transactions CSV" pdf={{ title: 'Transactions', period: rangeLabel(txRange) }}>
            <RangePicker value={tx} onChange={setTx} />
          </ExportCard>
        )}
        {can('orders:read') && (
          <ExportCard title="Orders" sub="One row per order" href={`/api/export/orders${qs(orderRange)}`} label="Download orders CSV" pdf={{ title: 'Orders', period: rangeLabel(orderRange) }}>
            <RangePicker value={orders} onChange={setOrders} />
          </ExportCard>
        )}
        <ExportCard title="Monthly P&L" sub="Twelve months of one year" href={`/api/export/pnl${qs({ year })}`} label="Download monthly P&L CSV" pdf={{ title: 'Monthly profit & loss', period: String(year) }}>
          <div style={{ maxWidth: 160 }}>
            <Field label="Year">
              <Select value={year} onChange={(e) => setYear(Number(e.target.value))} options={YEARS} />
            </Field>
          </div>
        </ExportCard>
      </div>
      <p className="faint" style={{ fontSize: 13, margin: 0 }}>The CSV opens in Excel. The PDF has the IVY logo and is ready to send or print. Amounts are in EGP.</p>
    </>
  );
}

function ExportCard({ title, sub, href, label, pdf, children }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <Card title={title} sub={sub}>
      <div style={{ display: 'grid', gap: 14 }}>
        {children}
        <div className="row">
          <a className="btn primary" href={href} download><Icon name="download" />{label}</a>
          {pdf && <Btn icon="print" onClick={() => setOpen(true)}>PDF</Btn>}
        </div>
      </div>
      {open && <ExportPdf href={href} {...pdf} onClose={close} />}
    </Card>
  );
}

const rangeLabel = (r) => `${fmtDate(r.from)} – ${fmtDate(r.to)}`;
const NUMERIC = /^[−-]?\d+(\.\d+)?$/;

// The same table as the CSV, on an A4 sheet with the IVY logo. Wide tables print in landscape.
function ExportPdf({ href, title, period, onClose }) {
  const api = href.replace(/^\/api/, '');
  const { data, error, loading, reload } = useApi(`${api}${api.includes('?') ? '&' : '?'}format=json`);
  const wide = (data?.headers.length || 0) > 7;
  const right = data ? data.headers.map((_, i) => data.rows.length > 0 && data.rows.every((r) => r[i] === '' || NUMERIC.test(r[i]))) : [];
  const sheet = data && (
    <div className={wide ? 'sheet-landscape' : ''}>
      <Sheet title={title} sub={period} meta={[['Rows', String(data.rows.length)], ['Amounts', 'EGP']]}>
        <table>
          <thead><tr>{data.headers.map((h, i) => <th key={h} className={right[i] ? 'r' : ''}>{h}</th>)}</tr></thead>
          <tbody>
            {data.rows.length ? data.rows.map((r, j) => <tr key={j}>{r.map((x, i) => <td key={i} className={right[i] ? 'r' : ''}>{x}</td>)}</tr>)
              : <tr><td colSpan={data.headers.length}>Nothing in this period.</td></tr>}
          </tbody>
        </table>
      </Sheet>
    </div>
  );
  const [print, portal] = usePrint(sheet);
  return (
    <Modal wide title={`${title}: PDF`} onClose={onClose} footer={<>
      <Btn onClick={onClose}>Close</Btn>
      {data && <Btn kind="primary" icon="download" onClick={() => print(`IVY ${data.name}`)}>Download PDF</Btn>}
    </>}>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Loading rows={4} />}
      {data && <div className="sheet-wrap">{sheet}</div>}
      {portal}
    </Modal>
  );
}
