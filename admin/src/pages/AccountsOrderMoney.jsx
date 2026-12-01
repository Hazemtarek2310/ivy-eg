// Cash & accounts → Automatic order money: InstaPay orders into the InstaPay account, COD orders through the courier
// (collected on delivery, delivery fee, transfer N working days later). Settings, what the courier holds now, flags.
import { useState } from 'react';
import { useApi, put, post, money, num, fmtDate, toEgp, notifyChanged } from '../lib.js';
import { Card, Stat, Btn, Badge, Banner, Loading, ErrorBox, Field, Input, Select, MoneyInput, Table, useToast, useConfirm, useSession } from '../ui.jsx';

const GOVS = [['cairo', 'Cairo'], ['giza', 'Giza'], ['alexandria', 'Alexandria'], ['damietta', 'Damietta']];

export default function OrderMoneyCard({ onChanged }) {
  const { can } = useSession();
  const toast = useToast();
  const confirm = useConfirm();
  const { data, error, loading, reload } = useApi('/order-money');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState('');
  const write = can('money:write');

  async function run(key, fn, msg) {
    setBusy(key);
    try { const r = await fn(); toast(msg(r)); reload(); notifyChanged(); onChanged?.(); } catch (e) { toast(e.message, 'bad'); } finally { setBusy(''); }
  }
  const counts = (r) => (r ? `${r.added || 0} added, ${r.changed || 0} updated, ${r.removed || 0} removed` : '');

  if (loading && !data) return <Card title="Automatic order money"><Loading rows={3} /></Card>;
  if (error) return <Card title="Automatic order money"><ErrorBox error={error} onRetry={reload} /></Card>;
  const s = data.settings;
  const acc = (id) => data.accounts.find((a) => a.id === Number(id))?.name || '—';
  const st = data.status || {};
  const holding = st.holding || [];
  const flagged = st.flagged || [];
  const pending = st.added || st.changed || st.removed;

  return (
    <Card
      title="Automatic order money"
      sub="InstaPay orders go into your InstaPay account. Cash-on-delivery orders: the courier holds the cash on delivery, keeps its fee, and transfers the rest a few working days later."
      actions={<Badge tone={s.on ? 'good' : ''}>{s.on ? 'On' : 'Off'}</Badge>}
    >
      {s.on && (
        <div className="grid g4">
          <Stat label="With the courier now" value={money(holding.reduce((x, h) => x + h.amount - (h.fee || 0), 0))} foot={`${num(holding.length)} delivered orders not transferred yet`} />
          <Stat label="InstaPay orders recorded" value={money(Number(data.totals.instapay))} />
          <Stat label="COD collected by the courier" value={money(Number(data.totals.cod))} foot={`${money(Number(data.totals.fees))} courier fees`} />
          <Stat label="Transferred to you" value={money(Number(data.totals.payouts))} />
        </div>
      )}
      {st.error && <div style={{ marginTop: 12 }}><Banner tone="bad">{st.error}</Banner></div>}
      {s.on && !!pending && (
        <div style={{ marginTop: 12 }}>
          <Banner tone="info">{counts(st)} since the last run. They are recorded with the next Shopify sync, or now:{' '}
            {write && <Btn size="sm" disabled={!!busy} onClick={() => run('run', () => post('/order-money/run'), (r) => `Recorded: ${counts(r)}`)}>Record now</Btn>}
          </Banner>
        </div>
      )}
      {flagged.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <Banner tone="warn">
            {flagged.length} delivered order{flagged.length > 1 ? 's are' : ' is'} in a governorate with no courier fee set ({[...new Set(flagged.map((f) => f.governorate || 'unknown'))].join(', ')}), so no fee was taken off. Set its price in Settings below.
          </Banner>
        </div>
      )}

      <dl className="kv" style={{ margin: '14px 0 0' }}>
        <div className="row" style={{ gap: 18, flexWrap: 'wrap', fontSize: 13.5 }}>
          <span><span className="faint">InstaPay account:</span> {acc(s.instapay_account_id)}</span>
          <span><span className="faint">Courier account:</span> {acc(s.courier_account_id)}</span>
          <span><span className="faint">Fees:</span> {GOVS.map(([k, l]) => `${l} ${s.fees[k] == null ? '—' : money(s.fees[k])}`).join(' · ')} · Other {s.other_fee == null ? 'not set' : money(s.other_fee)}</span>
          <span><span className="faint">Transfer after:</span> {s.working_days} working days (Fri and Sat off)</span>
          {s.bosta?.from && <span><span className="faint">Bosta from {fmtDate(s.bosta.from)}:</span> {GOVS.map(([k, l]) => `${l} ${s.bosta.fees?.[k] == null ? '—' : money(s.bosta.fees[k])}`).join(' · ')} · Other {s.bosta.other_fee == null ? 'not set' : money(s.bosta.other_fee)}{s.bosta.cod_fee_bp ? ` + ${s.bosta.cod_fee_bp / 100}% of the cash` : ''}</span>}
          {s.on && s.from && <span><span className="faint">Since:</span> {fmtDate(s.from)}</span>}
        </div>
      </dl>

      {write && (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 14 }}>
          <Btn onClick={() => setEditing((x) => !x)}>{editing ? 'Close settings' : 'Settings'}</Btn>
          {s.on
            ? <Btn kind="danger" disabled={!!busy} onClick={async () => { if (await confirm('Switch off automatic order money? What it recorded stays; new orders are not recorded until you switch it on again (from that moment).', { confirmLabel: 'Switch off' })) run('off', () => put('/order-money/settings', { on: false }), () => 'Switched off'); }}>Switch off</Btn>
            : <Btn kind="primary" disabled={!!busy} onClick={async () => { if (await confirm('Switch on? From now, InstaPay orders and delivered COD orders are recorded in your accounts by themselves. Earlier orders are not touched (your imported courier statements already counted them).', { confirmLabel: 'Switch on' })) run('on', () => put('/order-money/settings', { on: true }), (r) => `Switched on${r.status ? `: ${counts(r.status)}` : ''}`); }}>Switch on</Btn>}
        </div>
      )}
      {editing && <SettingsForm s={s} accounts={data.accounts} onSaved={() => { setEditing(false); reload(); notifyChanged(); onChanged?.(); }} />}

      {s.on && (
        <div style={{ marginTop: 16 }}>
          <h3 style={{ margin: '0 0 8px', fontSize: 14 }}>With the courier now</h3>
          <Table
            rowKey={(h) => h.order_id}
            rows={holding}
            empty="Nothing waiting: every delivered order has been transferred"
            columns={[
              { key: 'name', label: 'Order' },
              { key: 'customer_name', label: 'Customer', render: (h) => h.customer_name || '—' },
              { key: 'governorate', label: 'Governorate', render: (h) => h.governorate || '—' },
              { key: 'delivered', label: 'Delivered', render: (h) => fmtDate(h.delivered) },
              { key: 'expected', label: 'Transfer expected', render: (h) => fmtDate(h.expected) },
              { key: 'amount', label: 'Collected', align: 'r', render: (h) => money(h.amount) },
              { key: 'fee', label: 'Courier fee', align: 'r', render: (h) => (h.fee == null ? '—' : money(h.fee)) },
              { key: 'net', label: 'You receive', align: 'r', sort: (h) => h.amount - (h.fee || 0), render: (h) => <strong>{money(h.amount - (h.fee || 0))}</strong> },
            ]}
          />
        </div>
      )}
    </Card>
  );
}

function SettingsForm({ s, accounts, onSaved }) {
  const toast = useToast();
  const opts = accounts.filter((a) => a.active).map((a) => ({ value: String(a.id), label: a.name }));
  const [f, setF] = useState({
    instapay_account_id: s.instapay_account_id ? String(s.instapay_account_id) : String(accounts.find((a) => a.kind === 'instapay')?.id || ''),
    courier_account_id: s.courier_account_id ? String(s.courier_account_id) : String(accounts.find((a) => a.kind === 'courier')?.id || ''),
    fees: Object.fromEntries(GOVS.map(([k]) => [k, toEgp(s.fees[k])])),
    other_fee: toEgp(s.other_fee),
    working_days: String(s.working_days ?? 3),
    bosta: {
      from: s.bosta?.from || '',
      fees: Object.fromEntries(GOVS.map(([k]) => [k, toEgp(s.bosta?.fees?.[k])])),
      other_fee: toEgp(s.bosta?.other_fee),
      cod_fee_pct: s.bosta?.cod_fee_bp ? String(s.bosta.cod_fee_bp / 100) : '',
    },
  });
  const setB = (k, val) => setF((x) => ({ ...x, bosta: { ...x.bosta, [k]: val } }));
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await put('/order-money/settings', { ...f, instapay_account_id: Number(f.instapay_account_id) || null, courier_account_id: Number(f.courier_account_id) || null });
      toast('Saved');
      onSaved();
    } catch (err) { toast(err.message, 'bad'); setBusy(false); }
  }
  return (
    <form className="form cols2" onSubmit={submit} style={{ marginTop: 14, borderTop: '1px solid var(--border)', paddingTop: 14 }}>
      <Field label="InstaPay account" hint="Where InstaPay orders and the courier's transfers arrive (CIB InstaPay).">
        <Select required placeholder="Choose" options={opts} value={f.instapay_account_id} onChange={(e) => setF((x) => ({ ...x, instapay_account_id: e.target.value }))} />
      </Field>
      <Field label="Courier account" hint="The account for cash the courier holds (Courier (COD held)).">
        <Select required placeholder="Choose" options={opts} value={f.courier_account_id} onChange={(e) => setF((x) => ({ ...x, courier_account_id: e.target.value }))} />
      </Field>
      {GOVS.map(([k, l]) => (
        <Field key={k} label={`Courier fee: ${l} (EGP)`}>
          <MoneyInput value={f.fees[k]} onChange={(e) => setF((x) => ({ ...x, fees: { ...x.fees, [k]: e.target.value } }))} />
        </Field>
      ))}
      <Field label="Courier fee: other governorates (EGP)" hint="Leave empty if you don't know it yet; those orders are flagged.">
        <MoneyInput value={f.other_fee} onChange={(e) => setF((x) => ({ ...x, other_fee: e.target.value }))} />
      </Field>
      <Field label="Transfer after (working days)" hint="Friday and Saturday are not counted.">
        <Input type="number" min="0" max="30" inputMode="numeric" value={f.working_days} onChange={(e) => setF((x) => ({ ...x, working_days: e.target.value }))} />
      </Field>
      <div className="full" style={{ borderTop: '1px solid var(--border)', paddingTop: 14 }}>
        <h3 style={{ margin: '0 0 4px', fontSize: 14 }}>Moving to Bosta</h3>
        <p className="faint" style={{ margin: 0, fontSize: 13 }}>
          Orders handed to the courier on or after this date use Bosta's prices below; earlier orders keep the fees above. Leave the date empty until you start shipping with Bosta.
          A governorate with no Bosta price is flagged, never guessed.
        </p>
      </div>
      <Field label="First day with Bosta">
        <Input type="date" value={f.bosta.from} onChange={(e) => setB('from', e.target.value)} />
      </Field>
      <Field label="Bosta cash-collection fee (%)" hint="Bosta's fee on the cash it collects, if your contract has one. Example: 1">
        <Input inputMode="decimal" value={f.bosta.cod_fee_pct} onChange={(e) => setB('cod_fee_pct', e.target.value)} />
      </Field>
      {GOVS.map(([k, l]) => (
        <Field key={`b-${k}`} label={`Bosta price: ${l} (EGP)`}>
          <MoneyInput value={f.bosta.fees[k]} onChange={(e) => setB('fees', { ...f.bosta.fees, [k]: e.target.value })} />
        </Field>
      ))}
      <Field label="Bosta price: other governorates (EGP)">
        <MoneyInput value={f.bosta.other_fee} onChange={(e) => setB('other_fee', e.target.value)} />
      </Field>
      <div className="full row end"><Btn kind="primary" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save settings'}</Btn></div>
    </form>
  );
}
