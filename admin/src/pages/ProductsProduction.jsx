import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi, money, num, fmtDate, today, toEgp, parseEgp, monthName, post, put, patch, del, notifyChanged } from '../lib.js';
import { Card, Stat, Btn, Badge, Banner, Empty, Loading, ErrorBox, Field, Input, MoneyInput, Select, Textarea, Seg, Modal, Table, PageActions, useToast, useConfirm, useSession } from '../ui.jsx';

// ---------------- Production rounds (Products → Production) ----------------

const ROUND_STATUS = [
  { value: 'ordered', label: 'Ordered' },
  { value: 'in_production', label: 'In production' },
  { value: 'received', label: 'Received' },
  { value: 'cancelled', label: 'Cancelled' },
];
const ROUND_TONE = { ordered: '', in_production: 'info', received: 'good', cancelled: '' };
const ROUND_LABEL = Object.fromEntries(ROUND_STATUS.map((s) => [s.value, s.label]));
const EDIT_STATUS = ROUND_STATUS.filter((s) => s.value !== 'received');
const COST_LABELS = ['Fabric', 'Straps & elastic', 'Sewing', 'Labels & tags', 'Packaging', 'Transport', 'Other'];

const egp2 = (p) => (p == null ? '—' : new Intl.NumberFormat('en-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(p / 100));
const pc = (p) => (p == null ? '—' : money(p, { cents: true }));
// Owed is red only with the word "owed" after it (never colour alone).
const owedText = (x) => (x > 0 ? <span className="bad">{money(x)} owed</span> : money(x));
const isCount = (x) => /^\d+$/.test(String(x ?? '').trim());
const dayOf = (x) => (x ? String(x).slice(0, 10) : '');
const sizeSum = (sizes) => Object.values(sizes || {}).reduce((s, x) => s + (Number(x) || 0), 0);
const plannedOf = (r) => r.outputs.reduce((s, o) => s + (o.planned || 0), 0);
const goodOf = (r) => r.outputs.reduce((s, o) => s + (o.good || 0), 0);
const amountOk = (x) => String(x ?? '').trim() !== '' && Number.isFinite(Number(String(x).replace(/,/g, '')));
const roundBack = (m) => (m?.id ? { type: 'round', id: m.id } : null);

// Cost rules (same as the server's costAt): latest row on or before the date; on the same day a round wins over a typed or Shopify row.
const rank = (c) => (c.source === 'batch' ? 2 : 1);
const madeMs = (c) => (c.created_at ? new Date(c.created_at).getTime() || 0 : 0);
/** The product_costs row in force on `date`, or null. */
export function costInForce(history, date) {
  const sorted = [...(history || [])].sort((a, b) => a.effective_from.localeCompare(b.effective_from) || rank(a) - rank(b) || madeMs(a) - madeMs(b));
  let chosen = null;
  for (const c of sorted) if (c.effective_from <= date) chosen = c;
  return chosen;
}

/** Where a cost row came from, in words: "Round · Restock Dec 2026", "typed", "from Shopify". */
function sourceWord(r, history) {
  if (r.source === 'batch') return r.note || 'Round';
  if (r.source === 'shopify') return 'from Shopify';
  return 'typed';
}

/** The cost source shown under a product's cost (Products page). Packs from the switch day show the sum of their pieces. */
export function costSourceText(p, switchDate) {
  if (p.unit_cost == null) return null;
  const todayStr = today();
  if (p.pack && switchDate && todayStr >= switchDate) return 'Sum of its pieces';
  const row = costInForce(p.cost_history || [], todayStr);
  return row ? sourceWord(row, p.cost_history) : null;
}

/** Source of one history row, for the Products cost history. A typed row on the same day as a round says so. */
export function costRowSource(r, history) {
  if (r.source === 'batch') return r.note || 'Round';
  if (r.source === 'shopify') return 'From Shopify';
  const round = (history || []).find((x) => x.source === 'batch' && x.effective_from === r.effective_from);
  if (!round) return 'Typed';
  const name = String(round.note || '').replace(/^Round · /, '');
  return name ? `Typed, replaced by round ${name}` : 'Typed, replaced by a round';
}

/** The breakdown sum of a round's cost row: "40 at 110.00 + 296 at 125.00 ÷ 336 = 123.21". */
export function roundSumText(r) {
  const b = r.breakdown;
  if (!b || b.received == null) return '—';
  const parts = [];
  const withOld = b.old != null && b.before > 0;
  if (withOld) parts.push(`${num(b.before)} at ${egp2(b.old)}`);
  parts.push(`${num(b.received)} at ${egp2(b.round_cost)}`);
  if (parts.length === 1) return `${parts[0]} = ${egp2(r.unit_cost)}`;
  return `${parts.join(' + ')} ÷ ${num(b.before + b.received)} = ${egp2(r.unit_cost)}`;
}

export function Production() {
  const { can } = useSession();
  const confirm = useConfirm();
  const { data, error, loading, reload } = useApi('/batches');
  const { data: prod } = useApi('/products');
  const canWrite = can('products:write');
  const canCost = can('costs:write'); // cost lines, receiving and un-receiving change product costs
  const canPay = can('expenses:write');
  const { data: look } = useApi(canPay ? '/lookups' : null);
  const { data: cats } = useApi(canPay ? '/categories' : null);
  // One dialog at a time: { type: 'round' | 'form' | 'pay' | 'receive' | 'date', id, lineId?, legacy? }.
  const [modal, setModal] = useState(null);
  const closeAll = useCallback(() => setModal(null), []);
  const backToRound = useCallback(() => setModal(roundBack), []);
  const savedAndBack = useCallback(() => { reload(); notifyChanged(); setModal(roundBack); }, [reload]);

  const rounds = data?.batches || [];
  const hasMoney = data?.owed_total != null; // money:read
  const products = prod?.products || [];
  const open = rounds.filter((r) => r.status !== 'received' && r.status !== 'cancelled');
  const active = rounds.find((r) => r.id === modal?.id);
  const openRound = (r) => setModal({ type: 'round', id: r.id });

  const columns = [
    { key: 'name', label: 'Round', render: (r) => (
      <>
        <span>{r.name}</span>
        <div className="faint" style={{ fontSize: 12.5 }}>{r.outputs.map((o) => o.title || 'Product removed').join(' · ') || 'No products'}</div>
      </>
    ) },
    { key: 'status', label: 'Status', render: (r) => (
      <>
        <Badge tone={ROUND_TONE[r.status] ?? ''}>{ROUND_LABEL[r.status] || r.status}</Badge>
        {r.legacy && r.status === 'received' && <div className="faint" style={{ fontSize: 12.5 }}>Received before automatic cost</div>}
      </>
    ) },
    { key: 'pieces', label: 'Pieces good / planned', align: 'r', sort: (r) => goodOf(r), render: (r) => (
      <>{r.status === 'received' ? num(goodOf(r)) : '—'} / {num(plannedOf(r))}</>
    ) },
    ...(hasMoney ? [
      { key: 'total_cost', label: 'Total cost', align: 'r', render: (r) => money(r.total_cost) },
      { key: 'cost_range', label: 'Cost per piece', align: 'r', nosort: true, render: (r) => (
        r.cost_range ? (r.cost_range[0] === r.cost_range[1] ? `${egp2(r.cost_range[0])} EGP` : `${egp2(r.cost_range[0])}–${egp2(r.cost_range[1])} EGP`) : '—'
      ) },
      { key: 'paid', label: 'Paid', align: 'r', render: (r) => money(r.paid) },
      { key: 'owed', label: 'Owed', align: 'r', render: (r) => owedText(r.owed) },
    ] : []),
  ];

  return (
    <>
      <PageActions>
        {canWrite && <Btn kind="primary" icon="plus" onClick={() => setModal({ type: 'form', id: null })}>Add round</Btn>}
      </PageActions>

      <Banner tone="info">A production round is one order from a factory or workshop: what it makes and what it costs. The cost per piece is worked out when the round is received.</Banner>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Loading rows={5} />}

      {data && (
        <>
          <div className={`grid ${hasMoney ? 'g4' : 'g2'}`} style={{ marginTop: 16 }}>
            <Stat label="Rounds open" value={num(open.length)} foot="Not received or cancelled" />
            <Stat label="Pieces on the way" value={num(open.reduce((s, r) => s + plannedOf(r), 0))} />
            {hasMoney && <Stat label="Value on order" value={money(open.reduce((s, r) => s + r.total_cost, 0))} title="Cost lines of the open rounds" />}
            {hasMoney && <Stat label="Owed to suppliers" value={money(data.owed_total)} title="Cost lines minus payments, for all rounds" />}
          </div>

          {hasMoney && (
            <Card title="What we owe suppliers" sub="All rounds">
              <Table
                rowKey={(r) => `${r.supplier ?? 'none'}`}
                rows={data.suppliers || []}
                empty="No supplier payables yet"
                columns={[
                  { key: 'supplier', label: 'Supplier', render: (r) => r.supplier || 'No supplier named' },
                  { key: 'lines', label: 'Cost lines', align: 'r', render: (r) => num(r.lines) },
                  { key: 'total', label: 'Total', align: 'r', render: (r) => money(r.total) },
                  { key: 'paid', label: 'Paid', align: 'r', render: (r) => money(r.paid) },
                  { key: 'owed', label: 'Owed', align: 'r', render: (r) => owedText(r.owed) },
                ]}
              />
            </Card>
          )}

          <Card title="Rounds" sub={`${num(rounds.length)} in all`}>
            <Table columns={columns} rows={rounds} rowKey={(r) => r.id} onRowClick={openRound} empty="No rounds yet. Add one when you order from a factory or workshop." />
          </Card>
        </>
      )}

      {modal?.type === 'round' && active && (
        <RoundModal round={active} canWrite={canWrite} canCost={canCost} canPay={canPay && hasMoney} hasMoney={hasMoney} open={setModal} onClose={closeAll} onChanged={savedAndBack} onDeleted={() => { closeAll(); reload(); notifyChanged(); }} confirm={confirm} />
      )}
      {modal?.type === 'form' && (!modal.id || active) && (
        <RoundForm round={modal.id ? active : null} products={products} hasMoney={hasMoney} canCost={canCost} onClose={backToRound} onSaved={savedAndBack} />
      )}
      {modal?.type === 'pay' && active && (
        <PayLine round={active} lineId={modal.lineId} lookups={look} categories={cats?.categories} onClose={backToRound} onSaved={savedAndBack} />
      )}
      {modal?.type === 'receive' && active && (
        <ReceiveDialog round={active} legacy={!!modal.legacy} hasMoney={hasMoney} onClose={backToRound} onSaved={savedAndBack} />
      )}
      {modal?.type === 'date' && active && <ChangeDateDialog round={active} onClose={backToRound} onSaved={savedAndBack} />}
    </>
  );
}

/** One round: outputs, cost lines with Pay, and the summary that shows the arithmetic. */
function RoundModal({ round: r, canWrite, canCost, canPay, hasMoney, open, onClose, onChanged, onDeleted, confirm }) {
  const toast = useToast();
  const received = r.status === 'received';
  const cancelled = r.status === 'cancelled';
  const counted = received && !r.legacy; // a counted receipt moves product costs: un-receive first
  const dateLine = [
    r.ordered_at && `Ordered ${fmtDate(r.ordered_at)}`,
    r.expected_at && `Expected ${fmtDate(r.expected_at)}`,
    r.received_at && `Received ${fmtDate(r.received_at)}`,
  ].filter(Boolean).join(' · ');

  const remove = async () => {
    if (!(await confirm(`Delete the round "${r.name}"? Its cost lines go with it.`))) return;
    try {
      await del(`/batches/${encodeURIComponent(r.id)}`);
      toast('Round deleted');
      onDeleted();
    } catch (e) { toast(e.message, 'bad'); }
  };

  const unreceive = async () => {
    if (!(await confirm('Un-receive this round? Its cost comes off the products from the received date, and the round goes back to in production.', { confirmLabel: 'Un-receive', tone: 'normal' }))) return;
    try {
      await post(`/batches/${encodeURIComponent(r.id)}/unreceive`);
      toast('Round is back in production');
      onChanged();
    } catch (e) { toast(e.message, 'bad'); }
  };

  return (
    <Modal
      title={r.name}
      onClose={onClose}
      wide
      footer={(
        <>
          {canWrite && !counted && !cancelled && <Btn onClick={remove}>Delete round</Btn>}
          <span style={{ flex: 1 }} />
          {canCost && counted && <Btn onClick={unreceive}>Un-receive</Btn>}
          {canCost && counted && <Btn onClick={() => open({ type: 'date', id: r.id })}>Change received date</Btn>}
          {canCost && r.legacy && received && <Btn kind="primary" onClick={() => open({ type: 'receive', id: r.id, legacy: true })}>Use for cost</Btn>}
          {canCost && !received && !cancelled && <Btn kind="primary" onClick={() => open({ type: 'receive', id: r.id })}>Receive</Btn>}
          {canWrite && <Btn onClick={() => open({ type: 'form', id: r.id })}>Edit round</Btn>}
          <Btn onClick={onClose}>Close</Btn>
        </>
      )}
    >
      <p className="faint" style={{ marginTop: 0, display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <Badge tone={ROUND_TONE[r.status] ?? ''}>{ROUND_LABEL[r.status] || r.status}</Badge>
        {r.legacy && received && <span>Received before automatic cost</span>}
        {dateLine && <span>{dateLine}</span>}
      </p>
      {r.notes && <p style={{ marginTop: 0 }}>{r.notes}</p>}
      {canWrite && !canCost && !cancelled && <p className="faint" style={{ marginTop: 0 }}>Receiving a round, un-receiving it or changing its costs needs cost access. An owner can do that.</p>}
      {hasMoney && (
        <p style={{ marginTop: 0 }} className="num">
          Total cost {money(r.total_cost)} · Paid {money(r.paid)} · Owed <span className={r.owed > 0 ? 'bad' : ''}>{money(r.owed)}</span>
        </p>
      )}
      {cancelled && <Banner tone="warn">This round is cancelled. Its cost lines do not count.</Banner>}

      <Card title="Outputs" sub="What the round makes">
        <Table
          rowKey={(o) => o.id}
          empty="No products on this round"
          columns={[
            { key: 'title', label: 'Product', render: (o) => o.title || <span className="faint">Product removed</span> },
            { key: 'sizes', label: 'Sizes', nosort: true, render: (o) => (o.sizes.length ? o.sizes.map((s) => `${s.label || 'Size'} ${num(s.quantity)}`).join(' · ') : '—') },
            { key: 'planned', label: 'Planned', align: 'r', render: (o) => num(o.planned) },
            { key: 'good', label: 'Good', align: 'r', render: (o) => (received ? num(o.good) : '—') },
            { key: 'before_qty', label: 'Already in stock', align: 'r', render: (o) => (received ? num(o.before_qty) : '—') },
            ...(hasMoney ? [
              { key: 'round_cost', label: 'Cost per piece', align: 'r', render: (o) => pc(o.round_cost) },
              { key: 'new_avg', label: 'New average', align: 'r', render: (o) => pc(o.new_avg) },
            ] : []),
          ]}
          rows={r.outputs}
        />
      </Card>

      {hasMoney && (
        <Card title="Cost lines" sub="What each part costs. Pay a line when you pay its supplier.">
          <Table
            rowKey={(c) => c.id}
            empty="No cost lines yet"
            columns={[
              { key: 'label', label: 'Cost line', render: (c) => c.label },
              { key: 'supplier', label: 'Supplier', render: (c) => c.supplier || '—' },
              { key: 'applies', label: 'Applies to', nosort: true, render: (c) => c.product_title || 'All outputs' },
              { key: 'amount', label: 'Amount', align: 'r', render: (c) => money(c.amount) },
              { key: 'paid', label: 'Paid', align: 'r', render: (c) => money(c.paid) },
              { key: 'owed', label: 'Owed', align: 'r', render: (c) => (
                <>
                  {owedText(c.owed)}
                  {c.overpaid > 0 && <div className="faint" style={{ fontSize: 12.5 }}>Overpaid by {money(c.overpaid)}</div>}
                </>
              ) },
              ...(canPay ? [{ key: 'pay', label: '', nosort: true, render: (c) => (
                cancelled ? null : <Btn size="sm" onClick={() => open({ type: 'pay', id: r.id, lineId: c.id })}>Pay</Btn>
              ) }] : []),
            ]}
            rows={r.costs}
          />
          {r.unlinked_paid > 0 && <p className="faint" style={{ margin: '10px 0 0' }}>Paid, not linked to a line: {money(r.unlinked_paid)}</p>}
        </Card>
      )}

      {hasMoney && (
        <Card title="Summary" sub="How the cost per piece is worked out">
          <RoundSummary r={r} />
        </Card>
      )}
      {!hasMoney && <p className="faint">Costs are shown to owners only.</p>}
    </Modal>
  );
}

/** The arithmetic of A7: shared cost ÷ good pieces, plus each product's own lines. */
function RoundSummary({ r }) {
  if (r.status !== 'received') return <p className="faint" style={{ margin: 0 }}>The summary appears when the round is received.</p>;
  const outs = r.outputs.filter((o) => o.product_id != null);
  const shared = r.costs.filter((c) => c.product_id == null).reduce((s, c) => s + c.amount, 0);
  const good = outs.reduce((s, o) => s + (o.good || 0), 0);
  const lines = [];
  if (shared > 0 && good > 0) lines.push(`Shared ${egp2(shared)} ÷ ${num(good)} pieces = ${egp2(shared / good)} each`);
  for (const o of outs) {
    const own = r.costs.filter((c) => c.product_id === o.product_id).reduce((s, c) => s + c.amount, 0);
    if (own > 0 && o.good) lines.push(`${o.title} +${egp2(own)} ÷ ${num(o.good)} = ${egp2(own / o.good)} → ${egp2(o.round_cost)}`);
    else lines.push(`${o.title}: ${egp2(o.round_cost)} each`);
  }
  if (!lines.length) return <p className="faint" style={{ margin: 0 }}>No pieces were received.</p>;
  return (
    <div className="num" style={{ display: 'grid', gap: 6 }}>
      {lines.map((t) => <div key={t}>{t}</div>)}
    </div>
  );
}

/** Payment for one cost line: prefilled with the supplier, the amount still owed and the stock category. */
function PayLine({ round: r, lineId, lookups, categories, onClose, onSaved }) {
  const toast = useToast();
  const line = r.costs.find((c) => c.id === lineId);
  const cat = (categories || []).find((c) => c.pnl_type === 'inventory' && c.active);
  const accounts = (lookups?.accounts || []).filter((a) => a.active);
  const partners = (lookups?.partners || []).filter((p) => p.active);
  const [f, setF] = useState(() => ({
    amount: line && line.owed > 0 ? toEgp(line.owed) : '',
    date: today(),
    who: 'account',
    account_id: '',
    partner_id: '',
    description: line ? [`Payment to ${line.supplier || 'supplier'}`, line.label].join(' · ') : '',
  }));
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const setWho = (who) => setF((x) => ({ ...x, who, account_id: '', partner_id: '' }));
  const payerOk = f.who === 'account' ? !!f.account_id : !!f.partner_id;
  const ready = !saving && !!line && !!cat && parseEgp(f.amount) > 0 && payerOk && !!f.description.trim() && !!f.date;

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const row = await post('/transactions', {
        kind: 'expense',
        batch_id: r.id,
        batch_cost_id: line.id,
        date: f.date,
        amount: f.amount.trim(),
        category_id: cat.id,
        ...(f.who === 'account' ? { account_id: Number(f.account_id) } : { partner_id: Number(f.partner_id) }),
        description: f.description.trim(),
      });
      toast(row?.status === 'pending' ? 'Saved, waiting for approval' : 'Payment recorded');
      onSaved();
    } catch (err) { toast(err.message, 'bad'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      title={line ? `Pay: ${line.label}` : 'Pay'}
      onClose={onClose}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" type="submit" form="pay-line-form" disabled={!ready}>{saving ? 'Saving…' : 'Record payment'}</Btn></>}
    >
      {!line && <Banner tone="bad">This cost line no longer exists.</Banner>}
      {line && !cat && <Banner tone="bad">There is no stock purchase category yet. Add one with the type "Stock purchase (via COGS)" before you record payments.</Banner>}
      {line && (
        <form id="pay-line-form" className="form cols2" onSubmit={submit}>
          <Field label="Amount (EGP)" hint={line.owed > 0 ? `Owed on this line: ${money(line.owed)}` : 'Nothing is owed on this line'}>
            <MoneyInput required value={f.amount} onChange={set('amount')} />
          </Field>
          <Field label="Date">
            <Input type="date" required value={f.date} onChange={set('date')} />
          </Field>
          <div className="field full">
            <span>Paid from</span>
            <Seg label="Paid from" value={f.who} onChange={setWho} options={[{ value: 'account', label: 'Business account' }, { value: 'partner', label: 'A partner' }]} />
          </div>
          {f.who === 'account' ? (
            <Field label="Account" full>
              <Select required value={f.account_id} onChange={set('account_id')} placeholder="Choose an account" options={accounts.map((a) => ({ value: String(a.id), label: a.name }))} />
            </Field>
          ) : (
            <Field label="Partner" full>
              <Select required value={f.partner_id} onChange={set('partner_id')} placeholder="Choose a partner" options={partners.map((p) => ({ value: String(p.id), label: p.name }))} />
            </Field>
          )}
          <Field label="Description" full>
            <Input required maxLength={200} value={f.description} onChange={set('description')} />
          </Field>
        </form>
      )}
    </Modal>
  );
}

/**
 * Receive dialog (also "Use for cost" on a legacy round). Shows the new average per product from a dry run,
 * debounced 300 ms. Save stays disabled while the preview is pending, failed, or lists problems.
 */
function ReceiveDialog({ round: r, legacy, hasMoney, onClose, onSaved }) {
  const toast = useToast();
  const pre = useApi(`/batches/${encodeURIComponent(r.id)}/receive-preview`);
  const [date, setDate] = useState(today());
  const [vals, setVals] = useState(null); // { [product_id]: { good, before } }
  const [st, setSt] = useState({ state: 'idle', rows: [], problems: [], error: '' });
  const [saving, setSaving] = useState(false);
  const seq = useRef(0);
  const rows = pre.data || [];

  useEffect(() => {
    if (!pre.data || vals) return;
    setVals(Object.fromEntries(pre.data.map((x) => {
      const cur = r.outputs.find((o) => o.product_id === x.product_id);
      const good = legacy && cur?.good != null ? String(cur.good) : '';
      const before = legacy && cur?.before_qty != null ? cur.before_qty : x.prefill_before;
      return [x.product_id, { good, before: String(before) }];
    })));
  }, [pre.data, vals, legacy, r.outputs]);

  const outsBody = vals ? rows.map((x) => ({ product_id: x.product_id, good: vals[x.product_id]?.good ?? '', before: vals[x.product_id]?.before ?? '' })) : [];
  const valid = !!vals && rows.length > 0 && outsBody.every((o) => isCount(o.good) && isCount(o.before));
  const key = JSON.stringify([valid, legacy ? '' : date, outsBody]);

  useEffect(() => {
    const n = ++seq.current;
    if (!valid) { setSt({ state: 'idle', rows: [], problems: [], error: '' }); return undefined; }
    setSt((s) => ({ ...s, state: 'loading', error: '' }));
    const outputs = outsBody.map((o) => ({ product_id: o.product_id, good: Number(o.good), before: Number(o.before) }));
    const body = legacy ? { outputs, dry: true } : { received_at: date, outputs, dry: true };
    const path = `/batches/${encodeURIComponent(r.id)}/${legacy ? 'use-for-cost' : 'receive'}`;
    const t = setTimeout(async () => {
      try {
        const res = await post(path, body);
        if (n === seq.current) setSt({ state: 'ok', key, rows: res.rows || [], problems: res.problems || [], error: '' });
      } catch (e) {
        if (n === seq.current) setSt({ state: 'error', rows: [], problems: [], error: e.message });
      }
    }, 300);
    return () => clearTimeout(t);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  // The preview must be the answer to the inputs on screen now (st.key is the key the request was sent with).
  const canSave = valid && st.state === 'ok' && st.key === key && st.problems.length === 0 && rows.length > 0 && !saving && (legacy || !!date);

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    const outputs = outsBody.map((o) => ({ product_id: o.product_id, good: Number(o.good), before: Number(o.before) }));
    try {
      if (legacy) await post(`/batches/${encodeURIComponent(r.id)}/use-for-cost`, { outputs });
      else await post(`/batches/${encodeURIComponent(r.id)}/receive`, { received_at: date, outputs });
      toast(legacy ? 'Round now counts for cost' : 'Round received');
      onSaved();
    } catch (err) { toast(err.message, 'bad'); }
    finally { setSaving(false); }
  };

  const setField = (pid, k) => (e) => setVals((v) => ({ ...v, [pid]: { ...v[pid], [k]: e.target.value } }));

  return (
    <Modal
      title={legacy ? `Use for cost: ${r.name}` : `Receive: ${r.name}`}
      onClose={onClose}
      wide
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" type="submit" form="receive-form" disabled={!canSave}>{saving ? 'Saving…' : legacy ? 'Use for cost' : 'Receive round'}</Btn></>}
    >
      <ErrorBox error={pre.error} onRetry={pre.reload} />
      {!pre.data && !pre.error && <Loading rows={3} />}
      {pre.data && rows.length === 0 && <Empty title="Nothing to receive">This round has no products that still exist.</Empty>}
      {vals && rows.length > 0 && (
        <form id="receive-form" className="form" onSubmit={submit}>
          {legacy ? (
            <p className="faint full" style={{ margin: 0 }}>Counts from the round's received date, {fmtDate(r.received_at)}. Its pieces are not counted again.</p>
          ) : (
            <Field label="Received on" hint="Pieces sold before this day use the older cost." full>
              <Input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>
          )}
          <p className="full" style={{ margin: 0 }}>Enter the good pieces of each product. If you already added this round in Shopify, subtract it from "already in stock".</p>
          <div className="form cols2 full" style={{ gap: 12 }}>
            {rows.map((x) => (
              <div key={x.product_id} className="full" style={{ display: 'contents' }}>
                <Field label={`${x.title}: good pieces`} hint={`Planned ${num(x.planned)}`}>
                  <Input type="number" min="0" step="1" inputMode="numeric" required value={vals[x.product_id]?.good ?? ''} onChange={setField(x.product_id, 'good')} aria-invalid={!isCount(vals[x.product_id]?.good)} />
                </Field>
                <Field label={`${x.title}: already in stock`} hint={`Shopify shows ${num(x.stock_now)} now. Products Shopify does not track start at 0.`}>
                  <Input type="number" min="0" step="1" inputMode="numeric" required value={vals[x.product_id]?.before ?? ''} onChange={setField(x.product_id, 'before')} aria-invalid={!isCount(vals[x.product_id]?.before)} />
                </Field>
              </div>
            ))}
          </div>
          {!valid && <p className="faint full" style={{ margin: 0 }}>Enter a whole number for every product.</p>}
          <div className="full" aria-live="polite">
            {st.state === 'loading' && <p className="faint" style={{ margin: 0 }}>Working out the new cost…</p>}
            {st.state === 'error' && <Banner tone="bad">{st.error}</Banner>}
            {st.problems.length > 0 && (
              <Banner tone="bad">{st.problems.map((p) => <div key={p}>{p}</div>)}</Banner>
            )}
            {st.state === 'ok' && st.problems.length === 0 && (
              <Card title="New cost per piece" sub={hasMoney ? 'Shown before you save' : 'Pieces shown before you save'}>
                {st.rows.map((row) => {
                  const name = rows.find((x) => x.product_id === row.product_id)?.title;
                  const text = !hasMoney
                    ? `${name}: ${num(Number(vals[row.product_id]?.good) || 0)} good pieces`
                    : row.new_avg == null
                      ? `${name}: cost not known yet`
                      : `${name}: ${row.old == null ? 'first cost' : egp2(row.old)} → ${egp2(row.new_avg)}`;
                  return <div key={row.product_id} className="num" style={{ padding: '4px 0' }}>{text}</div>;
                })}
              </Card>
            )}
          </div>
        </form>
      )}
    </Modal>
  );
}

/** Changes the received date: unreceive, then receive again with the same pieces and the new date (ruling R7). */
function ChangeDateDialog({ round: r, onClose, onSaved }) {
  const toast = useToast();
  const [date, setDate] = useState(dayOf(r.received_at));
  const [saving, setSaving] = useState(false);
  const outputs = r.outputs.filter((o) => o.product_id != null).map((o) => ({ product_id: o.product_id, good: o.good ?? 0, before: o.before_qty ?? 0 }));
  const oldDate = dayOf(r.received_at);
  const ready = !saving && !!date && date !== oldDate && outputs.length > 0;

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    const id = encodeURIComponent(r.id);
    try {
      await post(`/batches/${id}/unreceive`);
    } catch (err) {
      toast(`The date was not changed. ${err.message}`, 'bad');
      setSaving(false);
      return;
    }
    try {
      await post(`/batches/${id}/receive`, { received_at: date, outputs });
      toast('Received date changed');
      onSaved();
    } catch (err) {
      try {
        await post(`/batches/${id}/receive`, { received_at: oldDate, outputs });
        toast(`The new date was refused: ${err.message} The round is received on its old date again.`, 'bad');
      } catch (err2) {
        toast(`The new date was refused: ${err.message} The round is not received now. Receive it again with Receive. (${err2.message})`, 'bad');
      }
      onSaved();
    }
  };

  return (
    <Modal
      title={`Change received date: ${r.name}`}
      onClose={onClose}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" type="submit" form="date-form" disabled={!ready}>{saving ? 'Saving…' : 'Change date'}</Btn></>}
    >
      <form id="date-form" className="form" onSubmit={submit}>
        <p className="full" style={{ margin: 0 }}>The round is taken off the received date and received again with the same pieces. Product costs from both dates are worked out again.</p>
        <Field label="New received date" full>
          <Input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
      </form>
    </Modal>
  );
}

/** Add or edit a round. Cost lines are only sent to owners (they see the amounts). */
function RoundForm({ round, products, hasMoney, canCost, onClose, onSaved }) {
  const toast = useToast();
  const seq = useRef(100);
  const nextK = () => ++seq.current;
  const isEdit = !!round;
  const received = round?.status === 'received';
  const [f, setF] = useState(() => ({
    name: round?.name ?? '',
    status: round?.status ?? 'ordered',
    ordered_at: round ? dayOf(round.ordered_at) : today(),
    expected_at: round ? dayOf(round.expected_at) : '',
    notes: round?.notes ?? '',
  }));
  const [outs, setOuts] = useState(() => (round
    ? round.outputs.filter((o) => o.product_id != null).map((o) => ({ k: nextK(), product_id: o.product_id, planned: String(o.planned), sizes: Object.fromEntries(o.sizes.map((s) => [s.variant_id, String(s.quantity)])) }))
    : []));
  const [lines, setLines] = useState(() => (round && hasMoney
    ? round.costs.map((c) => ({ k: nextK(), id: c.id, label: c.label, supplier: c.supplier ?? '', amount: toEgp(c.amount), product_id: c.product_id ?? '' }))
    : []));
  const [saving, setSaving] = useState(false);
  const setFld = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));

  const productOf = (pid) => products.find((p) => p.id === pid);
  const usedIds = outs.map((o) => o.product_id);
  const outputsOk = outs.length > 0 && outs.every((o) => o.product_id && (sizeSum(o.sizes) > 0 || Number(o.planned) > 0));
  // Cost lines are edited only with costs:write. A received round changes product costs, so without it the form is read-only.
  const editLines = hasMoney && canCost;
  const frozen = received && !round?.legacy && !canCost;
  const linesOk = !editLines || lines.every((l) => l.label.trim() && amountOk(l.amount));
  const ready = !saving && f.name.trim() && outputsOk && linesOk && !frozen;

  const addOut = () => setOuts((x) => [...x, { k: nextK(), product_id: '', planned: '', sizes: {} }]);
  const setOut = (k, patch) => setOuts((x) => x.map((o) => (o.k === k ? { ...o, ...patch } : o)));
  const dropOut = (o) => {
    setOuts((x) => x.filter((y) => y.k !== o.k));
    setLines((x) => x.map((l) => (l.product_id === o.product_id ? { ...l, product_id: '' } : l)));
  };
  const addLine = () => setLines((x) => [...x, { k: nextK(), label: '', supplier: '', amount: '', product_id: '' }]);
  const setLine = (k, patch) => setLines((x) => x.map((l) => (l.k === k ? { ...l, ...patch } : l)));

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    const body = {
      name: f.name.trim(),
      ordered_at: f.ordered_at || null,
      expected_at: f.expected_at || null,
      notes: f.notes.trim(),
      outputs: outs.map((o) => {
        const s = sizeSum(o.sizes);
        const sizes = Object.entries(o.sizes).map(([variant_id, q]) => ({ variant_id, quantity: Number(q) || 0 })).filter((x) => x.quantity > 0);
        return { product_id: o.product_id, planned: s > 0 ? s : Number(o.planned), sizes };
      }),
    };
    if (!received) body.status = f.status;
    if (editLines) {
      body.costs = lines.map((l) => ({ ...(l.id != null ? { id: l.id } : {}), label: l.label.trim(), supplier: l.supplier.trim(), amount: l.amount.trim(), product_id: l.product_id || null }));
    }
    try {
      if (isEdit) await patch(`/batches/${encodeURIComponent(round.id)}`, body);
      else await post('/batches', body);
      toast(isEdit ? 'Round saved' : 'Round added');
      onSaved();
    } catch (err) { toast(err.message, 'bad'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      title={isEdit ? `Edit round: ${round.name}` : 'Add a round'}
      onClose={onClose}
      wide
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" type="submit" form="round-form" disabled={!ready}>{saving ? 'Saving…' : 'Save round'}</Btn></>}
    >
      <form id="round-form" className="form cols2" onSubmit={submit}>
        <Field label="Name" full hint="For example Restock Dec 2026">
          <Input required maxLength={120} placeholder="e.g. Restock Dec 2026" value={f.name} onChange={setFld('name')} />
        </Field>
        {received ? (
          <Field label="Status" hint="Use Un-receive on the round to change it.">
            <Input readOnly value="Received" />
          </Field>
        ) : (
          <Field label="Status">
            <Select value={f.status} onChange={setFld('status')} options={EDIT_STATUS} />
          </Field>
        )}
        <Field label="Ordered on">
          <Input type="date" value={f.ordered_at} onChange={setFld('ordered_at')} />
        </Field>
        <Field label="Expected by">
          <Input type="date" value={f.expected_at} onChange={setFld('expected_at')} />
        </Field>
        {received && <p className="full faint" style={{ margin: 0 }}>This round is received. Changing its cost lines or pieces changes the product costs from its received date.</p>}
        {frozen && <p className="full faint" style={{ margin: 0 }}>Only someone with cost access can change a received round. Ask an owner.</p>}

        <div className="full">
          <h3 style={{ margin: '8px 0 6px', fontSize: 15 }}>What it makes</h3>
          {outs.length === 0 && <p className="faint" style={{ margin: '0 0 8px' }}>Add at least one product.</p>}
          <div style={{ display: 'grid', gap: 12 }}>
            {outs.map((o) => {
              const variants = productOf(o.product_id)?.variants || [];
              const hasSizes = sizeSum(o.sizes) > 0;
              return (
                <div key={o.k} className="card" style={{ padding: 12, margin: 0 }}>
                  <div className="form cols2" style={{ gap: 10 }}>
                    <Field label="Product">
                      <Select required value={o.product_id} onChange={(e) => setOut(o.k, { product_id: e.target.value, sizes: {} })} placeholder="Choose a product"
                        options={products.filter((p) => p.id === o.product_id || !usedIds.includes(p.id)).map((p) => ({ value: p.id, label: p.title }))} />
                    </Field>
                    <Field label="Planned pieces" hint={hasSizes ? 'The sum of the sizes' : undefined}>
                      <Input type="number" min="0" step="1" required={!hasSizes} readOnly={hasSizes} value={hasSizes ? sizeSum(o.sizes) : o.planned} onChange={(e) => setOut(o.k, { planned: e.target.value })} />
                    </Field>
                    {variants.length > 0 && (
                      <div className="full" style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                        {variants.map((v) => (
                          <Field key={v.id} label={`${v.title || 'Size'} (optional)`}>
                            <Input type="number" min="0" step="1" value={o.sizes[v.id] ?? ''} onChange={(e) => setOut(o.k, { sizes: { ...o.sizes, [v.id]: e.target.value } })} />
                          </Field>
                        ))}
                      </div>
                    )}
                    <div className="full row end">
                      <Btn size="sm" onClick={() => dropOut(o)}>Remove product</Btn>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          <Btn size="sm" onClick={addOut} style={{ marginTop: 10 }}>Add a product</Btn>
        </div>

        {editLines ? (
          <div className="full">
            <h3 style={{ margin: '8px 0 6px', fontSize: 15 }}>What it costs</h3>
            <p className="faint" style={{ margin: '0 0 8px' }}>One line per part: fabric, straps, sewing, transport. Put a line on one product only when it is for that product alone.</p>
            <datalist id="round-cost-labels">{COST_LABELS.map((x) => <option key={x} value={x} />)}</datalist>
            <div style={{ display: 'grid', gap: 12 }}>
              {lines.map((l) => (
                <div key={l.k} className="card" style={{ padding: 12, margin: 0 }}>
                  <div className="form cols2" style={{ gap: 10 }}>
                    <Field label="Cost line">
                      <Input required maxLength={60} list="round-cost-labels" value={l.label} onChange={(e) => setLine(l.k, { label: e.target.value })} />
                    </Field>
                    <Field label="Supplier">
                      <Input maxLength={120} value={l.supplier} onChange={(e) => setLine(l.k, { supplier: e.target.value })} />
                    </Field>
                    <Field label="Amount (EGP)">
                      <MoneyInput required value={l.amount} onChange={(e) => setLine(l.k, { amount: e.target.value })} />
                    </Field>
                    <Field label="Applies to">
                      <Select value={l.product_id} onChange={(e) => setLine(l.k, { product_id: e.target.value })}
                        options={[{ value: '', label: 'All outputs' }, ...outs.filter((o) => o.product_id).map((o) => ({ value: o.product_id, label: productOf(o.product_id)?.title || 'Product' }))]} />
                    </Field>
                    <div className="full row end">
                      <Btn size="sm" onClick={() => setLines((x) => x.filter((y) => y.k !== l.k))}>Remove line</Btn>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <Btn size="sm" onClick={addLine} style={{ marginTop: 10 }}>Add a cost line</Btn>
          </div>
        ) : (
          <p className="full faint" style={{ margin: 0 }}>{hasMoney ? 'Cost lines are changed by someone with cost access. They stay as they are.' : 'Cost lines and amounts are shown to owners only.'}</p>
        )}
        <Field label="Notes" full>
          <Textarea rows={2} value={f.notes} onChange={setFld('notes')} />
        </Field>
      </form>
    </Modal>
  );
}

// ---------------- Pack switch day (Products → Pack costs) ----------------

/** Shows the day from which packs cost the sum of their pieces, and changes it (dry check first, then save). */
export function CostSwitchCard({ switchDate, canWrite, onChanged }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const saved = useCallback(() => { setOpen(false); onChanged(); }, [onChanged]);
  return (
    <Card
      title="Pack costs"
      sub="A pack costs the sum of the pieces inside it"
      actions={canWrite && switchDate !== undefined ? <Btn size="sm" onClick={() => setOpen(true)}>Change the day</Btn> : null}
    >
      <p style={{ margin: 0 }}>
        {switchDate === undefined ? 'Loading…' : switchDate
          ? <>From <strong>{fmtDate(switchDate)}</strong>, a pack costs the sum of the pieces inside it. Before that day a pack keeps its own typed cost, so past profit does not change.</>
          : 'Not set yet.'}
      </p>
      {open && <CostSwitchModal current={switchDate} onClose={close} onSaved={saved} />}
    </Card>
  );
}

function CostSwitchModal({ current, onClose, onSaved }) {
  const toast = useToast();
  const [date, setDate] = useState(current || today());
  const [prev, setPrev] = useState(null); // { date, months } from the last check
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const checked = !!prev && prev.date === date;
  const changed = date !== current;

  const check = async () => {
    setBusy(true); setErr('');
    try { setPrev(await put('/settings/cost-switch', { date, dry: true })); }
    catch (e) { setPrev(null); setErr(e.message); }
    finally { setBusy(false); }
  };
  const save = async () => {
    setBusy(true); setErr('');
    try {
      await put('/settings/cost-switch', { date });
      toast('Pack switch day saved');
      notifyChanged();
      onSaved();
    } catch (e) { setErr(e.message); }
    finally { setBusy(false); }
  };

  return (
    <Modal
      title="Pack switch day"
      onClose={onClose}
      wide
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn onClick={check} disabled={busy || !date}>Check the change</Btn><Btn kind="primary" onClick={save} disabled={busy || !checked || !changed}>Save the day</Btn></>}
    >
      <div className="form cols2">
        <Field label="From this day" hint="Orders on or after this day cost the sum of their pieces. Check the change first; a month that is closed cannot move.">
          <Input type="date" required value={date} onChange={(e) => { setDate(e.target.value); setPrev(null); setErr(''); }} />
        </Field>
      </div>
      {err && <Banner tone="bad">{err}</Banner>}
      {checked && (
        <div style={{ marginTop: 14 }}>
          <p className="faint" style={{ margin: '0 0 6px' }}>Cost of sales for each month that changes, before and after.</p>
          <Table
            rowKey={(m) => m.month}
            rows={prev.months}
            empty="No sales in the months that change"
            columns={[
              { key: 'month', label: 'Month', render: (m) => monthName(m.month) },
              { key: 'before', label: 'Before', align: 'r', render: (m) => money(m.before) },
              { key: 'after', label: 'After', align: 'r', render: (m) => money(m.after) },
              { key: 'change', label: 'Change', align: 'r', render: (m) => money(m.after - m.before, { sign: true }) },
            ]}
          />
        </div>
      )}
    </Modal>
  );
}

