import { useCallback, useState } from 'react';
import { useApi, put, money, num, pct, ratio, qs, usePref, fmtDate, fmtTime, today, addDays, toEgp } from '../lib.js';
import { toneOf, Card, Stat, Btn, Empty, Loading, ErrorBox, RangePicker, resolveRange, PageActions, Icon, Banner, Modal, Field, Input, MoneyInput, useToast, useSession } from '../ui.jsx';
import { TimeChart, HBars, Progress } from '../charts.jsx';

const change = (a, b) => (b ? (a - b) / Math.abs(b) : null);
const METRIC_LABEL = { revenue: 'Revenue', orders: 'Orders', net_profit: 'Net profit', ad_spend: 'Ad spend' };

export default function Overview() {
  const { can } = useSession();
  const [range, setRange] = usePref('overview-range', { preset: 'month' });
  const r = resolveRange(range);
  const { data, error, loading, reload } = useApi(`/dashboard${qs(r)}`);
  const [sharing, setSharing] = useState(false);
  const closeShare = useCallback(() => setSharing(false), []);

  return (
    <>
      <PageActions>
        <RangePicker value={range} onChange={setRange} />
        <Btn icon="link" onClick={() => setSharing(true)}>Share summary</Btn>
      </PageActions>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <div className="grid g4">{[0, 1, 2, 3].map((i) => <div key={i} className="card"><Loading rows={2} /></div>)}</div>}
      {data && <Body d={data} can={can} />}
      {sharing && <DigestModal onClose={closeShare} />}
    </>
  );
}

function Body({ d, can }) {
  const k = d.kpis, p = d.prev_kpis;
  const prevLabel = `vs ${fmtDate(d.prev.from, { day: 'numeric', month: 'short' })} – ${fmtDate(d.prev.to, { day: 'numeric', month: 'short' })}`;
  const hasAds = d.days.some((x) => x.ad_spend);
  // Gift orders waiting for a choice are added here; the link opens the To classify tab.
  // Orders with the courier for more than 5 days open the Shipments tab.
  const extra = [
    ...(d.to_classify > 0 ? [{ level: 'info', text: `${num(d.to_classify)} gift order${d.to_classify === 1 ? '' : 's'} to classify`, link: 'orders/to-classify' }] : []),
    ...(d.stuck_with_courier > 0 ? [{ level: 'warn', text: `${num(d.stuck_with_courier)} order${d.stuck_with_courier === 1 ? '' : 's'} with the courier for more than 5 days`, link: 'courier/shipments' }] : []),
  ];
  const alerts = extra.length ? [...d.alerts, ...extra] : d.alerts;
  const adSpend = d.days.reduce((s, x) => s + (x.ad_spend || 0), 0);
  return (
    <>
      {d.sample && (
        <Banner tone="warn">You are looking at <strong>sample data</strong>. Connect Shopify in <a className="tap-link" href="#/settings/integrations">Settings → Integrations</a> to see your real orders, then clear the sample data there.</Banner>
      )}

      {d.order_money && can('money:read') && (
        <p className="muted" style={{ margin: '0 0 12px', fontSize: 13.5 }}>
          Automatic order money: {d.order_money.on
            ? <>on since {fmtDate(d.order_money.from)} · last run {d.order_money.last_run_at ? fmtTime(d.order_money.last_run_at) : 'not yet'}</>
            : <>off · <a className="tap-link" href="#/accounts">Switch it on in Cash &amp; accounts</a></>}
        </p>
      )}
      <div className="grid g4">
        <Stat label="Revenue" value={money(k.revenue)} delta={change(k.revenue, p.revenue)} foot={prevLabel} title="Net sales after discounts and refunds, plus shipping charged" spark={d.days.map((x) => x.revenue)} />
        <Stat label="Orders" value={num(k.orders)} delta={change(k.orders, p.orders)} foot={`${num(k.units)} items`} spark={d.days.map((x) => x.orders)} />
        <Stat label="Net profit" tone={toneOf(k.net_profit)} value={money(k.net_profit)} delta={change(k.net_profit, p.net_profit)} foot={k.revenue ? `${pct(k.net_margin)} margin` : null} title="Revenue minus product costs, direct costs and operating expenses" />
        <Stat label="Average order" value={money(k.aov)} delta={change(k.aov, p.aov)} foot={`${d.unfulfilled} to ship`} />
      </div>
      <div className="grid g4">
        <Stat label="Gross margin" value={pct(k.gross_margin)} foot={`${money(k.gross_profit)} gross profit`} title="Gross profit as a share of revenue. Gross profit is revenue minus product costs and packaging & delivery." />
        <Stat label="Ad spend" value={money(adSpend)} foot={adSpend > 0 ? `${ratio(k.revenue / adSpend)} MER` : 'No ad spend in this period'} title="Meta ad spend in this period. MER is revenue divided by ad spend." />
        {d.cash && can('money:read') && (
          <Stat label="Cash in accounts" tone={d.cash.total < 0 ? 'bad' : undefined} value={money(d.cash.total)} foot="all accounts incl. courier" />
        )}
        <Stat label="Units sold" value={num(k.units)} title="Items in orders that count in this period, after returns" />
      </div>

      {alerts.length > 0 && (
        <Card title="Needs attention">
          <div className="alert-list">
            {alerts.map((a, i) => (
              <a key={i} className="alert-item" href={`#/${a.link}`} style={{ color: 'inherit' }}>
                <Icon name={a.level === 'info' ? 'info' : 'alert'} style={{ color: a.level === 'danger' ? 'var(--bad)' : a.level === 'warn' ? 'var(--warn)' : 'var(--info)' }} />
                <span style={{ flex: 1 }}>{a.text}{a.amount ? <strong className="num"> · {money(a.amount)}</strong> : null}{a.items && <span className="faint" style={{ display: 'block', fontSize: 12.5 }}>{a.items.slice(0, 4).join(' · ')}{a.items.length > 4 ? ' …' : ''}</span>}</span>
                <Icon name="arrow" className="faint" />
              </a>
            ))}
          </div>
        </Card>
      )}

      {can('reports:read') && <TargetsCard can={can} />}

      <div className="grid g3">
        <Card title="Revenue by day" className="span2">
          <TimeChart label="Revenue by day" dates={d.days.map((x) => x.date)} series={[{ key: 'rev', label: 'Revenue', type: 'bar', values: d.days.map((x) => x.revenue) }]} />
        </Card>
        <Card title="Profit summary" sub={`${fmtDate(d.from, { day: 'numeric', month: 'short' })} – ${fmtDate(d.to, { day: 'numeric', month: 'short' })}`}>
          <table className="pnl">
            <tbody>
              <tr><td>Revenue</td><td>{money(k.revenue)}</td></tr>
              {k.friends_family_revenue > 0 && <tr className="sub"><td>of which friends & family</td><td>{money(k.friends_family_revenue)}</td></tr>}
              <tr className="sub"><td>Product costs (COGS)</td><td>{k.cogs ? `−${money(k.cogs)}` : money(0)}</td></tr>
              <tr className="sub"><td>Packaging & delivery</td><td>{k.direct_costs ? `−${money(k.direct_costs)}` : money(0)}</td></tr>
              <tr className="total"><td>Gross profit</td><td className={toneOf(k.gross_profit)}>{money(k.gross_profit)}</td></tr>
              <tr className="sub"><td>Operating expenses</td><td>{k.opex ? `−${money(k.opex)}` : money(0)}</td></tr>
              {k.gifts_cost !== 0 && <tr className="sub"><td><span className="faint">of which </span>Gifts & seeding</td><td>{money(-k.gifts_cost, { sign: true })}</td></tr>}
              <tr className="grand"><td>Net profit</td><td className={toneOf(k.net_profit)}>{money(k.net_profit)}</td></tr>
            </tbody>
          </table>
          {k.cogs_missing_units > 0 && <p className="faint" style={{ fontSize: 12.5, marginBottom: 0 }}>{k.cogs_missing_units} items have no product cost yet. <a className="tap-link" href="#/products">Add costs</a>.</p>}
          {k.gifts_missing_units > 0 && <p className="faint" style={{ fontSize: 12.5, marginBottom: 0 }}>{num(k.gifts_missing_units)} gifted pieces have no product cost</p>}
        </Card>
      </div>

      <div className="grid g2">
        {(hasAds || d.days.some((x) => x.expenses)) && (
          <Card title="Revenue vs spending" sub="Both in EGP on one scale">
            <TimeChart label="Revenue vs spending" dates={d.days.map((x) => x.date)} series={[
              { key: 'rev', label: 'Revenue', type: 'line', values: d.days.map((x) => x.revenue) },
              { key: 'exp', label: 'Expenses paid', type: 'line', values: d.days.map((x) => x.expenses) },
              ...(hasAds ? [{ key: 'ads', label: 'Ad spend', type: 'line', values: d.days.map((x) => x.ad_spend) }] : []),
            ]} />
          </Card>
        )}
        <Card title="Top products" sub="by revenue">
          <HBars rows={d.top_products.map((x) => ({ label: x.title, value: x.revenue, sub: `${x.units} sold` }))} />
        </Card>
        <Card title="Orders by governorate">
          <HBars format={(v) => num(v)} rows={d.governorates.map((g) => ({ label: g.governorate, value: g.orders, sub: money(g.revenue) }))} color="var(--series-3)" />
        </Card>
        {d.cash && can('money:read') && (
          <Card title="Cash position" sub="all accounts" actions={<a className="btn sm ghost" href="#/accounts">Details</a>}>
            <div className="stat" style={{ marginBottom: 12 }}><span className="value">{money(d.cash.total)}</span></div>
            <HBars rows={d.cash.accounts.filter((a) => a.balance !== 0).map((a) => ({ label: a.name, value: Math.abs(a.balance), sub: a.balance < 0 ? 'negative' : null, color: a.balance < 0 ? 'var(--series-8)' : undefined }))} empty="No money recorded yet" />
          </Card>
        )}
      </div>
    </>
  );
}

// ---------- Targets for the current month ----------
function TargetsCard({ can }) {
  const month = today().slice(0, 7);
  const { data, error, loading, reload } = useApi(`/targets${qs({ month })}`);
  const [editing, setEditing] = useState(false);
  const close = useCallback(() => setEditing(false), []);
  const saved = useCallback(() => { setEditing(false); reload(); }, [reload]);
  const manage = can('settings:manage');
  const withTarget = data ? data.metrics.filter((m) => m.target != null) : [];

  const actions = manage && data && withTarget.length
    ? <Btn size="sm" icon="edit" onClick={() => setEditing(true)}>Edit targets</Btn>
    : null;

  return (
    <Card title="Targets" sub={data ? `Day ${data.elapsed} of ${data.days}` : undefined} actions={actions}>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Loading rows={3} />}
      {data && (withTarget.length ? (
        <div style={{ display: 'grid', gap: 18 }}>
          {withTarget.map((m) => (
            <div key={m.key}>
              <strong>{METRIC_LABEL[m.key]}</strong>
              <Progress
                label={METRIC_LABEL[m.key]}
                value={m.actual}
                target={m.target}
                projected={m.projected}
                format={m.key === 'orders' ? num : money}
                invert={m.key === 'ad_spend'}
              />
            </div>
          ))}
        </div>
      ) : (
        <Empty title="No targets for this month" action={manage ? <Btn kind="primary" icon="plus" onClick={() => setEditing(true)}>Set targets</Btn> : null}>
          {manage ? 'Set a goal for revenue, orders, net profit or ad spend to see how the month is tracking.' : 'Ask an owner to set targets for this month.'}
        </Empty>
      ))}
      {editing && data && <TargetsModal month={month} metrics={data.metrics} onClose={close} onSaved={saved} />}
    </Card>
  );
}

function TargetsModal({ month, metrics, onClose, onSaved }) {
  const toast = useToast();
  const t = (key) => metrics.find((m) => m.key === key)?.target;
  const [f, setF] = useState(() => ({
    revenue: toEgp(t('revenue')),
    orders: t('orders') == null ? '' : String(t('orders')),
    net_profit: toEgp(t('net_profit')),
    ad_spend: toEgp(t('ad_spend')),
  }));
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => { const v = e.target.value; setF((s) => ({ ...s, [k]: v })); };

  async function submit(e) {
    e.preventDefault();
    setSaving(true);
    try {
      await put(`/targets/${month}`, f);
      toast('Targets saved');
      onSaved();
    } catch (err) {
      toast(err.message, 'bad');
      setSaving(false);
    }
  }

  return (
    <Modal title={`Targets for ${month}`} onClose={onClose} footer={<>
      <Btn onClick={onClose}>Cancel</Btn>
      <Btn kind="primary" type="submit" form="targetsForm" disabled={saving}>{saving ? 'Saving…' : 'Save'}</Btn>
    </>}>
      <form id="targetsForm" className="form cols2" onSubmit={submit}>
        <Field label="Revenue (EGP)" hint="Empty means no target.">
          <MoneyInput placeholder="Not set" value={f.revenue} onChange={set('revenue')} />
        </Field>
        <Field label="Orders" hint="Number of orders.">
          <Input type="number" min="0" inputMode="numeric" placeholder="Not set" value={f.orders} onChange={set('orders')} />
        </Field>
        <Field label="Net profit (EGP)" hint="Profit after all costs.">
          <MoneyInput placeholder="Not set" value={f.net_profit} onChange={set('net_profit')} />
        </Field>
        <Field label="Ad spend limit (EGP)" hint="A ceiling. On track while projected spend stays under it.">
          <MoneyInput placeholder="Not set" value={f.ad_spend} onChange={set('ad_spend')} />
        </Field>
      </form>
    </Modal>
  );
}

// ---------- Daily summary for WhatsApp ----------
function DigestModal({ onClose }) {
  const toast = useToast();
  const [date, setDate] = useState(() => addDays(today(), -1));
  const { data, error, loading, reload } = useApi(`/digest${qs({ date })}`);
  const wa = data ? `https://wa.me/?text=${encodeURIComponent(data.text)}` : null;

  async function copy() {
    try {
      await navigator.clipboard.writeText(data.text);
      toast('Copied');
    } catch {
      toast('Could not copy. Select the text and copy it.', 'bad');
    }
  }

  return (
    <Modal title="Daily summary" onClose={onClose} footer={<>
      <Btn onClick={onClose}>Close</Btn>
      <Btn onClick={copy} disabled={!data}>Copy</Btn>
      {wa ? <a className="btn primary" href={wa} target="_blank" rel="noopener noreferrer">Send on WhatsApp</a> : null}
    </>}>
      <Field label="Day" hint="Yesterday by default.">
        <Input type="date" required max={today()} value={date} onChange={(e) => setDate(e.target.value)} />
      </Field>
      <div style={{ marginTop: 14 }}>
        <ErrorBox error={error} onRetry={reload} />
        {loading && !data && <Loading rows={5} />}
        {data && <pre className="digest" style={{ whiteSpace: 'pre-wrap', margin: 0, font: 'inherit', fontSize: 14, lineHeight: 1.6 }}>{data.text}</pre>}
      </div>
    </Modal>
  );
}
