import { useCallback, useEffect, useRef, useState } from 'react';
import { api, useApi, get, post, put, patch, money, num, toEgp, fmtTime, fmtDate, PNL_TYPE_LABEL, usePref, qs, notifyChanged, navigate } from '../lib.js';
import { Card, Btn, Badge, Banner, Loading, ErrorBox, Field, Input, Select, MoneyInput, Seg, Tabs, RangePicker, resolveRange, Modal, Table, PageActions, Icon, useToast, useConfirm, useSession } from '../ui.jsx';

const TABS = [
  ['security', 'Security', null],
  ['general', 'General', 'settings:manage'],
  ['categories', 'Categories', 'settings:manage'],
  ['users', 'Users', 'users:manage'],
  ['integrations', 'Integrations', 'integrations:manage'],
  ['backup', 'Backup', 'backup:manage'],
  ['activity', 'Activity', 'audit:read'],
];

const ROLE_OPTIONS = [
  ['owner', 'Owner', 'Everything, including managing users.'],
  ['partner', 'Partner', 'Everything except managing users.'],
  ['staff', 'Staff', 'View orders and marketing. Manage stock and expenses, plus planning tasks. No partner money.'],
  ['viewer', 'Viewer', 'Read only. Can view orders, products, money, reports, marketing and planning, but cannot change anything.'],
];
const ROLE_LABEL = Object.fromEntries(ROLE_OPTIONS.map(([v, l]) => [v, l]));
const ROLE_HINT = Object.fromEntries(ROLE_OPTIONS.map(([v, , h]) => [v, h]));
const PNL_HINT = {
  opex: 'A running cost. Reduces profit in the month it is paid.',
  inventory: 'Stock purchases. Not a cost on their own: the product cost reaches profit when the items sell.',
  cogs: 'A direct cost of each sale, like packaging or delivery. Reduces profit when paid.',
  excluded: 'Cash only. Never counted in profit, for example owner money.',
};

const setField = (setF) => (k) => (e) => { const v = e.target.value; setF((s) => ({ ...s, [k]: v })); };
const statText = (s) => (s ? Object.entries(s).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ') : '');
// Audit details in plain words, e.g. "Delivery fee: 90.00 EGP · Return fee: not set".
// A key is shown as money only when its audit row is known to hold piastres, keyed by "entity.action".
// Evidence (admin/server): the value is the stored piastre column or a v.money() result, not the raw request body.
//   period.close_month   net_profit      routes/books.js:55  (pnl sums stored piastres, money.js:474)
//   courier_rate.update  delivery_fee, return_fee  routes/couriers.js:131-136 (piastres() = v.money)
//   transaction.create   amount          routes/money.js:434, 444 (t.amount from v.money, money.js:325)
//   transaction.distribution amount      routes/money.js:203, 219 (v.money)
//   recurring.create     amount          routes/money.js:600-602 (v.money, returned row)
//   product.set_cost     unit_cost       routes/commerce.js:298-314 (v.money or breakdown sum, returned row)
// Not listed: raw request-body audits (supplies update books.js:239, targets insights.js:143 with net_profit,
// recurring update money.js:608, batch update ops.js:404). Those store EGP as typed, so their numbers show plain.
const PIASTRE_FIELDS = {
  'period.close_month': ['net_profit'],
  'courier_rate.update': ['delivery_fee', 'return_fee'],
  'transaction.create': ['amount'],
  'transaction.distribution': ['amount'],
  'recurring.create': ['amount'],
  'product.set_cost': ['unit_cost'],
};
const plainKey = (k) => { const s = k.replace(/_/g, ' ').trim(); return s.charAt(0).toUpperCase() + s.slice(1); };
const plainValue = (k, v, piastre) => {
  if (v == null) return 'not set';
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (typeof v === 'number') return piastre ? money(v, { cents: true }) : num(v);
  if (Array.isArray(v)) return `${num(v.length)} ${v.length === 1 ? 'item' : 'items'}`;
  if (typeof v === 'object') return `${num(Object.keys(v).length)} ${Object.keys(v).length === 1 ? 'field' : 'fields'}`;
  const t = String(v);
  return t.length > 60 ? `${t.slice(0, 60)}…` : t;
};
const preview = (d, what = '') => {
  if (d == null) return '';
  if (typeof d !== 'object') return String(d).slice(0, 120);
  const pk = new Set(PIASTRE_FIELDS[what] || []);
  const text = Object.entries(d).map(([k, v]) => `${plainKey(k)}: ${plainValue(k, v, pk.has(k))}`).join(' · ');
  return text.length > 160 ? `${text.slice(0, 160)}…` : text;
};

export default function Settings({ sub }) {
  const { can } = useSession();
  const tabs = TABS.filter(([, , perm]) => !perm || can(perm));
  const tab = tabs.some(([k]) => k === sub) ? sub : 'security';
  return (
    <>
      <Tabs value={tab} onChange={(v) => navigate('settings', v)} tabs={tabs.map(([value, label]) => ({ value, label }))} />
      <div style={{ marginTop: 16 }}>
        {tab === 'security' && <SecurityTab />}
        {tab === 'general' && <GeneralTab />}
        {tab === 'categories' && <CategoriesTab />}
        {tab === 'users' && <UsersTab />}
        {tab === 'integrations' && <IntegrationsTab />}
        {tab === 'backup' && <BackupTab />}
        {tab === 'activity' && <ActivityTab />}
      </div>
    </>
  );
}

// ---------------- Security (everyone) ----------------
function SecurityTab() {
  const { user } = useSession();
  return (
    <div className="grid g2">
      <PasswordCard />
      <TwoFactorCard enabled={!!user.two_factor} />
    </div>
  );
}

function PasswordCard() {
  const { refresh } = useSession();
  const toast = useToast();
  const [f, setF] = useState({ current: '', next: '', confirm: '' });
  const [saving, setSaving] = useState(false);
  const set = setField(setF);
  const mismatch = f.confirm.length > 0 && f.confirm !== f.next;
  const valid = !!f.current && f.next.length >= 10 && f.next === f.confirm;

  async function submit(e) {
    e.preventDefault();
    if (!valid) return;
    setSaving(true);
    try {
      await post('/auth/password', { current: f.current, next: f.next });
      toast('Password changed');
      setF({ current: '', next: '', confirm: '' });
      refresh();
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card title="Change password">
      <form className="form" onSubmit={submit}>
        <Field label="Current password">
          <Input type="password" autoComplete="current-password" required value={f.current} onChange={set('current')} />
        </Field>
        <Field label="New password" hint="At least 10 characters.">
          <Input type="password" autoComplete="new-password" required minLength={10} value={f.next} onChange={set('next')} />
        </Field>
        <Field label="Confirm new password">
          <Input type="password" autoComplete="new-password" required value={f.confirm} onChange={set('confirm')} />
        </Field>
        {mismatch && <p className="error-text" style={{ margin: 0 }}>The new passwords do not match.</p>}
        <div className="row end">
          <Btn kind="primary" type="submit" disabled={!valid || saving}>{saving ? 'Saving…' : 'Change password'}</Btn>
        </div>
      </form>
    </Card>
  );
}

function TwoFactorCard({ enabled }) {
  const { refresh } = useSession();
  const toast = useToast();
  const [setup, setSetup] = useState(null); // { secret, otpauth }
  const [code, setCode] = useState('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);

  async function start() {
    setBusy(true);
    try {
      setSetup(await post('/auth/2fa/setup'));
      setCode('');
    } catch (e) {
      toast(e.message, 'bad');
    } finally {
      setBusy(false);
    }
  }

  async function enable(e) {
    e.preventDefault();
    setBusy(true);
    try {
      // Send the raw secret; the grouped display is only for typing it in.
      await post('/auth/2fa/enable', { secret: setup.secret, code });
      toast('Two-factor sign-in is on');
      setSetup(null);
      refresh();
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      setBusy(false);
    }
  }

  async function disable(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await post('/auth/2fa/disable', { password: pw });
      toast('Two-factor sign-in is off');
      setPw('');
      refresh();
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Two-factor sign-in">
      {enabled ? (
        <div className="form">
          <p style={{ margin: 0 }}><Badge tone="good">On</Badge> You enter a code from your phone each time you sign in.</p>
          <form className="form" onSubmit={disable}>
            <Field label="Your password" hint="Enter your password to turn two-factor sign-in off.">
              <Input type="password" autoComplete="current-password" required value={pw} onChange={(e) => setPw(e.target.value)} />
            </Field>
            <div className="row end">
              <Btn kind="danger" type="submit" disabled={busy || !pw}>Turn off</Btn>
            </div>
          </form>
        </div>
      ) : setup ? (
        <div className="form">
          <p style={{ margin: 0 }}>Add it in Google Authenticator, 1Password or Authy (choose “enter a setup key”), then type the 6-digit code it shows.</p>
          <div className="mono" style={{ fontSize: 20, letterSpacing: '.06em', padding: 14, background: 'var(--surface-2)', borderRadius: 'var(--radius-sm)', textAlign: 'center', userSelect: 'all', wordBreak: 'break-all' }}>
            {setup.secret.match(/.{1,4}/g).join(' ')}
          </div>
          <p className="faint" style={{ fontSize: 12.5, margin: 0 }}>On a phone you can also <a href={setup.otpauth}>open the setup link</a>.</p>
          <form className="form" onSubmit={enable}>
            <Field label="6-digit code">
              <Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="[0-9]{6}" required value={code} onChange={(e) => setCode(e.target.value)} />
            </Field>
            <div className="row end" style={{ gap: 8 }}>
              <Btn onClick={() => setSetup(null)}>Cancel</Btn>
              <Btn kind="primary" type="submit" disabled={busy || code.length !== 6}>Turn on</Btn>
            </div>
          </form>
        </div>
      ) : (
        <div className="form">
          <p style={{ margin: 0 }}>Ask for a code from an authenticator app each time you sign in.</p>
          <div className="row end">
            <Btn kind="primary" onClick={start} disabled={busy}>Turn on</Btn>
          </div>
        </div>
      )}
    </Card>
  );
}

// ---------------- General ----------------
function GeneralTab() {
  const { data, error, loading, reload } = useApi('/settings');
  return (
    <Card title="Business settings">
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Loading rows={3} />}
      {data && <GeneralForm settings={data.settings} onSaved={reload} />}
    </Card>
  );
}

function GeneralForm({ settings, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState(() => ({
    business_name: settings.business_name ?? '',
    approval_threshold: toEgp(settings.approval_threshold),
    low_stock_threshold: String(settings.low_stock_threshold ?? 5),
    restock_lead_days: String(settings.restock_lead_days ?? 21),
    restock_cover_days: String(settings.restock_cover_days ?? 30),
  }));
  const [saving, setSaving] = useState(false);
  const set = setField(setF);

  async function submit(e) {
    e.preventDefault();
    setSaving(true);
    try {
      await put('/settings', f);
      toast('Settings saved');
      notifyChanged();
      onSaved();
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="form cols2" onSubmit={submit}>
      <Field label="Business name" full><Input required maxLength={80} value={f.business_name} onChange={set('business_name')} /></Field>
      <Field label="Approval threshold (EGP)" hint="Expenses at or above this need a second owner to approve. Staff expenses always need approval. Leave empty to turn this off.">
        <MoneyInput value={f.approval_threshold} onChange={set('approval_threshold')} />
      </Field>
      <Field label="Low stock alert at (units)" hint="Products with this many units or fewer are flagged on the Overview.">
        <Input type="number" min="0" max="1000" inputMode="numeric" value={f.low_stock_threshold} onChange={set('low_stock_threshold')} />
      </Field>
      <Field label="Restock lead time (days)" hint="Days from ordering a batch to having it in stock">
        <Input type="number" min="0" max="365" inputMode="numeric" required value={f.restock_lead_days} onChange={set('restock_lead_days')} />
      </Field>
      <Field label="Restock cover (days)" hint="How many days of sales a new batch should cover">
        <Input type="number" min="1" max="365" inputMode="numeric" required value={f.restock_cover_days} onChange={set('restock_cover_days')} />
      </Field>
      <div className="full row end">
        <Btn kind="primary" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save'}</Btn>
      </div>
    </form>
  );
}

// ---------------- Categories ----------------
function CategoriesTab() {
  const { data, error, loading, reload } = useApi('/categories');
  const [editing, setEditing] = useState(null); // null | 'new' | category
  const close = useCallback(() => setEditing(null), []);
  const saved = useCallback(() => { setEditing(null); reload(); notifyChanged(); }, [reload]);
  return (
    <Card title="Expense categories" sub="How each one counts in profit" actions={<Btn kind="primary" icon="plus" onClick={() => setEditing('new')}>Add category</Btn>}>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Loading rows={4} />}
      {data && (
        <Table
          rows={data.categories}
          empty="No categories yet"
          onRowClick={(c) => setEditing(c)}
          columns={[
            { key: 'name', label: 'Category', render: (c) => (
              <span className="row" style={{ gap: 8 }}><span className="dot" style={{ background: c.color || '#6b7280' }} />{c.name}</span>
            ) },
            { key: 'pnl_type', label: 'P&L treatment', render: (c) => PNL_TYPE_LABEL[c.pnl_type] || c.pnl_type },
            { key: 'monthly_budget', label: 'Monthly budget', align: 'r', render: (c) => (c.monthly_budget == null ? '—' : money(c.monthly_budget)) },
            { key: 'active', label: 'Status', render: (c) => <Badge tone={c.active ? 'good' : ''}>{c.active ? 'Active' : 'Off'}</Badge> },
          ]}
        />
      )}
      {editing && <CategoryModal category={editing === 'new' ? null : editing} onClose={close} onSaved={saved} />}
    </Card>
  );
}

function CategoryModal({ category, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState(() => ({
    name: category?.name || '',
    color: category?.color || '#6b7280',
    pnl_type: category?.pnl_type || 'opex',
    monthly_budget: toEgp(category?.monthly_budget),
  }));
  const [saving, setSaving] = useState(false);
  const set = setField(setF);

  async function submit(e) {
    e.preventDefault();
    setSaving(true);
    const body = { name: f.name, color: f.color, pnl_type: f.pnl_type, monthly_budget: f.monthly_budget };
    try {
      if (category) await patch(`/categories/${category.id}`, body);
      else await post('/categories', body);
      toast('Category saved');
      onSaved();
    } catch (err) {
      toast(err.message, 'bad');
      setSaving(false);
    }
  }

  return (
    <Modal title={category ? 'Edit category' : 'New category'} onClose={onClose} footer={<>
      <Btn onClick={onClose}>Cancel</Btn>
      <Btn kind="primary" type="submit" form="categoryForm" disabled={saving}>{saving ? 'Saving…' : 'Save'}</Btn>
    </>}>
      <form id="categoryForm" className="form cols2" onSubmit={submit}>
        <Field label="Name" full><Input required maxLength={60} value={f.name} onChange={set('name')} /></Field>
        <Field label="P&L treatment" full hint={PNL_HINT[f.pnl_type]}>
          <Select value={f.pnl_type} onChange={set('pnl_type')} options={Object.entries(PNL_TYPE_LABEL).map(([value, label]) => ({ value, label }))} />
        </Field>
        <Field label="Monthly budget (EGP)" full hint="Optional. The Overview warns you when spending in a month goes over it.">
          <MoneyInput value={f.monthly_budget} onChange={set('monthly_budget')} />
        </Field>
      </form>
    </Modal>
  );
}

// ---------------- Users ----------------
function UsersTab() {
  const toast = useToast();
  const confirm = useConfirm();
  const users = useApi('/users');
  const partners = useApi('/partners');
  const [editing, setEditing] = useState(null);
  const [inviting, setInviting] = useState(false);
  const [temp, setTemp] = useState(null); // { name, password }
  const closeEdit = useCallback(() => setEditing(null), []);
  const closeInvite = useCallback(() => setInviting(false), []);
  const closeTemp = useCallback(() => setTemp(null), []);
  const changed = useCallback(() => { setEditing(null); users.reload(); }, [users.reload]); // eslint-disable-line react-hooks/exhaustive-deps
  const created = useCallback((name, password) => { setInviting(false); setTemp({ name, password }); users.reload(); }, [users.reload]); // eslint-disable-line react-hooks/exhaustive-deps

  async function resetPassword(u) {
    if (!(await confirm(`Reset the password for ${u.name}? They will be signed out and must set a new one.`, { confirmLabel: 'Reset password' }))) return;
    try {
      const r = await post(`/users/${u.id}/reset-password`);
      setTemp({ name: u.name, password: r.temporary_password });
    } catch (e) {
      toast(e.message, 'bad');
    }
  }

  const partnerList = partners.data?.partners || [];

  return (
    <>
      <PageActions>
        <Btn kind="primary" icon="plus" onClick={() => setInviting(true)}>Invite user</Btn>
      </PageActions>
      <Card title="Team" sub="People who sign in to this dashboard">
        <ErrorBox error={users.error} onRetry={users.reload} />
        {users.loading && !users.data && <Loading rows={4} />}
        {users.data && (
          <Table
            rows={users.data.users}
            empty="No users yet"
            onRowClick={(u) => setEditing(u)}
            columns={[
              { key: 'name', label: 'Name', render: (u) => (
                <><strong>{u.name}</strong><div className="faint" style={{ fontSize: 12.5 }}>{u.email}</div></>
              ) },
              { key: 'role', label: 'Role', render: (u) => <Badge>{ROLE_LABEL[u.role] || u.role}</Badge> },
              { key: 'partner_name', label: 'Partner', render: (u) => u.partner_name || '—' },
              { key: 'active', label: 'Access', render: (u) => <Badge tone={u.active ? 'good' : 'bad'}>{u.active ? 'Active' : 'Disabled'}</Badge> },
              { key: 'two_factor', label: '2FA', render: (u) => (u.two_factor ? 'On' : 'Off') },
              { key: 'last_login_at', label: 'Last sign-in', render: (u) => (u.last_login_at ? fmtTime(u.last_login_at) : 'Never') },
              { key: 'reset', label: 'Password', nosort: true, render: (u) => (
                <Btn size="sm" onClick={(e) => { e.stopPropagation(); resetPassword(u); }}>Reset password</Btn>
              ) },
            ]}
          />
        )}
      </Card>

      {inviting && <InviteModal partners={partnerList} onClose={closeInvite} onCreated={created} />}
      {editing && <EditUserModal user={editing} partners={partnerList} onClose={closeEdit} onSaved={changed} />}
      {temp && <TempPasswordModal name={temp.name} password={temp.password} onClose={closeTemp} />}
    </>
  );
}

function InviteModal({ partners, onClose, onCreated }) {
  const toast = useToast();
  const [f, setF] = useState({ name: '', email: '', role: 'staff', partner_id: '' });
  const [saving, setSaving] = useState(false);
  const set = setField(setF);

  async function submit(e) {
    e.preventDefault();
    setSaving(true);
    try {
      const r = await post('/users', f);
      onCreated(f.name, r.temporary_password);
    } catch (err) {
      toast(err.message, 'bad');
      setSaving(false);
    }
  }

  return (
    <Modal title="Invite user" onClose={onClose} footer={<>
      <Btn onClick={onClose}>Cancel</Btn>
      <Btn kind="primary" type="submit" form="inviteForm" disabled={saving}>{saving ? 'Creating…' : 'Create user'}</Btn>
    </>}>
      <form id="inviteForm" className="form cols2" onSubmit={submit}>
        <Field label="Name"><Input required maxLength={100} value={f.name} onChange={set('name')} /></Field>
        <Field label="Email"><Input type="email" required autoComplete="off" value={f.email} onChange={set('email')} /></Field>
        <Field label="Role" full hint={ROLE_HINT[f.role]}>
          <Select value={f.role} onChange={set('role')} options={ROLE_OPTIONS.map(([value, label]) => ({ value, label }))} />
        </Field>
        <Field label="Linked partner" full hint="Optional. Connects this login to a partner in the Partners list.">
          <Select value={f.partner_id} onChange={set('partner_id')} placeholder="Not linked" options={partners.map((p) => ({ value: String(p.id), label: p.name }))} />
        </Field>
      </form>
    </Modal>
  );
}

function EditUserModal({ user, partners, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState(() => ({
    name: user.name,
    role: user.role,
    partner_id: user.partner_id ? String(user.partner_id) : '',
    active: !!user.active,
  }));
  const [saving, setSaving] = useState(false);
  const set = setField(setF);

  async function submit(e) {
    e.preventDefault();
    setSaving(true);
    try {
      await patch(`/users/${user.id}`, { name: f.name, role: f.role, partner_id: f.partner_id, active: f.active });
      toast('User saved');
      onSaved();
    } catch (err) {
      toast(err.message, 'bad');
      setSaving(false);
    }
  }

  return (
    <Modal title={`Edit ${user.name}`} onClose={onClose} footer={<>
      <Btn onClick={onClose}>Cancel</Btn>
      <Btn kind="primary" type="submit" form="editUserForm" disabled={saving}>{saving ? 'Saving…' : 'Save'}</Btn>
    </>}>
      <form id="editUserForm" className="form cols2" onSubmit={submit}>
        <Field label="Name" full><Input required maxLength={100} value={f.name} onChange={set('name')} /></Field>
        <Field label="Role" full hint={ROLE_HINT[f.role]}>
          <Select value={f.role} onChange={set('role')} options={ROLE_OPTIONS.map(([value, label]) => ({ value, label }))} />
        </Field>
        <Field label="Linked partner" full>
          <Select value={f.partner_id} onChange={set('partner_id')} placeholder="Not linked" options={partners.map((p) => ({ value: String(p.id), label: p.name }))} />
        </Field>
        <Field label="Access" full hint="Disabling someone ends their sessions straight away.">
          <Select
            value={f.active ? 'on' : 'off'}
            onChange={(e) => setF((s) => ({ ...s, active: e.target.value === 'on' }))}
            options={[{ value: 'on', label: 'Active: can sign in' }, { value: 'off', label: 'Disabled: cannot sign in' }]}
          />
        </Field>
      </form>
    </Modal>
  );
}

function TempPasswordModal({ name, password, onClose }) {
  const toast = useToast();
  async function copy() {
    try {
      await navigator.clipboard.writeText(password);
      toast('Copied');
    } catch {
      toast('Could not copy. Select the password and copy it.', 'bad');
    }
  }
  return (
    <Modal title={`Temporary password for ${name}`} onClose={onClose} footer={<>
      <Btn onClick={copy}>Copy</Btn>
      <Btn kind="primary" onClick={onClose}>Done</Btn>
    </>}>
      <p style={{ marginTop: 0 }}>Send this to them privately. They will be asked to change it.</p>
      <div className="mono" style={{ fontSize: 18, padding: 14, background: 'var(--surface-2)', borderRadius: 'var(--radius-sm)', textAlign: 'center', userSelect: 'all', wordBreak: 'break-all' }}>
        {password}
      </div>
    </Modal>
  );
}

// ---------------- Integrations ----------------
function IntegrationsTab() {
  const { can } = useSession();
  const { data, error, loading, reload } = useApi('/integrations');
  return (
    <>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Loading rows={6} />}
      {data && (
        <>
          <div className="grid g2">
            <ShopifyCard s={data.shopify} onChanged={reload} />
            <MetaCard m={data.meta} onChanged={reload} />
            <TikTokCard t={data.tiktok} onChanged={reload} />
            {can('integrations:manage') && <BostaCard />}
          </div>
          <div className="grid g2" style={{ marginTop: 16 }}>
            <WhatsAppCard w={data.whatsapp} onChanged={reload} />
            <CourierApiCard c={data.courier_api} onChanged={reload} />
          </div>
          {can('integrations:manage') && (
            <>
              <div style={{ marginTop: 16 }}>
                <ConnectionCheck key={`${data.shopify.connected}:${data.shopify.last_run?.started_at || ''}`} />
              </div>
              <div style={{ marginTop: 16 }}>
                <ShopifyActionsCard />
              </div>
            </>
          )}
          <div className="grid g2" style={{ marginTop: 16 }}>
            <SampleCard loaded={data.sample_loaded} onChanged={reload} />
            <Card title="Coming next">
              <ul style={{ margin: 0, paddingLeft: 20, color: 'var(--text-2)' }}>
                <li>Bosta: reading deliveries and cash statements with an API key</li>
                <li>Instagram insights</li>
                <li>Google Analytics 4</li>
                <li>WhatsApp daily summary to the owners</li>
              </ul>
            </Card>
          </div>
        </>
      )}
    </>
  );
}

function LastSync({ run }) {
  if (!run) return <p className="faint" style={{ margin: 0 }}>Not synced yet.</p>;
  return (
    <>
      <p style={{ margin: 0 }}>
        Last sync {fmtTime(run.finished_at || run.started_at)}: {run.ok ? <Badge tone="good">OK</Badge> : <Badge tone="bad">Failed</Badge>}
      </p>
      {!run.ok && run.error && <Banner tone="bad">{run.error}</Banner>}
      {run.ok && statText(run.stats) && <p className="faint" style={{ fontSize: 12.5, margin: '6px 0 0' }}>{statText(run.stats)}</p>}
      {run.stats?.extras && <ExtrasList extras={run.stats.extras} />}
    </>
  );
}

// What the last sync could and couldn't read beyond orders and products (each part is optional).
const LEVEL_TEXT = { full: 'everything, including campaign (UTM) details', 'no-utm': 'everything except campaign (UTM) details', 'no-journey': 'delivery and risk, but not where buyers came from', basic: 'delivery only' };
function ExtrasList({ extras }) {
  const row = (label, part, ok) => (
    <li key={label}>{label}: {part?.skipped ? <><Badge tone="warn">Skipped</Badge> <span className="faint">{part.skipped}</span></> : ok}</li>
  );
  return (
    <ul style={{ margin: '8px 0 0', paddingLeft: 18, fontSize: 13 }}>
      {row('Order details', extras.details, extras.details ? `read ${LEVEL_TEXT[extras.details.level] || extras.details.level} (${extras.details.orders} orders)` : 'not tried')}
      {row('Cost per item', extras.costs, extras.costs ? `${extras.costs.variants} sizes read` : 'not tried')}
      {row('Abandoned checkouts', extras.abandoned, extras.abandoned ? `${extras.abandoned.checkouts} read` : 'not tried')}
      {row('Stock items', extras.items, extras.items ? `${extras.items.variants} sizes read` : 'not tried')}
      {row('Refund restocks', extras.refunds, extras.refunds ? `${extras.refunds.orders} orders read` : 'not tried')}
    </ul>
  );
}

function ShopifyCard({ s, onChanged }) {
  const { can } = useSession();
  const toast = useToast();
  const confirm = useConfirm();
  const [mode, setMode] = useState('token');
  const [busy, setBusy] = useState('');
  const [f, setF] = useState({ shop: 'umu19j-vj.myshopify.com', access_token: '', client_id: '', client_secret: '' });
  const set = setField(setF);

  async function run(key, fn, msg) {
    setBusy(key);
    try {
      const res = await fn();
      toast(msg(res));
      onChanged();
    } catch (e) {
      toast(e.message, 'bad');
    } finally {
      setBusy('');
    }
  }

  const sync = (full) => run(full ? 'full' : 'sync', () => post('/integrations/shopify/sync', full ? { full: true } : {}),
    (r) => `Shopify synced${statText(r.stats) ? `: ${statText(r.stats)}` : ''}`);

  async function connect(e) {
    e.preventDefault();
    const body = mode === 'token'
      ? { shop: f.shop, access_token: f.access_token }
      : { shop: f.shop, client_id: f.client_id, client_secret: f.client_secret };
    setBusy('connect');
    try {
      await put('/integrations/shopify', body);
      toast('Shopify connected');
      setF((x) => ({ ...x, access_token: '', client_id: '', client_secret: '' }));
      onChanged();
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      setBusy('');
    }
  }

  async function disconnect() {
    if (!(await confirm('Disconnect Shopify? Orders already imported stay. New orders stop syncing until you connect again.', { confirmLabel: 'Disconnect' }))) return;
    run('disconnect', () => put('/integrations/shopify', { disconnect: true }), () => 'Shopify disconnected');
  }

  const manage = can('integrations:manage');

  return (
    <Card title="Shopify" actions={<Badge tone={s.connected ? 'good' : ''}>{s.connected ? 'Connected' : 'Not connected'}</Badge>}>
      {s.connected && <p className="faint" style={{ margin: '0 0 8px' }}>{s.shop}</p>}
      <LastSync run={s.last_run} />
      {s.connected && manage && (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
          <Btn kind="primary" disabled={!!busy} onClick={() => sync(false)}>{busy === 'sync' ? 'Syncing…' : 'Sync now'}</Btn>
          <Btn disabled={!!busy} onClick={() => sync(true)}>{busy === 'full' ? 'Re-syncing…' : 'Full re-sync'}</Btn>
          <Btn kind="danger" disabled={!!busy} onClick={disconnect}>Disconnect</Btn>
        </div>
      )}

      {manage && (
        <div style={{ borderTop: '1px solid var(--border)', marginTop: 16, paddingTop: 16 }}>
          <h3 style={{ margin: '0 0 10px', fontSize: 14 }}>{s.connected ? 'Replace connection' : 'Connect'}</h3>
          <details style={{ marginBottom: 14 }} open={!s.connected}>
            <summary className="faint" style={{ cursor: 'pointer' }}>How to get the access token</summary>
            <ol style={{ paddingLeft: 20, color: 'var(--text-2)', fontSize: 13.5, marginBottom: 6 }}>
              <li>Open the <strong>Shopify Dev Dashboard</strong> (dev.shopify.com) with a store owner or app developer account. Since 2026, new custom apps are made there; an app made earlier under <strong>Settings → Apps → Develop apps</strong> still works.</li>
              <li>Create a custom app named <strong>IVY Admin</strong> for your store.</li>
              <li>Give it these Admin API scopes: <code>read_orders</code>, <code>read_all_orders</code>, <code>read_products</code>, <code>read_inventory</code>, <code>read_customers</code>. Optional, only if you will use them: <code>write_orders</code> (mark COD orders paid), <code>write_fulfillments</code> and <code>read_merchant_managed_fulfillment_orders</code> (WhatsApp confirm → mark shipped), <code>read_discounts</code> (list every discount code), <code>write_discounts</code> (influencer codes; it also covers listing) and <code>write_inventory</code> (take pack pieces off stock).</li>
              <li>Install it on your store.</li>
              <li>Paste the client ID and secret here (or an Admin API access token from an older app).</li>
            </ol>
            <p className="faint" style={{ fontSize: 12.5, margin: 0 }}>Reading is safe. The dashboard changes your store only when you confirm a change, such as marking cash-on-delivery orders paid.</p>
          </details>
          <form className="form" onSubmit={connect}>
            <Field label="Store address" hint="Your .myshopify.com address.">
              <Input required value={f.shop} onChange={set('shop')} />
            </Field>
            <div>
              <Seg
                label="Connection type"
                value={mode}
                onChange={setMode}
                options={[{ value: 'token', label: 'Access token' }, { value: 'client', label: 'Client ID + secret' }]}
              />
            </div>
            {mode === 'token' ? (
              <Field label="Admin API access token">
                <Input type="password" autoComplete="new-password" required value={f.access_token} onChange={set('access_token')} />
              </Field>
            ) : (
              <>
                <Field label="Client ID"><Input autoComplete="off" required value={f.client_id} onChange={set('client_id')} /></Field>
                <Field label="Client secret"><Input type="password" autoComplete="new-password" required value={f.client_secret} onChange={set('client_secret')} /></Field>
              </>
            )}
            <div className="row end">
              <Btn kind="primary" type="submit" disabled={!!busy}>{busy === 'connect' ? 'Connecting…' : 'Connect'}</Btn>
            </div>
          </form>
        </div>
      )}
    </Card>
  );
}

const SUB_H = { margin: '0 0 8px', fontSize: 14 };
const FEATURE_LABEL = {
  orders: 'Orders',
  all_orders: 'Orders older than 60 days',
  products: 'Products',
  inventory: 'Stock',
  customers: 'Customer names and phones',
  abandoned: 'Abandoned checkouts',
  costs: 'Cost per item',
  mark_paid: 'Mark COD orders paid (writes to Shopify)',
  discount_codes: 'Create discount codes (writes to Shopify)',
  pack_stock: 'Take pack pieces off stock (writes to Shopify)',
};
const ACTION_LABEL = { mark_paid: 'Mark COD orders paid', discount: 'Create discount code' };
const countList = (rows, key) => (rows || []).map((r) => `${r[key]} (${num(r.n)})`).join(', ');
const featureStatus = (f) => {
  if (f.ok === true) return <Badge tone="good">Allowed</Badge>;
  if (f.ok === false) return <Badge tone="warn">Needs permission: {(f.scopes || []).join(', ')}</Badge>;
  return <Badge>Not checked</Badge>;
};
const actionError = (r) => (typeof r === 'string' ? r : r?.error || r?.message || r?.reason || preview(r) || 'No reason given');

function ConnectionCheck() {
  const toast = useToast();
  const { data, error, loading, reload } = useApi('/integrations/shopify/inspect');
  const [fresh, setFresh] = useState(null);
  const [checking, setChecking] = useState(false);
  const d = fresh || data;
  const o = d?.local?.orders;
  const unmatched = d?.unmatched_pieces?.length || 0;

  async function checkAgain() {
    setChecking(true);
    try {
      setFresh(await get('/integrations/shopify/inspect?refresh=1'));
    } catch (e) {
      toast(e.message, 'bad');
    } finally {
      setChecking(false);
    }
  }

  return (
    <Card
      title="Connection check"
      sub="What your store sends to this dashboard"
      actions={<Btn icon="refresh" disabled={checking || loading} onClick={checkAgain}>{checking ? 'Checking…' : 'Check again'}</Btn>}
    >
      <ErrorBox error={error} onRetry={reload} />
      {loading && !d && <Loading rows={5} />}
      {d && (
        <div className="form">
          {d.connected && d.live && (
            <dl className="kv" style={{ margin: 0 }}>
              <dt>Store</dt><dd>{d.live.shop?.name || '—'}</dd>
              <dt>Address</dt><dd className="mono">{d.live.shop?.myshopifyDomain || '—'}</dd>
              <dt>Currency</dt><dd>{d.live.shop?.currencyCode || '—'}</dd>
              <dt>Timezone</dt><dd>{d.live.shop?.ianaTimezone || '—'}</dd>
              <dt>Plan</dt><dd>{d.live.shop?.plan?.publicDisplayName || '—'}</dd>
              <dt>Checked</dt><dd>{fmtTime(d.live.checked_at)}</dd>
            </dl>
          )}
          {d.connected && d.live_error && <Banner tone="bad">{d.live_error}</Banner>}
          {d.connected && d.live?.locations && (
            <div>
              <h3 style={SUB_H}>Locations</h3>
              <Table
                rows={d.live.locations}
                empty="No locations"
                columns={[
                  { key: 'name', label: 'Location' },
                  { key: 'isActive', label: 'Status', render: (l) => <Badge tone={l.isActive ? 'good' : ''}>{l.isActive ? 'Active' : 'Inactive'}</Badge> },
                  { key: 'fulfillsOnlineOrders', label: 'Ships online orders', render: (l) => (l.fulfillsOnlineOrders ? 'Yes' : 'No') },
                ]}
              />
            </div>
          )}
          {d.connected && (
            <div>
              <h3 style={SUB_H}>Features</h3>
              <Table
                rows={d.features || []}
                rowKey={(f) => f.feature}
                columns={[
                  { key: 'feature', label: 'Feature', render: (f) => FEATURE_LABEL[f.feature] || f.feature },
                  { key: 'ok', label: 'Status', nosort: true, render: featureStatus },
                ]}
              />
            </div>
          )}
          {!d.connected && (
            <div>
              <p style={{ margin: '0 0 8px' }}>Connect Shopify above to check what your store sends. Until then this shows what is already here.</p>
              <p className="faint" style={{ margin: '0 0 8px', fontSize: 13 }}>Permissions to give the custom app:</p>
              <ol style={{ margin: 0, paddingLeft: 20 }}>
                <li><code>read_orders</code></li>
                <li><code>read_all_orders</code> (orders older than 60 days)</li>
                <li><code>read_products</code></li>
                <li><code>read_inventory</code></li>
                <li><code>read_customers</code></li>
                <li><code>write_orders</code> (optional: mark COD orders paid)</li>
                <li><code>read_discounts</code> (optional: list every discount code in Marketing → Discount codes)</li>
                <li><code>write_discounts</code> (optional: create influencer codes)</li>
              </ol>
            </div>
          )}

          <div>
            <h3 style={SUB_H}>From your local data</h3>
            <dl className="kv" style={{ margin: 0 }}>
              <dt>Orders synced</dt>
              <dd>{o?.n ? `${num(o.n)}, ${fmtDate(o.first)} → ${fmtDate(o.last)}` : 'None yet'}</dd>
              <dt>With visit data</dt><dd>{num(o?.with_journey)} of {num(o?.n)}</dd>
              <dt>With delivery data</dt><dd>{num(o?.with_fulfillment)} of {num(o?.n)}</dd>
              <dt>Payment methods</dt><dd>{countList(d.local?.gateways, 'name') || 'None yet'}</dd>
              <dt>Line property keys</dt><dd className="mono">{countList(d.local?.line_property_keys, 'key') || 'None yet'}</dd>
              <dt>Order attribute keys</dt><dd className="mono">{countList(d.local?.order_attribute_keys, 'key') || 'None yet'}</dd>
              <dt>Top sources</dt><dd>{countList((d.local?.sources || []).slice(0, 5), 'source') || 'None yet'}</dd>
              <dt>Variants with Shopify cost</dt><dd>{num(d.local?.variants_with_cost)}</dd>
              <dt>Abandoned checkouts</dt><dd>{num(d.local?.abandoned)}</dd>
            </dl>
            <div style={{ marginTop: 10 }}>
              <LastSync run={d.local?.last_sync} />
            </div>
          </div>

          {d.notes?.length > 0 && (
            <ul className="muted" style={{ margin: 0, paddingLeft: 20 }}>
              {d.notes.map((n, i) => <li key={i}>{n}</li>)}
            </ul>
          )}
          <p style={{ margin: 0 }}>
            {unmatched
              ? <>{num(unmatched)} pack {unmatched === 1 ? 'piece does' : 'pieces do'} not match a size. <a className="tap-link" href="#/products/packs">Match them in Packs</a>.</>
              : 'Every pack piece matches a size.'}
          </p>
        </div>
      )}
    </Card>
  );
}

function ShopifyActionsCard() {
  const { data, error, loading, reload } = useApi('/shopify/actions');
  return (
    <Card title="Changes sent to Shopify" sub="Writes this dashboard made to your store">
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Loading rows={3} />}
      {data && (
        <Table
          rows={data.actions || []}
          empty="No changes sent yet"
          columns={[
            { key: 'created_at', label: 'When', render: (a) => fmtTime(a.created_at) },
            { key: 'action', label: 'Action', render: (a) => ACTION_LABEL[a.action] || a.action },
            { key: 'key', label: 'Key', nosort: true, render: (a) => (a.key ? <span className="mono">{a.key}</span> : '—') },
            { key: 'status', label: 'Status', render: (a) => (a.status === 'done' ? <Badge tone="good">Done</Badge> : <Badge tone="bad">Failed</Badge>) },
            { key: 'error', label: 'Error', nosort: true, render: (a) => (a.status === 'failed' ? actionError(a.response) : '—') },
            { key: 'user_name', label: 'By', render: (a) => a.user_name || '—' },
          ]}
        />
      )}
    </Card>
  );
}

// TikTok Ads: connect with the app id + secret + auth code from TikTok's authorisation page (the dashboard swaps the
// code for a token), or paste an access token you already have.
function TikTokCard({ t, onChanged }) {
  const { can } = useSession();
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState('');
  const [mode, setMode] = useState('code');
  const [f, setF] = useState({ app_id: '', secret: '', auth_code: '', access_token: '', advertiser_id: '', fx_rate: '' });
  const set = setField(setF);
  const manage = can('integrations:manage');

  async function run(key, fn, msg) {
    setBusy(key);
    try { const res = await fn(); toast(msg(res)); onChanged(); } catch (e) { toast(e.message, 'bad'); } finally { setBusy(''); }
  }
  async function connect(e) {
    e.preventDefault();
    const body = mode === 'code'
      ? { app_id: f.app_id, secret: f.secret, auth_code: f.auth_code.trim(), advertiser_id: f.advertiser_id, fx_rate: f.fx_rate }
      : { access_token: f.access_token, advertiser_id: f.advertiser_id, fx_rate: f.fx_rate };
    await run('connect', async () => {
      const r = await put('/integrations/tiktok', body);
      setF((x) => ({ ...x, secret: '', auth_code: '', access_token: '' }));
      return r;
    }, (r) => `TikTok Ads connected${r.account?.name ? `: ${r.account.name}` : ''}${r.account?.currency && r.account.currency !== 'EGP' ? ` (in ${r.account.currency}, set the exchange rate)` : ''}`);
  }
  async function disconnect() {
    if (!(await confirm('Disconnect TikTok Ads? Spend already synced stays. New spend stops syncing until you connect again.', { confirmLabel: 'Disconnect' }))) return;
    run('disconnect', () => put('/integrations/tiktok', { disconnect: true }), () => 'TikTok Ads disconnected');
  }

  return (
    <Card title="TikTok Ads" actions={<Badge tone={t?.connected ? 'good' : ''}>{t?.connected ? 'Connected' : 'Not connected'}</Badge>}>
      {t?.connected && (
        <p className="faint" style={{ margin: '0 0 8px', fontSize: 13 }}>
          Advertiser {t.advertiser_id}{t.fx_rate ? ` · 1 unit = ${t.fx_rate} EGP` : ''}
        </p>
      )}
      <LastSync run={t?.last_run} />
      {t?.connected && manage && (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
          <Btn kind="primary" disabled={!!busy} onClick={() => run('sync', () => post('/integrations/tiktok/sync', {}), (r) => `TikTok Ads synced${statText(r.stats) ? `: ${statText(r.stats)}` : ''}`)}>
            {busy === 'sync' ? 'Syncing…' : 'Sync now'}
          </Btn>
          <Btn kind="danger" disabled={!!busy} onClick={disconnect}>Disconnect</Btn>
        </div>
      )}
      {manage && (
        <div style={{ borderTop: '1px solid var(--border)', marginTop: 16, paddingTop: 16 }}>
          <h3 style={{ margin: '0 0 10px', fontSize: 14 }}>{t?.connected ? 'Replace connection' : 'Connect'}</h3>
          <details style={{ marginBottom: 14 }} open={!t?.connected}>
            <summary className="faint" style={{ cursor: 'pointer' }}>How to connect TikTok (one time, about 10 minutes plus TikTok's approval)</summary>
            <ol style={{ paddingLeft: 20, color: 'var(--text-2)', fontSize: 13.5, marginBottom: 6 }}>
              <li>Open <strong>business-api.tiktok.com</strong> and log in with the TikTok For Business account that has the IVY ad account. Click <strong>Become a developer</strong> and fill in the form.</li>
              <li>Go to <strong>My apps → Create app</strong>. Name it <strong>IVY Dashboard</strong>, tick the <strong>Reporting</strong> permission (and Ad account read), and set the redirect URL to <code>https://admin.ivy-wear.com/</code>. Submit; TikTok usually approves within 1–2 days.</li>
              <li>When it is approved, open the app, copy the <strong>Advertiser authorization URL</strong>, open it, choose the IVY ad account and confirm.</li>
              <li>TikTok sends you back to admin.ivy-wear.com. Copy the <code>auth_code=</code> part of the address (everything after <code>auth_code=</code> up to the next <code>&amp;</code>). It works once and only for a short time.</li>
              <li>Paste the app's <strong>App ID</strong> and <strong>Secret</strong> (on the app page) and the auth code below, then Connect.</li>
            </ol>
            <p className="faint" style={{ fontSize: 13, margin: 0 }}>The advertiser id is the long number under your account name in TikTok Ads Manager (or after <code>aadvid=</code> in its address).</p>
          </details>
          <div style={{ marginBottom: 12 }}>
            <Seg label="How to connect" value={mode} onChange={setMode} options={[{ value: 'code', label: 'App ID + auth code' }, { value: 'token', label: 'Access token' }]} />
          </div>
          <form className="form" onSubmit={connect}>
            {mode === 'code' ? (
              <>
                <Field label="App ID"><Input required autoComplete="off" value={f.app_id} onChange={set('app_id')} /></Field>
                <Field label="Secret"><Input type="password" autoComplete="new-password" required value={f.secret} onChange={set('secret')} /></Field>
                <Field label="Auth code" hint="From the address TikTok sent you back to, after auth_code="><Input required autoComplete="off" value={f.auth_code} onChange={set('auth_code')} /></Field>
              </>
            ) : (
              <Field label="Access token"><Input type="password" autoComplete="new-password" required value={f.access_token} onChange={set('access_token')} /></Field>
            )}
            <Field label="Advertiser id" hint={mode === 'code' ? 'Leave empty if the login covers only the IVY ad account.' : 'The long number under your account name in TikTok Ads Manager.'}>
              <Input inputMode="numeric" required={mode === 'token'} value={f.advertiser_id} onChange={set('advertiser_id')} />
            </Field>
            <Field label="Exchange rate (EGP per unit)" hint="Only if the TikTok ad account is not in EGP. Leave empty if it is.">
              <Input inputMode="decimal" value={f.fx_rate} onChange={set('fx_rate')} />
            </Field>
            <div className="row end">
              <Btn kind="primary" type="submit" disabled={!!busy}>{busy === 'connect' ? 'Connecting…' : 'Connect'}</Btn>
            </div>
          </form>
        </div>
      )}
    </Card>
  );
}

// Bosta (courier): live parcel status through Bosta's webhook. The dashboard only receives updates; it never creates or
// changes deliveries. The secret below goes into Bosta → Settings → API Integration → webhook.
const BOSTA_GROUP = { not_shipped: 'Not shipped', with_courier: 'With Bosta', delivered: 'Delivered', returned: 'Returned to you', lost: 'Lost or damaged', customer_return: 'Customer return, on its way', customer_return_done: 'Customer return, received' };
function BostaCard() {
  const toast = useToast();
  const confirm = useConfirm();
  const { data, error, loading, reload } = useApi('/integrations/bosta');
  const [busy, setBusy] = useState('');
  const [key, setKey] = useState('');
  async function run(name, fn, msg) {
    setBusy(name);
    try { await fn(); toast(msg); reload(); } catch (e) { toast(e.message, 'bad'); } finally { setBusy(''); }
  }
  async function copy(text, what) {
    try { await navigator.clipboard.writeText(text); toast(`${what} copied`); } catch { toast(`Could not copy. Select the ${what.toLowerCase()} and copy it.`, 'bad'); }
  }
  async function newSecret() {
    if (!(await confirm('Make a new secret? Bosta stops reaching the dashboard until you paste the new one into Bosta.', { confirmLabel: 'Make a new secret' }))) return;
    run('secret', () => put('/integrations/bosta', { action: 'new_secret' }), 'New secret made. Paste it into Bosta now.');
  }
  async function disconnect() {
    if (!(await confirm('Disconnect Bosta? Parcel updates already received stay. New updates are refused until you set it up again.', { confirmLabel: 'Disconnect' }))) return;
    run('disconnect', () => put('/integrations/bosta', { action: 'disconnect' }), 'Bosta disconnected');
  }
  const d = data;
  return (
    <Card title="Bosta (courier)" actions={<Badge tone={d?.connected ? 'good' : ''}>{d?.connected ? (d.parcels ? 'Receiving updates' : 'Waiting for Bosta') : 'Not set up'}</Badge>}>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !d && <Loading rows={3} />}
      {d && !d.connected && (
        <>
          <p className="faint" style={{ margin: '0 0 12px', fontSize: 13.5 }}>
            Bosta tells the dashboard within minutes when a parcel is picked up, delivered, refused, returned or lost, with the reason and the number of tries.
            The dashboard only listens: it never creates or changes deliveries.
          </p>
          <Btn kind="primary" disabled={!!busy} onClick={() => run('connect', () => put('/integrations/bosta', { action: 'connect' }), 'Set up. Now paste the address and secret into Bosta.')}>
            {busy === 'connect' ? 'Setting up…' : 'Set up Bosta'}
          </Btn>
        </>
      )}
      {d?.connected && (
        <>
          <p className="faint" style={{ margin: '0 0 10px', fontSize: 13 }}>
            {d.parcels ? <>{num(d.parcels)} parcels · last update {fmtTime(d.last_event_at)}{d.unmatched ? ` · ${d.unmatched} not matched to an order yet` : ''}{d.exceptions ? ` · ${d.exceptions} with a delivery problem` : ''}{d.lost ? ` · ${d.lost} lost or damaged` : ''}</> : 'No update from Bosta yet.'}
          </p>
          <details open={!d.parcels} style={{ marginBottom: 12 }}>
            <summary className="faint" style={{ cursor: 'pointer' }}>How to connect Bosta (one time, about 5 minutes)</summary>
            <ol style={{ paddingLeft: 20, color: 'var(--text-2)', fontSize: 13.5, marginBottom: 6 }}>
              <li>In Bosta, open <strong>Settings → API Integration</strong> and request the code Bosta sends to your phone.</li>
              <li>Under <strong>Set up your webhook</strong>, paste the address below as the <strong>Webhook URL</strong>.</li>
              <li>For the authorization key, type <code>Authorization</code> as the name and paste the secret below as the value. Save.</li>
              <li>Ship with Bosta's Shopify app as usual, with the Shopify order number as the reference. Updates show here and on the Shipments board.</li>
            </ol>
          </details>
          <Field label="Webhook URL">
            <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
              <Input readOnly value={d.webhook_url} onFocus={(e) => e.target.select()} />
              <Btn onClick={() => copy(d.webhook_url, 'Address')}>Copy</Btn>
            </div>
          </Field>
          <Field label="Secret (the authorization value)" hint="Keep it private. Anyone with it could send fake parcel updates.">
            <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
              <Input readOnly type="password" value={d.webhook_secret || ''} onFocus={(e) => { e.target.type = 'text'; e.target.select(); }} onBlur={(e) => { e.target.type = 'password'; }} />
              <Btn onClick={() => copy(d.webhook_secret, 'Secret')}>Copy</Btn>
            </div>
          </Field>
          {d.recent?.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <h3 style={{ margin: '0 0 8px', fontSize: 14 }}>Latest updates</h3>
              <Table
                rows={d.recent.slice(0, 8)}
                rowKey={(x) => x.tracking}
                columns={[
                  { key: 'order', label: 'Order', render: (x) => x.order_name || <span className="faint">{x.business_reference || 'Not matched'}</span> },
                  { key: 'state', label: 'Status', render: (x) => <span>{BOSTA_GROUP[x.grp] || x.state}{x.exception && <span className="faint"> · {x.exception}</span>}</span> },
                  { key: 'tries', label: 'Tries', align: 'r', render: (x) => (x.attempts == null ? '—' : x.attempts) },
                  { key: 'at', label: 'When', render: (x) => fmtTime(x.event_at) },
                ]}
              />
            </div>
          )}
          <div style={{ borderTop: '1px solid var(--border)', marginTop: 16, paddingTop: 16 }}>
            <form className="form" onSubmit={(e) => { e.preventDefault(); run('key', async () => { await put('/integrations/bosta', { action: 'api_key', api_key: key.trim() }); setKey(''); }, key.trim() ? 'API key saved' : 'API key removed'); }}>
              <Field label={`Bosta API key (optional)${d.has_api_key ? ' · saved' : ''}`} hint="Create it in Bosta → Settings → API Integration with Read Only access. It is kept encrypted; it will let the dashboard read Bosta's delivery and cash statements later.">
                <Input type="password" autoComplete="new-password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={d.has_api_key ? 'Saved. Paste a new one to replace it, or save empty to remove' : ''} />
              </Field>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                <Btn kind="danger" type="button" disabled={!!busy} onClick={disconnect}>Disconnect</Btn>
                <Btn type="button" disabled={!!busy} onClick={newSecret}>{busy === 'secret' ? 'Making…' : 'New secret'}</Btn>
                <Btn kind="primary" type="submit" disabled={!!busy}>{busy === 'key' ? 'Saving…' : 'Save API key'}</Btn>
              </div>
            </form>
          </div>
        </>
      )}
    </Card>
  );
}

function MetaCard({ m, onChanged }) {
  const { can } = useSession();
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState('');
  const [f, setF] = useState({ access_token: '', ad_account_id: '', fx_rate: '' });
  const set = setField(setF);

  async function run(key, fn, msg) {
    setBusy(key);
    try {
      const res = await fn();
      toast(msg(res));
      onChanged();
    } catch (e) {
      toast(e.message, 'bad');
    } finally {
      setBusy('');
    }
  }

  async function connect(e) {
    e.preventDefault();
    setBusy('connect');
    try {
      await put('/integrations/meta', f);
      toast('Meta Ads connected');
      setF((x) => ({ ...x, access_token: '' }));
      onChanged();
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      setBusy('');
    }
  }

  async function disconnect() {
    if (!(await confirm('Disconnect Meta Ads? Spend already synced stays. New spend stops syncing until you connect again.', { confirmLabel: 'Disconnect' }))) return;
    run('disconnect', () => put('/integrations/meta', { disconnect: true }), () => 'Meta Ads disconnected');
  }

  const manage = can('integrations:manage');

  return (
    <Card title="Meta Ads" actions={<Badge tone={m.connected ? 'good' : ''}>{m.connected ? 'Connected' : 'Not connected'}</Badge>}>
      {m.connected && (
        <p className="faint" style={{ margin: '0 0 8px', fontSize: 13 }}>
          Ad account {m.ad_account_id}{m.fx_rate ? ` · 1 unit = ${m.fx_rate} EGP` : ''}
        </p>
      )}
      <LastSync run={m.last_run} />
      {m.connected && manage && (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
          <Btn kind="primary" disabled={!!busy} onClick={() => run('sync', () => post('/integrations/meta/sync', {}), (r) => `Meta Ads synced${statText(r.stats) ? `: ${statText(r.stats)}` : ''}`)}>
            {busy === 'sync' ? 'Syncing…' : 'Sync now'}
          </Btn>
          <Btn kind="danger" disabled={!!busy} onClick={disconnect}>Disconnect</Btn>
        </div>
      )}

      {manage && (
        <div style={{ borderTop: '1px solid var(--border)', marginTop: 16, paddingTop: 16 }}>
          <h3 style={{ margin: '0 0 10px', fontSize: 14 }}>{m.connected ? 'Replace connection' : 'Connect'}</h3>
          <details style={{ marginBottom: 14 }} open={!m.connected}>
            <summary className="faint" style={{ cursor: 'pointer' }}>How to get the token and ad account id</summary>
            <ol style={{ paddingLeft: 20, color: 'var(--text-2)', fontSize: 13.5, marginBottom: 6 }}>
              <li>In Meta Business Suite go to <strong>Business settings → System users</strong> and add a system user.</li>
              <li>Give it the IVY ad account with <strong>View performance</strong>.</li>
              <li>Generate a token with <code>ads_read</code> and paste it here.</li>
              <li>The ad account id is in Ads Manager and starts with <code>act_</code>.</li>
            </ol>
          </details>
          <form className="form" onSubmit={connect}>
            <Field label="Access token">
              <Input type="password" autoComplete="new-password" required value={f.access_token} onChange={set('access_token')} />
            </Field>
            <Field label="Ad account id" hint="The number after act= in Ads Manager's address. With or without act_.">
              <Input required placeholder="act_1234567890" value={f.ad_account_id} onChange={set('ad_account_id')} />
            </Field>
            <Field label="Exchange rate (EGP per unit)" hint="Only if the ad account is not in EGP. Leave empty if it is.">
              <Input inputMode="decimal" value={f.fx_rate} onChange={set('fx_rate')} />
            </Field>
            <div className="row end">
              <Btn kind="primary" type="submit" disabled={!!busy}>{busy === 'connect' ? 'Connecting…' : 'Connect'}</Btn>
            </div>
          </form>
        </div>
      )}
    </Card>
  );
}

function WhatsAppCard({ w, onChanged }) {
  const { can } = useSession();
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState('');
  const [f, setF] = useState({
    access_token: '', phone_number_id: '', waba_id: '', app_secret: '', verify_token: '', display_phone: '+20 100 319 6335',
  });
  const set = setField(setF);
  const manage = can('integrations:manage');

  async function connect(e) {
    e.preventDefault();
    setBusy('connect');
    try {
      await put('/integrations/whatsapp', f);
      toast('WhatsApp connected');
      setF((x) => ({ ...x, access_token: '', app_secret: '' }));
      onChanged();
    } catch (err) {
      toast(err.message, 'bad');
    } finally { setBusy(''); }
  }

  async function disconnect() {
    if (!(await confirm('Disconnect WhatsApp? Confirmation messages stop until you connect again.', { confirmLabel: 'Disconnect' }))) return;
    setBusy('disconnect');
    try {
      await put('/integrations/whatsapp', { disconnect: true });
      toast('WhatsApp disconnected');
      onChanged();
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(''); }
  }

  return (
    <Card title="WhatsApp (Cloud API)" actions={<Badge tone={w?.connected ? 'good' : ''}>{w?.connected ? 'Connected' : 'Not connected'}</Badge>}>
      <p className="faint" style={{ margin: '0 0 8px', fontSize: 13 }}>
        Number: {w?.display_phone || '+20 100 319 6335'}
        {w?.phone_number_id ? ` · id ${w.phone_number_id}` : ''}
      </p>
      <p style={{ margin: '0 0 12px', fontSize: 13.5 }}>
        Customers get a short confirm / not this order message. Confirm calls the courier and fulfills the Shopify order.
      </p>
      {w?.connected && manage && (
        <div className="row" style={{ gap: 8, marginBottom: 12 }}>
          <Btn onClick={() => navigate('messaging')}>Open WhatsApp tool</Btn>
          <Btn kind="danger" disabled={!!busy} onClick={disconnect}>Disconnect</Btn>
        </div>
      )}
      {manage && (
        <div style={{ borderTop: '1px solid var(--border)', paddingTop: 16 }}>
          <h3 style={{ margin: '0 0 10px', fontSize: 14 }}>{w?.connected ? 'Replace connection' : 'Connect'}</h3>
          <details style={{ marginBottom: 14 }} open={!w?.connected}>
            <summary className="faint" style={{ cursor: 'pointer' }}>How to connect this number to Meta</summary>
            <ol style={{ paddingLeft: 20, fontSize: 13.5, marginBottom: 6 }}>
              <li>In <strong>Meta Business Suite</strong> open <strong>Accounts → WhatsApp accounts</strong> and add a WhatsApp Business Account if you do not have one.</li>
              <li>Go to <a href="https://developers.facebook.com/apps" target="_blank" rel="noreferrer">developers.facebook.com/apps</a>, create (or open) an app, add the <strong>WhatsApp</strong> product.</li>
              <li>Under WhatsApp → API setup, pick the business number <strong>+20 100 319 6335</strong> (or register it). Copy <strong>Phone number ID</strong> and a permanent <strong>access token</strong> from a system user with <code>whatsapp_business_messaging</code> and <code>whatsapp_business_management</code>.</li>
              <li>In the app’s WhatsApp → Configuration, set the webhook URL to <code>https://admin.ivy-wear.com/api/whatsapp/webhook</code>. The verify token is any secret you invent and paste below. Subscribe to <code>messages</code>.</li>
              <li>Paste the App secret (App settings → Basic) so inbound replies can be checked. Then save here.</li>
            </ol>
          </details>
          <form className="form" onSubmit={connect}>
            <Field label="Display number">
              <Input value={f.display_phone} onChange={set('display_phone')} />
            </Field>
            <Field label="Phone number ID" hint="From WhatsApp → API setup, not the digits of the number.">
              <Input required value={f.phone_number_id} onChange={set('phone_number_id')} />
            </Field>
            <Field label="WhatsApp account ID (optional)">
              <Input value={f.waba_id} onChange={set('waba_id')} />
            </Field>
            <Field label="Access token">
              <Input type="password" autoComplete="new-password" required value={f.access_token} onChange={set('access_token')} />
            </Field>
            <Field label="Webhook verify token" hint="Invent a long string. Meta will send it back when it checks the webhook.">
              <Input required value={f.verify_token} onChange={set('verify_token')} />
            </Field>
            <Field label="App secret" hint="Used to check that inbound webhooks are really from Meta.">
              <Input type="password" autoComplete="new-password" value={f.app_secret} onChange={set('app_secret')} />
            </Field>
            <div className="row end">
              <Btn kind="primary" type="submit" disabled={!!busy}>{busy === 'connect' ? 'Connecting…' : 'Connect'}</Btn>
            </div>
          </form>
        </div>
      )}
    </Card>
  );
}

function CourierApiCard({ c, onChanged }) {
  const { can } = useSession();
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState('');
  const [f, setF] = useState({ url: '', method: 'POST', auth_header: 'Authorization', auth_token: '' });
  const set = setField(setF);
  const manage = can('integrations:manage');

  async function connect(e) {
    e.preventDefault();
    setBusy('connect');
    try {
      await put('/integrations/courier_api', f);
      toast('Courier API saved');
      setF((x) => ({ ...x, auth_token: '' }));
      onChanged();
    } catch (err) { toast(err.message, 'bad'); } finally { setBusy(''); }
  }

  async function disconnect() {
    if (!(await confirm('Remove the courier API? Confirmed orders will still fulfill in Shopify.', { confirmLabel: 'Disconnect' }))) return;
    setBusy('disconnect');
    try {
      await put('/integrations/courier_api', { disconnect: true });
      toast('Courier API disconnected');
      onChanged();
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(''); }
  }

  return (
    <Card title="Courier API" actions={<Badge tone={c?.connected ? 'good' : ''}>{c?.connected ? 'Connected' : 'Not connected'}</Badge>}>
      <p style={{ margin: '0 0 12px', fontSize: 13.5 }}>
        Called automatically when a customer taps Confirm. We POST JSON (order name, phone, city, items, total).
        {c?.url ? ` Current URL: ${c.url}` : ' Not set yet — Shopify fulfill still runs.'}
      </p>
      {c?.connected && manage && <Btn kind="danger" disabled={!!busy} onClick={disconnect} style={{ marginBottom: 12 }}>Disconnect</Btn>}
      {manage && (
        <form className="form" onSubmit={connect}>
          <Field label="HTTPS endpoint">
            <Input required placeholder="https://api.courier.example/shipments" value={f.url} onChange={set('url')} />
          </Field>
          <Field label="Method">
            <Select value={f.method} onChange={set('method')} options={['POST', 'PUT']} />
          </Field>
          <Field label="Auth header" hint="Usually Authorization.">
            <Input value={f.auth_header} onChange={set('auth_header')} />
          </Field>
          <Field label="Auth token">
            <Input type="password" autoComplete="new-password" value={f.auth_token} onChange={set('auth_token')} />
          </Field>
          <div className="row end">
            <Btn kind="primary" type="submit" disabled={!!busy}>{busy === 'connect' ? 'Saving…' : 'Save courier'}</Btn>
          </div>
        </form>
      )}
    </Card>
  );
}

function SampleCard({ loaded, onChanged }) {
  const { can } = useSession();
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);

  async function toggle() {
    if (loaded && !(await confirm('Remove the sample data? Only the sample records are removed.', { confirmLabel: 'Remove' }))) return;
    setBusy(true);
    try {
      await post('/sample', { action: loaded ? 'clear' : 'load' });
      toast(loaded ? 'Sample data removed' : 'Sample data loaded');
      onChanged();
    } catch (e) {
      toast(e.message, 'bad');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Sample data">
      <p style={{ marginTop: 0, color: 'var(--text-2)' }}>
        Adds example orders and products so you can explore the dashboard before Shopify is connected. Remove it before you rely on the numbers.
      </p>
      {loaded && <Badge tone="warn">Sample data is loaded</Badge>}
      {can('settings:manage') ? (
        <div className="row" style={{ marginTop: 12 }}>
          <Btn disabled={busy} onClick={toggle}>{loaded ? 'Remove sample data' : 'Load sample data'}</Btn>
        </div>
      ) : (
        <p className="faint" style={{ margin: '12px 0 0' }}>Ask an owner to change this.</p>
      )}
    </Card>
  );
}

// ---------------- Backup (owners) ----------------
function BackupTab() {
  const { data, error, loading, reload } = useApi('/backup/status');
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  // The download starts in the browser; refresh the status shortly after so "last backup" updates.
  const afterDownload = () => { clearTimeout(timer.current); timer.current = setTimeout(reload, 1500); };
  const rows = data ? [
    { key: 'transactions', label: 'Transactions', value: data.counts?.transactions },
    { key: 'orders', label: 'Orders', value: data.counts?.orders },
    { key: 'products', label: 'Products', value: data.counts?.products },
    { key: 'users', label: 'Users', value: data.counts?.users },
    { key: 'attachments', label: 'Receipts and attachments', value: data.counts?.attachments },
    { key: 'files', label: 'Stored files', value: data.files },
  ] : [];

  return (
    <div className="grid g2">
      <Card title="Download a backup" sub="Keep a copy outside this dashboard">
        <ErrorBox error={error} onRetry={reload} />
        {loading && !data && <Loading rows={4} />}
        {data && (
          <div className="form">
            <p className="muted" style={{ margin: 0 }}>The backup has every record and receipt, except login sessions. It also holds login data (password hashes and two-factor keys), so treat the file like a password and keep it somewhere private. Connected Shopify and Meta keys stay encrypted and only work on this same installation; after restoring somewhere else, reconnect them in Integrations.</p>
            {data.receipts_in_file === false && (
              <p className="muted" style={{ margin: 0 }}><strong>Receipt files are not inside this download.</strong> They stay in the dashboard's private file store, and the backup lists their names. For one file that also holds every receipt, make the backup from your computer (see the README, "Backups").</p>
            )}
            <p style={{ margin: 0 }}>Last backup: <strong>{data.last_backup_at ? fmtTime(data.last_backup_at) : 'Never'}</strong></p>
            <Table
              rows={rows}
              rowKey={(r) => r.key}
              empty="Nothing to back up yet"
              columns={[
                { key: 'label', label: 'In the database', nosort: true },
                { key: 'value', label: 'Count', align: 'r', nosort: true, render: (r) => num(r.value) },
              ]}
            />
            <div className="row end">
              <a className="btn primary" href="/api/backup" download onClick={afterDownload}><Icon name="download" />Download backup</a>
            </div>
          </div>
        )}
      </Card>
      <Card title="Restore a backup" sub="Replaces all current data">
        <RestoreForm hosted={!!data?.hosted} />
      </Card>
    </div>
  );
}

// The host accepts at most 4.5 MB per request; bigger backups are restored from a computer.
const HOSTED_RESTORE_MAX = 4 * 1024 * 1024;

function RestoreForm({ hosted = false }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [file, setFile] = useState(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null); // restore result
  const tooBig = hosted && file && file.size > HOSTED_RESTORE_MAX;
  const ready = !!file && !tooBig && typed === 'RESTORE' && !busy;

  async function restore(e) {
    e.preventDefault();
    if (!ready) return;
    if (!(await confirm('This replaces ALL current data with the backup. Continue?', { confirmLabel: 'Restore backup' }))) return;
    const fd = new FormData();
    fd.append('confirm', typed);
    fd.append('file', file);
    setBusy(true);
    try {
      const r = await api('/backup/restore', { method: 'POST', form: fd });
      setDone(r);
      // The session is gone after a restore, so everyone signs in again.
      setTimeout(() => window.location.reload(), 2000);
    } catch (err) {
      toast(err.message, 'bad');
      setBusy(false);
    }
  }

  const records = done ? Object.values(done.tables || {}).reduce((s, n) => s + n, 0) : 0;

  return (
    <form className="form" onSubmit={restore}>
      <p className="muted" style={{ margin: 0 }}>Choose a backup file, type RESTORE, then restore. Everyone is signed out afterwards.</p>
      <Field label="Backup file" hint="A .json file from Download backup.">
        <Input type="file" accept=".json,application/json" onChange={(e) => setFile(e.target.files?.[0] || null)} />
      </Field>
      {tooBig && (
        <p role="alert" style={{ margin: 0 }}><strong>This file is {(file.size / 1048576).toFixed(1)} MB, too big to restore through the website (4 MB at most).</strong> Restore it from your computer instead (see the README, "Backups").</p>
      )}
      <Field label="Type RESTORE to confirm">
        <Input autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
      </Field>
      {done && <Banner tone="good" icon="check">{`Restored ${num(records)} records and ${num(done.files)} files. You will be signed out now. The page reloads in a moment; sign in again to continue.`}</Banner>}
      <div className="row end">
        <Btn kind="danger" type="submit" disabled={!ready || !!done}>{busy ? 'Restoring…' : 'Restore backup'}</Btn>
      </div>
    </form>
  );
}

// ---------------- Activity ----------------
function ActivityTab() {
  const [range, setRange] = usePref('audit-range', { preset: '7d' });
  const r = resolveRange(range);
  const { data, error, loading, reload } = useApi(`/audit${qs(r)}`);
  const rows = (data?.log || []).map((x, i) => ({ ...x, _k: i }));
  return (
    <>
      <PageActions><RangePicker value={range} onChange={setRange} /></PageActions>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Card><Loading rows={6} /></Card>}
      {data && (
        <Card title="Activity" sub="Latest 500 actions">
          <Table
            rows={rows}
            rowKey={(x) => x._k}
            empty="Nothing recorded in this period"
            columns={[
              { key: 'at', label: 'When', render: (x) => fmtTime(x.at) },
              { key: 'user_name', label: 'Who', render: (x) => x.user_name || 'System' },
              { key: 'action', label: 'Action' },
              { key: 'entity', label: 'What', render: (x) => `${x.entity}${x.entity_id ? ` #${x.entity_id}` : ''}` },
              { key: 'data', label: 'Details', nosort: true, render: (x) => <span className="faint">{preview(x.data, `${x.entity}.${x.action}`)}</span> },
            ]}
          />
        </Card>
      )}
    </>
  );
}
