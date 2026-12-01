import { Fragment, useCallback, useState } from 'react';
import { useApi, post, patch, del, money, today, fmtDate, qs, usePref, notifyChanged, ACCOUNT_KIND_LABEL } from '../lib.js';
import { Card, Btn, Badge, Banner, Empty, Loading, ErrorBox, Field, Input, MoneyInput, Select, Seg, Modal, Table, Icon, RangePicker, resolveRange, useToast, useConfirm, useSession } from '../ui.jsx';

// Statements and even-up amounts always show piastres, so anyone can check them with a calculator.
const exact = (p) => money(p, { cents: true });
const signed = (p) => (p === 0 ? exact(0) : `${p > 0 ? '+' : '−'}${exact(Math.abs(p))}`);

// Plans sorted oldest first.
const oldestFirst = (plans) => [...plans].sort((a, b) => a.effective_from.localeCompare(b.effective_from));

// One partner's percent in a share plan: bp / sum(bp) * 100, rounded to 2 decimals.
function shareOf(plan, pid) {
  const total = plan.items.reduce((s, i) => s + i.bp, 0);
  const it = plan.items.find((i) => i.partner_id === pid);
  return total && it ? Math.round((it.bp / total) * 10000) / 100 : 0;
}
// The plan in force on a date: the newest plan that starts on or before it (the first plan applies before that).
function planOn(plans, date) {
  const sorted = oldestFirst(plans);
  let chosen = sorted[0] || null;
  for (const p of sorted) if (p.effective_from <= date) chosen = p;
  return chosen;
}
const pctText = (x) => `${x.toFixed(2)}%`;

export default function Partners() {
  const { can } = useSession();
  const toast = useToast();
  const confirm = useConfirm();
  const { data, error, loading, reload } = useApi('/partners');
  const [modal, setModal] = useState(null); // 'share' | 'partner' | { partner }
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState(null);
  const [pid, setPid] = useState(null);
  const closeModal = useCallback(() => setModal(null), []); // stable, so Modal keeps focus while typing
  const canWrite = can('money:write');

  // Runs a write, shows the outcome, then reloads the page data. Returns true on success.
  const write = async (fn, okText) => {
    setBusy(true);
    try {
      await fn();
      if (okText) toast(okText);
      reload();
      notifyChanged();
      return true;
    } catch (e) {
      toast(e.message, 'bad');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const deletePlan = async (plan) => {
    if (!(await confirm(`Delete the share plan from ${fmtDate(plan.effective_from)}? Costs from that date will use the split before it.`))) return;
    await write(() => del(`/share-plans/${plan.id}`), 'Share plan deleted');
  };

  const partners = data?.partners || [];
  const plans = data?.plans || [];
  const balances = data?.balances || [];
  const evenUp = data?.even_up;
  const toPutIn = new Map((evenUp?.in?.parts || []).map((x) => [x.partner_id, x.amount]));
  const current = planOn(plans, today());
  const firstPlanId = oldestFirst(plans)[0]?.id;
  const partnerById = new Map(partners.map((p) => [p.id, p]));
  const statementPid = pid ?? partners.find((p) => p.active)?.id ?? partners[0]?.id ?? null;

  return (
    <>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Loading rows={6} />}
      {data && (
        <>
          {added && <Banner tone="info">{`${added} was added. Now give them a share in "Change shares".`}</Banner>}

          <EvenUpCard data={data} canWrite={canWrite} write={write} busy={busy} reload={reload} />

          <div>
            <p className="faint" style={{ margin: '0 0 10px', fontSize: 13 }}>
              Balance = what they put in (own-pocket expenses + money put into the brand − money taken out, ± payments between partners) − their share of all of it.
              Ahead means the others owe them. All balances always add up to 0.00.
            </p>
            <div className="grid g3">
              {balances.map((b) => {
                const net = b.net;
                const tone = net > 0 ? 'good' : net < 0 ? 'bad' : '';
                const caption = net > 0 ? 'Ahead: the others owe them' : net < 0 ? 'Behind: owes the others' : 'Even';
                const partner = partnerById.get(b.partner_id);
                return (
                  <section key={b.partner_id} className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                    <div className="row between" style={{ alignItems: 'flex-start' }}>
                      <div style={{ minWidth: 0 }}>
                        <h3 style={{ margin: 0, fontSize: 16 }}>{b.name}</h3>
                        <span className="faint" style={{ fontSize: 12.5 }}>Share {pctText(current ? shareOf(current, b.partner_id) : 0)}</span>
                      </div>
                      {partner && !partner.active && <Badge>Inactive</Badge>}
                    </div>
                    <div>
                      <div className={`num ${tone}`} style={{ fontSize: 26, fontWeight: 700, letterSpacing: '-.02em' }}>{exact(Math.abs(net))}</div>
                      <div className={tone} style={{ fontSize: 13, fontWeight: 600 }}>{caption}</div>
                      {toPutIn.get(b.partner_id) > 0 && (
                        <div className="faint" style={{ fontSize: 12.5, marginTop: 4 }}>Still to put in to match the others: <strong className="num">{exact(toPutIn.get(b.partner_id))}</strong></div>
                      )}
                    </div>
                    <dl className="kv" style={{ gridTemplateColumns: '1fr auto' }}>
                      <dt>Paid for the brand from own pocket</dt><dd>{exact(b.paid_expenses)}</dd>
                      <dt>Put into the brand</dt><dd>{exact(b.capital_in)}</dd>
                      <dt>Taken out of the brand</dt><dd>{exact(b.withdrawals)}</dd>
                      <dt>Their share of all of that (everyone's)</dt><dd>{signed(-b.share)}</dd>
                      <dt>Paid to other partners</dt><dd>{exact(b.settlements_paid)}</dd>
                      <dt>Received from other partners</dt><dd>{exact(b.settlements_received)}</dd>
                      {b.pending_change !== 0 && b.pending_change != null && <><dt>Waiting for approval (not counted yet)</dt><dd>{signed(b.pending_change)}</dd></>}
                    </dl>
                  </section>
                );
              })}
            </div>
          </div>

          <ChecksCard checks={data.checks || []} />

          <div className="grid g2">
            <Card
              title="Ownership shares"
              sub="Who gets what share"
              actions={canWrite && <Btn kind="primary" onClick={() => setModal('share')}>Change shares</Btn>}
            >
              <p className="faint" style={{ margin: '0 0 12px', fontSize: 13 }}>Costs before a plan's date keep the old split.</p>
              <Table
                empty="No share plan yet"
                rows={[...plans].sort((a, b) => b.effective_from.localeCompare(a.effective_from))}
                columns={[
                  { key: 'effective_from', label: 'Effective from', nosort: true, render: (r) => fmtDate(r.effective_from) },
                  ...partners.map((p) => ({ key: `p${p.id}`, label: p.name, nosort: true, align: 'r', render: (r) => pctText(shareOf(r, p.id)) })),
                  { key: 'note', label: 'Note', nosort: true, render: (r) => r.note || '—' },
                  {
                    key: 'actions', label: '', nosort: true,
                    render: (r) => (canWrite && r.id !== firstPlanId ? <Btn size="sm" kind="ghost danger" icon="trash" aria-label="Delete share plan" onClick={() => deletePlan(r)} disabled={busy} /> : null),
                  },
                ]}
              />
            </Card>

            <Card
              title="Partners"
              actions={canWrite && <Btn kind="primary" icon="plus" onClick={() => setModal('partner')}>Add partner</Btn>}
            >
              <Table
                empty="No partners yet"
                rows={partners}
                columns={[
                  { key: 'name', label: 'Name' },
                  { key: 'email', label: 'Email', render: (p) => p.email || '—' },
                  { key: 'phone', label: 'Phone', render: (p) => p.phone || '—' },
                  { key: 'active', label: 'Status', nosort: true, render: (p) => (p.active ? <Badge tone="good">Active</Badge> : <Badge>Inactive</Badge>) },
                  {
                    key: 'edit', label: '', nosort: true,
                    render: (p) => (canWrite ? <Btn size="sm" icon="edit" aria-label={`Edit ${p.name}`} onClick={() => setModal({ partner: p })} /> : null),
                  },
                ]}
              />
            </Card>
          </div>

          {canWrite && <DistributionCard partners={partners} write={write} busy={busy} />}

          {partners.length > 0 ? (
            <StatementCard partners={partners} pid={statementPid} onPid={setPid} stamp={data} />
          ) : (
            <Card title="Partner statement"><Empty title="No partners yet" /></Card>
          )}
        </>
      )}

      {modal === 'share' && <ShareModal partners={partners} plans={plans} write={write} busy={busy} onClose={closeModal} />}
      {(modal === 'partner' || modal?.partner) && <PartnerModal partner={modal?.partner} write={write} busy={busy} onAdded={setAdded} onClose={closeModal} />}
    </>
  );
}

function ShareModal({ partners, plans, write, busy, onClose }) {
  const active = partners.filter((p) => p.active);
  const latest = oldestFirst(plans).at(-1);
  const [effective, setEffective] = useState(today());
  const [note, setNote] = useState('');
  const [pct, setPct] = useState(() => Object.fromEntries(active.map((p) => [p.id, latest ? String(shareOf(latest, p.id)) : ''])));

  // Same rule as the server: each percent becomes basis points, and the total may differ from 100% by at most 0.01% per partner.
  const bps = active.map((p) => (pct[p.id] === undefined || pct[p.id] === '' ? NaN : Math.round(Number(pct[p.id]) * 100)));
  const bpSum = bps.reduce((s, x) => s + (Number.isFinite(x) ? x : 0), 0);
  const valid = active.length > 0 && !!effective && bps.every((x) => Number.isFinite(x) && x >= 0) && bpSum > 0 && Math.abs(bpSum - 10000) <= active.length;

  const save = async (e) => {
    e.preventDefault();
    if (!valid) return;
    const ok = await write(
      () => post('/share-plans', { effective_from: effective, note, items: active.map((p) => ({ partner_id: p.id, percent: pct[p.id] })) }),
      'Shares saved',
    );
    if (ok) onClose();
  };

  return (
    <Modal
      title="Change shares"
      onClose={onClose}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" type="submit" form="share-form" disabled={!valid || busy}>Save shares</Btn></>}
    >
      <p className="faint" style={{ marginTop: 0, fontSize: 13 }}>Costs before this date keep the old split. Shares must add up to 100%.</p>
      <form id="share-form" className="form cols2" onSubmit={save}>
        <Field label="Effective from" hint="Costs from this date use the new split">
          <Input type="date" required value={effective} onChange={(e) => setEffective(e.target.value)} />
        </Field>
        <Field label="Note" hint="Optional">
          <Input value={note} maxLength={200} placeholder="e.g. New partner joins" onChange={(e) => setNote(e.target.value)} />
        </Field>
        {active.map((p) => (
          <Field key={p.id} label={`${p.name} (%)`}>
            <Input type="number" inputMode="decimal" step="0.01" min="0" max="100" required value={pct[p.id] ?? ''} onChange={(e) => { const v = e.target.value; setPct((s) => ({ ...s, [p.id]: v })); }} />
          </Field>
        ))}
        <div className="full row between" style={{ paddingTop: 8, borderTop: '1px solid var(--border)' }}>
          <strong>Total</strong>
          <strong className={`num ${valid ? 'good' : 'bad'}`}>{pctText(bpSum / 100)} <span className="faint" style={{ fontWeight: 500 }}>(must be 100%)</span></strong>
        </div>
      </form>
    </Modal>
  );
}

function PartnerModal({ partner, write, busy, onAdded, onClose }) {
  const [name, setName] = useState(partner?.name || '');
  const [email, setEmail] = useState(partner?.email || '');
  const [phone, setPhone] = useState(partner?.phone || '');
  const [status, setStatus] = useState(partner && !partner.active ? 'no' : 'yes');

  const save = async (e) => {
    e.preventDefault();
    const body = { name: name.trim(), email: email.trim(), phone: phone.trim() };
    if (partner) {
      if (await write(() => patch(`/partners/${partner.id}`, { ...body, active: status === 'yes' }), 'Partner saved')) onClose();
    } else if (await write(() => post('/partners', body), 'Partner added')) {
      onAdded(body.name);
      onClose();
    }
  };

  return (
    <Modal
      title={partner ? `Edit ${partner.name}` : 'Add partner'}
      onClose={onClose}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" type="submit" form="partner-form" disabled={!name.trim() || busy}>{partner ? 'Save' : 'Add partner'}</Btn></>}
    >
      <form id="partner-form" className="form cols2" onSubmit={save}>
        <Field label="Name" full>
          <Input required value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Email">
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Phone">
          <Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
        </Field>
        {partner && (
          <Field label="Status" full hint="Inactive partners keep their history but are not offered in new share plans">
            <Select value={status} onChange={(e) => setStatus(e.target.value)} options={[{ value: 'yes', label: 'Active' }, { value: 'no', label: 'Inactive' }]} />
          </Field>
        )}
      </form>
    </Modal>
  );
}

function DistributionCard({ partners, write, busy }) {
  const accounts = useApi('/accounts');
  const [date, setDate] = useState(today());
  const [amount, setAmount] = useState('');
  const [account, setAccount] = useState('');
  const [note, setNote] = useState('');
  const [result, setResult] = useState(null);
  const list = (accounts.data?.accounts || []).filter((a) => a.active);

  const submit = async (e) => {
    e.preventDefault();
    await write(async () => {
      const res = await post('/distributions', { date, amount, account_id: Number(account), note });
      setResult(res.parts);
      setAmount('');
      setNote('');
      accounts.reload();
    }, 'Profit shared out');
  };

  const total = result ? Object.values(result).reduce((s, x) => s + x, 0) : 0;

  return (
    <Card title="Profit distribution" sub="Share out profit to the partners">
      <p className="faint" style={{ marginTop: 0, fontSize: 13 }}>Pays each partner their share of profit. Balances stay the same because everyone gets their fair share.</p>
      {accounts.error && <ErrorBox error={accounts.error} onRetry={accounts.reload} />}
      <form className="form cols2" onSubmit={submit}>
        <Field label="Date">
          <Input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Amount (EGP)">
          <MoneyInput required value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field label="Paid from account" full>
          <Select
            required
            placeholder="Choose an account"
            value={account}
            onChange={(e) => setAccount(e.target.value)}
            options={list.map((a) => ({ value: String(a.id), label: `${a.name} · ${ACCOUNT_KIND_LABEL[a.kind] || a.kind} (${money(a.balance)})` }))}
          />
        </Field>
        <Field label="Note" hint="Optional" full>
          <Input value={note} maxLength={200} placeholder="Profit distribution" onChange={(e) => setNote(e.target.value)} />
        </Field>
        <div className="full row end">
          <Btn kind="primary" type="submit" disabled={busy || !amount || !account}>Share out profit</Btn>
        </div>
      </form>
      {result && (
        <div style={{ marginTop: 16, display: 'grid', gap: 10 }}>
          <Banner tone="good" icon="check">{`Shared ${money(total)} across ${Object.keys(result).length} partners.`}</Banner>
          <dl className="kv" style={{ gridTemplateColumns: '1fr auto' }}>
            {Object.entries(result).map(([id, piastres]) => (
              <Fragment key={id}>
                <dt>{partners.find((p) => String(p.id) === id)?.name || `#${id}`}</dt>
                <dd>{money(piastres)}</dd>
              </Fragment>
            ))}
          </dl>
        </div>
      )}
    </Card>
  );
}

function EvenUpCard({ data, canWrite, write, busy, reload }) {
  const confirm = useConfirm();
  const accounts = useApi('/accounts');
  const [method, setMethod] = usePref('partners-even-method', 'in');
  const [account, setAccount] = useState('');
  const balances = data.balances || [];
  const ev = data.even_up;
  const settle = data.settle || [];
  const allEven = balances.every((b) => b.net === 0);
  const list = (accounts.data?.accounts || []).filter((a) => a.active);
  const accountId = account || String(list.find((a) => a.kind === 'bank')?.id || list[0]?.id || '');
  const accountName = list.find((a) => String(a.id) === accountId)?.name || 'the account';

  const record = async (direction) => {
    const plan = ev[direction];
    const lines = plan.parts.map((x) => `${x.name} ${direction === 'in' ? 'puts in' : 'receives'} ${exact(x.amount)}`).join(', ');
    const q = direction === 'in'
      ? `Record that ${lines}, into ${accountName}? Only do this after the money is really there.`
      : `Record that ${accountName} paid out ${lines}? Only do this after the money was really sent.`;
    if (!(await confirm(q, { confirmLabel: 'Record' }))) return;
    await write(async () => {
      try {
        await post('/partners/even-up', { direction, date: ev.date, account_id: Number(accountId), group_id: plan.group_id, parts: plan.parts.map(({ partner_id, amount }) => ({ partner_id, amount })) });
      } catch (e) {
        if (e.status === 409) reload(); // show the new amounts; the error message says to check them
        throw e;
      }
      accounts.reload();
    }, 'Recorded. Everyone is even.');
  };
  const settleAll = async () => {
    if (!(await confirm('Record these payments as done? Only do this after the money has actually been sent.', { confirmLabel: 'Record payments' }))) return;
    await write(() => post('/settle-up', { date: today() }), 'Payments recorded. Everyone is even.');
  };
  const settleOne = async (t) => {
    if (!(await confirm(`Record that ${t.from} paid ${t.to} ${exact(t.amount)} as done? Only do this after the money has actually been sent.`, { confirmLabel: 'Record payment' }))) return;
    await write(() => post('/settle-up', { date: today(), transfers: [t] }), 'Payment recorded');
  };

  const row = (key, who, verb, amount, action) => (
    <div key={key} style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '12px 14px', borderRadius: 'var(--radius-sm)', background: 'var(--surface-2)' }}>
      <Icon name="arrow" style={{ width: 20, height: 20, flex: 'none' }} />
      <span style={{ flex: 1, minWidth: 160, fontSize: 16 }}><strong>{who}</strong> {verb}</span>
      <span className="num" style={{ fontSize: 18, fontWeight: 700 }}>{exact(amount)}</span>
      {action}
    </div>
  );

  const brandWay = (direction) => {
    const plan = ev?.[direction];
    if (!plan) return null;
    if (!plan.possible) return <Banner tone="info">{plan.reason}</Banner>;
    return (
      <div style={{ display: 'grid', gap: 10 }}>
        <p className="faint" style={{ margin: 0, fontSize: 13 }}>
          {direction === 'in'
            ? 'Everyone ends up having put in the same for their share. Whoever is furthest ahead puts in nothing.'
            : 'The brand pays out until everyone is even. Whoever is furthest behind receives nothing.'}
        </p>
        {plan.parts.map((x) => row(x.partner_id, x.name, direction === 'in' ? 'puts into the brand' : 'is paid by the brand', x.amount))}
        <div className="row between" style={{ alignItems: 'flex-end', gap: 12 }}>
          <div style={{ minWidth: 220 }}>
            <Field label={direction === 'in' ? 'Into account' : 'Paid from account'}>
              <Select value={accountId} onChange={(e) => setAccount(e.target.value)} options={list.map((a) => ({ value: String(a.id), label: `${a.name} (${exact(a.balance)})` }))} />
            </Field>
          </div>
          <strong className="num">Total {exact(plan.total)}</strong>
          {canWrite && <Btn kind="primary" disabled={busy || !accountId} onClick={() => record(direction)}>Record as done</Btn>}
        </div>
      </div>
    );
  };

  return (
    <Card title="Even up" sub={allEven ? 'Based on all money recorded so far' : 'Three ways to get everyone even. Pick one.'}>
      {allEven ? (
        <Banner tone="good" icon="check">Everyone is even.</Banner>
      ) : (
        <div style={{ display: 'grid', gap: 14 }}>
          <Seg label="How to even up" value={method} onChange={setMethod} options={[
            { value: 'in', label: 'Put money into the brand' },
            { value: 'out', label: 'The brand pays back' },
            { value: 'pay', label: 'Pay each other' },
          ]} />
          {accounts.error && <ErrorBox error={accounts.error} onRetry={accounts.reload} />}
          {method === 'in' && brandWay('in')}
          {method === 'out' && brandWay('out')}
          {method === 'pay' && (
            <div style={{ display: 'grid', gap: 10 }}>
              <p className="faint" style={{ margin: 0, fontSize: 13 }}>Partners pay each other directly. The brand's accounts don't change. Fewest payments possible.</p>
              {settle.map((t) => row(`${t.from_partner_id}-${t.to_partner_id}`, t.from, <>pays <strong>{t.to}</strong></>, t.amount,
                canWrite && <Btn size="sm" onClick={() => settleOne(t)} disabled={busy}>Record this one</Btn>))}
              {canWrite && <div className="row end"><Btn kind="primary" onClick={settleAll} disabled={busy}>Record all as done</Btn></div>}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

const CHECK_BADGE = { ok: ['good', 'OK'], warn: ['warn', 'Check'], fail: ['bad', 'Problem'] };
function ChecksCard({ checks }) {
  const problems = checks.filter((c) => c.level !== 'ok').length;
  return (
    <Card title="Books check" sub={problems ? `${problems} to look at` : 'Everything adds up'}>
      <div style={{ display: 'grid', gap: 8 }}>
        {checks.map((c) => (
          <div key={c.key} className="row" style={{ gap: 10, alignItems: 'flex-start', flexWrap: 'nowrap' }}>
            <Badge tone={CHECK_BADGE[c.level][0]}>{CHECK_BADGE[c.level][1]}</Badge>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 600 }}>{c.title}</div>
              {c.detail && <div className="faint" style={{ fontSize: 12.5 }}>{c.detail}</div>}
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

const WHAT = {
  capital_in: { top_up: 'Even up: put money into the brand', _: 'Put money into the brand' },
  withdrawal: { profit: 'Profit payout', pay_back: 'Even up: paid back by the brand', reimbursement: 'Paid back by the brand', drawings: 'Took money out of the brand', _: 'Took money out of the brand' },
};
function describeLine(l, pid) {
  if (l.kind === 'settlement') return l.from_partner_id === pid ? `Paid ${l.to_name} directly` : `Received from ${l.from_name} directly`;
  if (l.kind === 'expense') {
    const what = l.description || l.category_name || 'Expense';
    const from = l.sources.map((x) => (x.account_id ? `${x.name} ${exact(x.amount)}` : `${x.name}'s pocket ${exact(x.amount)}`)).join(' + ');
    return `${what} · paid from ${from}`;
  }
  const base = (WHAT[l.kind]?.[l.subtype] || WHAT[l.kind]?._ || l.kind);
  const who = l.sources.length > 1 ? ` · ${l.sources.map((x) => `${x.name} ${exact(x.amount)}`).join(', ')}` : l.sources[0] && l.sources[0].partner_id !== pid ? ` · ${l.sources[0].name}` : '';
  return `${base}${who}`;
}

function StatementCard({ partners, pid, onPid, stamp }) {
  const [range, setRange] = usePref('partners-range', { preset: 'year' });
  const r = resolveRange(range);
  // stamp = the page's partner data: when it reloads (after recording anything), the statement reloads too.
  const { data, error, loading, reload } = useApi(pid ? `/partners/${pid}/statement${qs({ from: r.from, to: r.to })}` : null, [stamp]);
  const partner = partners.find((p) => p.id === pid);
  const lines = data?.lines || [];
  const rows = data ? [{ key: 'open', opening: true, date: r.from, balance: data.opening }, ...lines.map((l) => ({ ...l, key: l.key }))] : [];

  return (
    <Card
      title="Partner statement"
      sub={partner ? `${partner.name}: every movement that changed their balance` : null}
      actions={<Btn icon="print" onClick={() => window.print()}>Print</Btn>}
    >
      <div className="row no-print" style={{ marginBottom: 14 }}>
        <div style={{ minWidth: 200 }}>
          <Field label="Partner">
            <Select value={pid ?? ''} onChange={(e) => onPid(Number(e.target.value))} options={partners.map((p) => ({ value: p.id, label: p.name }))} />
          </Field>
        </div>
        <RangePicker value={range} onChange={setRange} />
      </div>
      <p className="faint" style={{ margin: '0 0 12px', fontSize: 13 }}>
        Change = what they put in or took out − their share. Each line's balance = the line above + its change.
      </p>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Loading rows={3} />}
      {data && (
        <Table
          empty="No movements"
          rows={rows}
          rowKey={(l) => l.key}
          footer={['', 'Closing balance', '', '', '', '', <strong className="num">{signed(data.closing)}</strong>]}
          columns={[
            { key: 'date', label: 'Date', nosort: true, render: (l) => (l.opening ? (r.from ? fmtDate(r.from) : '—') : fmtDate(l.date)) },
            { key: 'what', label: 'What happened', nosort: true, render: (l) => (l.opening ? <strong>Opening balance</strong> : describeLine(l, pid)) },
            { key: 'amount', label: 'Amount', align: 'r', nosort: true, render: (l) => (l.opening ? '' : exact(l.amount)) },
            { key: 'paid', label: 'They put in / took out', align: 'r', nosort: true, render: (l) => (l.opening || !l.paid ? (l.opening ? '' : '—') : signed(l.paid)) },
            { key: 'share', label: 'Their share', align: 'r', nosort: true, render: (l) => (l.opening || !l.share ? (l.opening ? '' : '—') : signed(-l.share)) },
            { key: 'effect', label: 'Change', align: 'r', nosort: true, render: (l) => (l.opening ? '' : <span className={l.effect > 0 ? 'good num' : l.effect < 0 ? 'bad num' : 'num'}>{signed(l.effect)}</span>) },
            { key: 'balance', label: 'Balance', align: 'r', nosort: true, render: (l) => <span className="num">{signed(l.balance)}</span> },
          ]}
        />
      )}
    </Card>
  );
}
