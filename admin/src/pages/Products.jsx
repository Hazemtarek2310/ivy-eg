import { useCallback, useState } from 'react';
import { useApi, money, num, pct, fmtDate, fmtTime, today, addDays, toEgp, qs, navigate, notifyChanged, post, put, patch, del } from '../lib.js';
import { Card, Stat, Btn, Badge, Banner, Empty, Loading, ErrorBox, Field, Input, MoneyInput, Select, Textarea, Seg, Modal, Table, Tabs, RangePicker, resolveRange, PageActions, useToast, useConfirm, useSession } from '../ui.jsx';
import { HBars } from '../charts.jsx';

const COST_PARTS = [
  { key: 'garment', label: 'Garment' },
  { key: 'printing', label: 'Printing / embroidery' },
  { key: 'label', label: 'Label & tags' },
  { key: 'packaging', label: 'Packaging' },
  { key: 'other', label: 'Other' },
];
const PART_LABEL = Object.fromEntries(COST_PARTS.map((p) => [p.key, p.label]));
const BATCH_STATUS = [
  { value: 'ordered', label: 'Ordered' },
  { value: 'in_production', label: 'In production' },
  { value: 'received', label: 'Received' },
  { value: 'cancelled', label: 'Cancelled' },
];
const BATCH_TONE = { ordered: '', in_production: 'info', received: 'good', cancelled: '' };
const BATCH_LABEL = Object.fromEntries(BATCH_STATUS.map((s) => [s.value, s.label]));

/** EGP text from an input ("1,250.50") to a number of EGP. Blank or invalid counts as 0. */
const parseEgp = (x) => {
  const n = Number(String(x ?? '').replace(/[,\s]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const partsText = (b) => (b ? Object.entries(b).map(([k, val]) => `${PART_LABEL[k] || k} ${money(val)}`).join(' · ') : '—');

export default function Products({ sub }) {
  const tab = ['restock', 'packs', 'supplies', 'production'].includes(sub) ? sub : 'products';
  return (
    <>
      <Tabs
        value={tab}
        onChange={(v) => navigate('products', v === 'products' ? '' : v)}
        tabs={[
          { value: 'products', label: 'Products' },
          { value: 'restock', label: 'Restock' },
          { value: 'packs', label: 'Packs' },
          { value: 'supplies', label: 'Supplies' },
          { value: 'production', label: 'Production' },
        ]}
      />
      {tab === 'restock' && <Restock />}
      {tab === 'packs' && <Packs />}
      {tab === 'supplies' && <Supplies />}
      {tab === 'production' && <Production />}
      {tab === 'products' && <ProductsTab />}
    </>
  );
}

// ---------------- Products & stock ----------------

function ProductsTab() {
  const { can } = useSession();
  const { data, error, loading, reload } = useApi('/products');
  const missing = useApi(can('costs:read') ? '/products/missing-costs' : null);
  const [openId, setOpenId] = useState(null);
  const [onlyNoCost, setOnlyNoCost] = useState(false);
  const closeProduct = useCallback(() => setOpenId(null), []);
  const showCost = can('costs:read');
  const reloadAll = () => { reload(); missing.reload(); };
  const missingCosts = missing.data?.products || [];

  const products = data?.products || [];
  const openProduct = openId ? products.find((p) => p.id === openId) : null;
  const active = products.filter((p) => p.status === 'active').length;
  const unitsInStock = products.reduce((s, p) => s + (p.stock || 0), 0);
  const stockValue = products.reduce((s, p) => s + (p.stock_value || 0), 0);
  const noCost = products.filter((p) => p.unit_cost == null).length;
  const rows = onlyNoCost && showCost ? products.filter((p) => p.unit_cost == null) : products;

  const columns = [
    { key: 'title', label: 'Product', render: (p) => (
      <span className="row" style={{ gap: 10 }}>
        {p.image && <img src={p.image} alt="" width={36} height={36} loading="lazy" style={{ width: 36, height: 36, objectFit: 'cover', borderRadius: 6, flex: '0 0 36px' }} />}
        <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <span>{p.title}</span>
          {p.source === 'sample' && <Badge tone="info">sample</Badge>}
        </span>
      </span>
    ) },
    { key: 'price', label: 'Price', align: 'r', render: (p) => money(p.price) },
    ...(showCost ? [
      { key: 'unit_cost', label: 'Cost', align: 'r', render: (p) => (
        p.unit_cost == null
          ? <Btn size="sm" onClick={(e) => { e.stopPropagation(); setOpenId(p.id); }}>Add cost</Btn>
          : money(p.unit_cost)
      ) },
      { key: 'margin', label: 'Margin', align: 'r', render: (p) => <span className={p.margin != null && p.margin < 0.3 ? 'bad' : ''}>{pct(p.margin, 0)}</span> },
    ] : []),
    { key: 'stock', label: 'Stock', align: 'r', sort: (p) => p.stock ?? -1e9, render: (p) => (p.pack
      ? <span className="faint" title="A pack has no stock of its own: it is made from the single designs inside, so their stock is what counts.">From designs</span>
      : num(p.stock)) },
    { key: 'units_30d', label: 'Sold (30 days)', align: 'r', render: (p) => num(p.units_30d) },
    { key: 'days_of_stock', label: 'Days of stock left', align: 'r', render: (p) => (
      p.days_of_stock == null ? '—' : p.days_of_stock < 14 ? <Badge tone="warn">{num(p.days_of_stock)}</Badge> : num(p.days_of_stock)
    ) },
    ...(showCost ? [{ key: 'stock_value', label: 'Stock value', align: 'r', render: (p) => money(p.stock_value) }] : []),
  ];

  return (
    <>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <div className="grid g4">{[0, 1, 2, 3].map((i) => <div key={i} className="card"><Loading rows={2} /></div>)}</div>}

      {data && products.length === 0 && <EmptyProducts onAdded={reload} />}

      {data && products.length > 0 && (
        <>
          <div className={`grid ${showCost ? 'g4' : 'g2'}`}>
            <Stat label="Active products" value={num(active)} />
            <Stat label="Units in stock" value={num(unitsInStock)} />
            {showCost && <Stat label="Stock value" value={money(stockValue)} title="Units in stock times their current unit cost" />}
            {showCost && (
              <Stat
                label="Products without a cost"
                value={num(noCost)}
                foot={noCost > 0 ? <button type="button" className="btn ghost sm" onClick={() => setOnlyNoCost((v) => !v)} aria-pressed={onlyNoCost}>{onlyNoCost ? 'Show all' : 'Show them'}</button> : null}
                title="Profit for these products is overstated until a cost is set"
              />
            )}
          </div>

          {showCost && missingCosts.length > 0 && (
            <Banner tone="warn">
              <strong>{`${num(missingCosts.length)} ${missingCosts.length === 1 ? 'product has' : 'products have'} sales or gifts but no cost`}</strong>
              <span className="faint"> In the last 365 days. Profit for {missingCosts.length === 1 ? 'this product is' : 'these products is'} overstated until a cost is set.</span>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                {missingCosts.map((m) => (
                  <Btn key={m.product_id} size="sm" onClick={() => setOpenId(m.product_id)}>
                    {`${m.title}: sold ${num(m.units_sold)}, gifted ${num(m.units_gifted)}`}
                  </Btn>
                ))}
              </div>
            </Banner>
          )}

          <Card title={onlyNoCost && showCost ? 'Products without a cost' : 'Products'} sub={`${num(rows.length)} shown`}>
            <Table columns={columns} rows={rows} onRowClick={(p) => setOpenId(p.id)} empty="No products without a cost" />
          </Card>
          {showCost && <ShopifyCosts onImported={reloadAll} />}
        </>
      )}

      {openProduct && <ProductModal key={openProduct.id} product={openProduct} onClose={closeProduct} onChanged={reloadAll} />}
    </>
  );
}

function EmptyProducts({ onAdded }) {
  const { can } = useSession();
  return (
    <>
      <Card>
        <Empty
          title="No products yet"
          action={can('integrations:manage') ? <Btn kind="primary" onClick={() => navigate('settings', 'integrations')}>Connect Shopify</Btn> : null}
        >
          Products come from your Shopify store. Connect Shopify, or add a product by hand below.
        </Empty>
      </Card>
      {can('products:write') && <AddProduct onAdded={onAdded} />}
    </>
  );
}

function AddProduct({ onAdded }) {
  const toast = useToast();
  const [f, setF] = useState({ title: '', price: '', stock: '' });
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await post('/products', { title: f.title.trim(), price: f.price, inventory: f.stock === '' ? undefined : Number(f.stock) });
      toast('Product added');
      setF({ title: '', price: '', stock: '' });
      notifyChanged();
      onAdded();
    } catch (err) { toast(err.message, 'bad'); }
    finally { setSaving(false); }
  };

  return (
    <Card title="Add a product manually" sub="For products you do not sell through Shopify">
      <form className="form cols2" onSubmit={submit}>
        <Field label="Product name" full>
          <Input required maxLength={200} value={f.title} onChange={set('title')} />
        </Field>
        <Field label="Price (EGP)">
          <MoneyInput value={f.price} onChange={set('price')} />
        </Field>
        <Field label="Stock">
          <Input type="number" min="0" step="1" value={f.stock} onChange={set('stock')} />
        </Field>
        <div className="full row end">
          <Btn kind="primary" type="submit" disabled={saving || !f.title.trim()}>{saving ? 'Adding…' : 'Add product'}</Btn>
        </div>
      </form>
    </Card>
  );
}

/** Product drawer. `product` is the latest row from the list, so a reload refreshes it. */
function ProductModal({ product: p, onClose, onChanged }) {
  const { can } = useSession();
  const toast = useToast();
  const confirm = useConfirm();
  const showCost = can('costs:read');
  const history = p.cost_history || [];
  const hasShopifyVariant = p.variants.some((v) => v.source === 'shopify');

  const removeCost = async (row) => {
    if (!(await confirm('Delete this cost? Profit for orders that use it will fall back to the earlier cost, if there is one.'))) return;
    try {
      await del(`/product-costs/${encodeURIComponent(row.id)}`);
      toast('Cost deleted');
      notifyChanged();
      onChanged();
    } catch (e) { toast(e.message, 'bad'); }
  };

  return (
    <Modal title={p.title} onClose={onClose} wide>
      <p className="faint" style={{ marginTop: 0 }}>
        {p.source === 'shopify' ? 'From Shopify' : 'Added by hand'} · Price {money(p.price)}
      </p>

      <Card title="Variants">
        <Table
          columns={[
            { key: 'title', label: 'Variant', render: (v) => v.title || '—' },
            { key: 'sku', label: 'SKU', render: (v) => v.sku || '—' },
            { key: 'price', label: 'Price', align: 'r', render: (v) => money(v.price) },
            { key: 'inventory', label: 'Stock', align: 'r', render: (v) => (
              p.pack ? <span className="faint" title={`Shopify shows ${v.shopify_inventory ?? '—'} for this pack; the real stock is the single designs inside, so it is not counted`}>From designs</span>
                : v.source !== 'shopify' && can('products:write')
                ? <VariantStock variant={v} onSaved={onChanged} />
                : num(v.inventory)
            ) },
          ]}
          rows={p.variants}
          empty="No variants"
        />
        {hasShopifyVariant && <p className="faint" style={{ fontSize: 12.5, marginBottom: 0 }}>Stock syncs from Shopify.</p>}
      </Card>

      {showCost && (
        <>
          <Card title="Cost history" sub="Unit cost, from the date it applies">
            <Table
              rowKey={(r) => r.id}
              empty="No cost set yet"
              columns={[
                { key: 'effective_from', label: 'From', render: (r) => fmtDate(r.effective_from) },
                { key: 'unit_cost', label: 'Unit cost', align: 'r', render: (r) => money(r.unit_cost) },
                { key: 'breakdown', label: 'Parts', nosort: true, render: (r) => partsText(r.breakdown) },
                ...(can('costs:write') ? [{ key: 'actions', label: '', nosort: true, render: (r) => <Btn icon="trash" aria-label="Delete cost" onClick={() => removeCost(r)} /> }] : []),
              ]}
              rows={[...history].reverse()}
            />
          </Card>
          {can('costs:write') && <CostForm product={p} onSaved={onChanged} />}
        </>
      )}
    </Modal>
  );
}

function VariantStock({ variant: v, onSaved }) {
  const toast = useToast();
  const [val, setVal] = useState(v.inventory ?? '');
  const [saving, setSaving] = useState(false);
  const changed = String(val) !== String(v.inventory ?? '');

  const submit = async (e) => {
    e.preventDefault();
    if (!changed || val === '') return;
    setSaving(true);
    try {
      await patch(`/variants/${encodeURIComponent(v.id)}`, { inventory: Number(val) });
      toast('Stock saved');
      onSaved();
    } catch (err) { toast(err.message, 'bad'); }
    finally { setSaving(false); }
  };

  return (
    <form className="row" style={{ gap: 6, justifyContent: 'flex-end' }} onSubmit={submit}>
      <label>
        <span className="sr-only">Stock for {v.title}</span>
        <input className="input sm num" type="number" min="0" step="1" value={val} onChange={(e) => setVal(e.target.value)} style={{ width: 90 }} />
      </label>
      {changed && <Btn size="sm" type="submit" disabled={saving}>Save</Btn>}
    </form>
  );
}

function CostForm({ product: p, onSaved }) {
  const toast = useToast();
  const [from, setFrom] = useState(() => today());
  const [parts, setParts] = useState(() => Object.fromEntries(COST_PARTS.map((x) => [x.key, ''])));
  const [saving, setSaving] = useState(false);
  const total = COST_PARTS.reduce((s, x) => s + parseEgp(parts[x.key]), 0);
  const isPack = /pack/i.test(p.title);

  const submit = async (e) => {
    e.preventDefault();
    if (total <= 0) { toast('Enter at least one cost', 'bad'); return; }
    setSaving(true);
    try {
      const breakdown = Object.fromEntries(COST_PARTS.map((x) => [x.key, parts[x.key].trim()]).filter(([, val]) => val !== ''));
      await post(`/products/${encodeURIComponent(p.id)}/costs`, { effective_from: from, breakdown });
      toast('Cost saved');
      setParts(Object.fromEntries(COST_PARTS.map((x) => [x.key, ''])));
      notifyChanged();
      onSaved();
    } catch (err) { toast(err.message, 'bad'); }
    finally { setSaving(false); }
  };

  return (
    <Card title="Set cost" sub="Per item">
      <form className="form cols2" onSubmit={submit}>
        <Field label="Effective from" hint={(p.cost_history || []).length ? 'Orders before this date keep the old cost' : 'The first cost also counts for all earlier orders'}>
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} required />
        </Field>
        {isPack && <p className="faint full" style={{ margin: 0, fontSize: 12.5 }}>For packs, enter the total cost of all items in the pack.</p>}
        {COST_PARTS.map((x) => (
          <Field key={x.key} label={x.label}>
            <MoneyInput value={parts[x.key]} onChange={(e) => setParts((s) => ({ ...s, [x.key]: e.target.value }))} />
          </Field>
        ))}
        <p className="full" style={{ margin: 0 }}>Total per item: <strong className="num">{money(Math.round(total * 100))}</strong></p>
        <div className="full row end">
          <Btn kind="primary" type="submit" disabled={saving || total <= 0}>{saving ? 'Saving…' : 'Set cost'}</Btn>
        </div>
      </form>
    </Card>
  );
}

// ---------------- Restock planner ----------------

const RESTOCK_STATUS = {
  out: ['bad', 'Sold out'],
  urgent: ['bad', 'Reorder now'],
  soon: ['warn', 'Reorder soon'],
  ok: ['good', 'OK'],
  idle: ['', 'No sales'],
  out_idle: ['', 'Sold out, no sales'],
};
const dec = (x) => (x == null ? '—' : new Intl.NumberFormat('en-EG', { maximumFractionDigits: 1 }).format(x));
const sizeName = (s) => s.size || s.title;
const isWhole = (x, min, max) => /^\d+$/.test(String(x).trim()) && Number(x) >= min && Number(x) <= max;

function Restock() {
  const { can } = useSession();
  const toast = useToast();
  const [applied, setApplied] = useState(null); // null = the saved defaults
  const [fields, setFields] = useState(null); // null = show the values the server used
  const { data, error, loading, reload } = useApi(`/restock${applied ? qs(applied) : ''}`);
  const f = fields ?? { lead: String(data?.lead ?? ''), cover: String(data?.cover ?? '') };
  const set = (k) => (e) => setFields({ ...f, [k]: e.target.value });

  const apply = (e) => {
    e.preventDefault();
    if (!isWhole(f.lead, 0, 365) || !isWhole(f.cover, 1, 365)) { toast('Lead time must be 0 to 365 days and cover 1 to 365 days', 'bad'); return; }
    setApplied({ lead: Number(f.lead), cover: Number(f.cover) });
  };

  const products = data?.products || [];
  const summary = data?.summary || { urgent: 0, suggest_units: 0 };

  return (
    <>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <div className="grid g3">{[0, 1, 2].map((i) => <div key={i} className="card"><Loading rows={2} /></div>)}</div>}

      {data && (
        <>
          <div className="grid g3">
            <Stat label="Products needing action now" value={num(summary.urgent)} title="Products that run out before a new batch could arrive" />
            <Stat label="Units to order" value={num(summary.suggest_units)} foot="Suggested, after stock and batches on the way" />
            <section className="card stat">
              <span className="label">Assumptions</span>
              <span className="foot">Lead time {data.lead} days · cover {data.cover} days</span>
              <form className="row" onSubmit={apply} style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                <Field label="Lead time (days)">
                  <Input type="number" min="0" max="365" step="1" value={f.lead} onChange={set('lead')} style={{ width: 110 }} />
                </Field>
                <Field label="Cover (days)">
                  <Input type="number" min="1" max="365" step="1" value={f.cover} onChange={set('cover')} style={{ width: 110 }} />
                </Field>
                <Btn type="submit" size="sm">Apply</Btn>
              </form>
              <span className="faint" style={{ fontSize: 12.5 }}>Not saved. Change the defaults in Settings → General.</span>
            </section>
          </div>
          <p className="faint" style={{ fontSize: 13, margin: 0 }}>Sales speed includes pieces sold inside packs ("Sold in packs"). Stock is Shopify's number, which may be too high by those pieces; see <a href="#/products/packs">Packs</a>.</p>

          {products.length === 0 ? (
            <Card>
              <Empty title="No products have stock tracked yet" action={<Btn kind="primary" onClick={() => navigate('products')}>Go to Products</Btn>}>
                Restock suggestions need stock per size. Set the stock of each size on the Products tab.
              </Empty>
            </Card>
          ) : products.map((p) => (
            <RestockCard key={p.product_id} p={p} lead={data.lead} windowDays={data.window} onDone={() => { reload(); notifyChanged(); }} />
          ))}
        </>
      )}
    </>
  );
}

function RestockCard({ p, lead, windowDays, onDone }) {
  const { can } = useSession();
  const [creating, setCreating] = useState(false);
  const [tone, text] = RESTOCK_STATUS[p.worst] || ['', p.worst];
  const mix = p.sizes.filter((s) => s.mix != null).map((s) => `${sizeName(s)} ${Math.round(s.mix * 100)}%`).join(' · ');

  return (
    <Card title={p.title} actions={<Badge tone={tone}>{text}</Badge>} sub={`${num(p.stock)} in stock · ${num(p.units)} sold in ${windowDays} days`}>
      <Table
        rowKey={(s) => s.variant_id}
        rows={p.sizes}
        columns={[
          { key: 'size', label: 'Size', render: (s) => sizeName(s) },
          { key: 'stock', label: 'In stock', align: 'r', render: (s) => num(s.stock) },
          { key: 'units', label: `Sold (${windowDays} days)`, align: 'r', render: (s) => num(s.units) },
          { key: 'velocity', label: 'Per day', align: 'r', render: (s) => dec(s.velocity) },
          { key: 'days_left', label: 'Days left', align: 'r', render: (s) => (s.days_left == null ? '—' : num(s.days_left)) },
          { key: 'in_packs', label: 'Sold in packs', align: 'r', render: (s) => num(s.in_packs || 0) },
          { key: 'incoming', label: 'Incoming', align: 'r', render: (s) => num(s.incoming) },
          { key: 'suggest', label: 'Suggested', align: 'r', render: (s) => <strong className="num">{num(s.suggest)}</strong> },
          { key: 'status', label: 'Status', nosort: true, render: (s) => {
            const [t, label] = RESTOCK_STATUS[s.status] || ['', s.status];
            return <Badge tone={t}>{label}</Badge>;
          } },
        ]}
      />
      {p.incoming_unsplit > 0 && (
        <p className="faint" style={{ fontSize: 12.5, margin: '10px 0 0' }}>
          {num(p.incoming_unsplit)} units are on the way without sizes. The suggested total already counts them, but the per-size numbers do not.
        </p>
      )}
      {mix && <p className="faint" style={{ fontSize: 12.5, margin: '6px 0 0' }}>Suggested split for a new batch: {mix}</p>}
      <div className="row between" style={{ flexWrap: 'wrap', gap: 8, marginTop: 14 }}>
        <p style={{ margin: 0 }}>Suggested to order: <strong className="num">{num(p.suggest_total)}</strong> units</p>
        {can('products:write') && (
          <Btn kind="primary" disabled={!p.suggest_total} onClick={() => setCreating(true)}>Create batch from suggestion</Btn>
        )}
      </div>
      {creating && <CreateBatch p={p} lead={lead} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); onDone(); }} />}
    </Card>
  );
}

function CreateBatch({ p, lead, onClose, onSaved }) {
  const toast = useToast();
  const [sizes, setSizes] = useState(() => Object.fromEntries(p.sizes.map((s) => [s.variant_id, String(s.suggest)])));
  const [f, setF] = useState({ supplier: '', unit_cost: '', expected_at: addDays(today(), lead) });
  const [saving, setSaving] = useState(false);
  const items = p.sizes.map((s) => ({ variant_id: s.variant_id, quantity: Number(sizes[s.variant_id]) || 0 })).filter((x) => x.quantity > 0);
  const total = items.reduce((s, x) => s + x.quantity, 0);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const ready = !saving && items.length > 0 && f.supplier.trim() && f.unit_cost.trim();

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await post('/batches', {
        supplier: f.supplier.trim(),
        product_id: p.product_id,
        unit_cost: f.unit_cost.trim(),
        ordered_at: today(),
        expected_at: f.expected_at || undefined,
        status: 'ordered',
        items,
      });
      toast('Batch created');
      onSaved();
    } catch (err) { toast(err.message, 'bad'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      title={`Batch for ${p.title}`}
      onClose={onClose}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" type="submit" form="restock-batch-form" disabled={!ready}>{saving ? 'Saving…' : 'Save batch'}</Btn></>}
    >
      <form id="restock-batch-form" className="form cols2" onSubmit={submit}>
        <Field label="Supplier" full>
          <Input required maxLength={120} value={f.supplier} onChange={set('supplier')} />
        </Field>
        <Field label="Unit cost (EGP)" hint="What you pay the factory for one item.">
          <MoneyInput required value={f.unit_cost} onChange={set('unit_cost')} />
        </Field>
        <Field label="Expected by" hint={`Lead time of ${lead} days from today`}>
          <Input type="date" value={f.expected_at} onChange={set('expected_at')} />
        </Field>
        <p className="full" style={{ margin: 0 }}>Units per size. The suggested numbers are filled in; change any of them.</p>
        {p.sizes.map((s) => (
          <Field key={s.variant_id} label={sizeName(s)} hint={`${num(s.stock)} in stock now`}>
            <Input type="number" min="0" step="1" value={sizes[s.variant_id] ?? ''} onChange={(e) => setSizes((x) => ({ ...x, [s.variant_id]: e.target.value }))} />
          </Field>
        ))}
        <p className="full" style={{ margin: 0 }}>Total: <strong className="num">{num(total)}</strong> units</p>
      </form>
    </Modal>
  );
}

// ---------------- Costs from Shopify ----------------

function ShopifyCosts({ onImported }) {
  const { can } = useSession();
  const { data, error, reload } = useApi('/products/shopify-costs');
  const [importing, setImporting] = useState(false);
  const rows = data?.products || [];

  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!rows.length) return null;

  return (
    <Card
      title="Costs from Shopify"
      sub="Cost per item in Shopify"
      actions={can('costs:write') ? <Btn onClick={() => setImporting(true)}>Import from Shopify</Btn> : null}
    >
      <Table
        rowKey={(r) => r.product_id}
        rows={rows}
        columns={[
          { key: 'title', label: 'Product', render: (r) => r.title },
          { key: 'shopify_cost', label: 'Shopify cost per item', align: 'r', render: (r) => money(r.shopify_cost) },
          { key: 'current_cost', label: 'Cost here', align: 'r', render: (r) => money(r.current_cost) },
          { key: 'check', label: 'Check', nosort: true, render: (r) => (
            <span className="row" style={{ gap: 6 }}>
              {r.differs && <Badge tone="warn">Different</Badge>}
              {r.varies && <span className="faint">Varies by size</span>}
              {!r.differs && !r.varies && <span className="faint">Same</span>}
            </span>
          ) },
        ]}
      />
      <p className="faint" style={{ fontSize: 12.5, margin: '10px 0 0' }}>
        "Cost here" is the cost set in this dashboard. Importing adds Shopify's cost as a new cost from the date you choose.
      </p>
      {importing && (
        <ImportShopifyCosts
          rows={rows}
          onClose={() => setImporting(false)}
          onDone={() => { setImporting(false); reload(); onImported(); }}
        />
      )}
    </Card>
  );
}

function ImportShopifyCosts({ rows, onClose, onDone }) {
  const toast = useToast();
  const [from, setFrom] = useState(() => today());
  const [picked, setPicked] = useState(() => new Set(rows.filter((r) => r.current_cost == null || r.differs).map((r) => r.product_id)));
  const [saving, setSaving] = useState(false);
  const toggle = (id) => setPicked((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await post('/products/import-shopify-costs', { effective_from: from, product_ids: [...picked] });
      toast(`Imported ${num(res.imported)} ${res.imported === 1 ? 'cost' : 'costs'}`);
      notifyChanged();
      onDone();
    } catch (err) { toast(err.message, 'bad'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      title="Import costs from Shopify"
      onClose={onClose}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" type="submit" form="import-costs-form" disabled={saving || !from || picked.size === 0}>{saving ? 'Importing…' : `Import ${num(picked.size)}`}</Btn></>}
    >
      <form id="import-costs-form" className="form" onSubmit={submit}>
        <Field label="Apply from" hint="Orders from this date use the imported cost. Earlier orders keep the old one.">
          <Input type="date" required value={from} onChange={(e) => setFrom(e.target.value)} style={{ maxWidth: 220 }} />
        </Field>
        <div role="group" aria-label="Products to import" className="form">
          {rows.map((r) => (
            <Field key={r.product_id} label={r.title} hint={`Shopify ${money(r.shopify_cost)} · here ${money(r.current_cost)}`}>
              <input type="checkbox" checked={picked.has(r.product_id)} onChange={() => toggle(r.product_id)} style={{ width: 'auto' }} />
            </Field>
          ))}
        </div>
      </form>
    </Modal>
  );
}

// ---------------- Packs ----------------

const PACK_KIND = { byo: 'Build your own', fixed: 'Fixed pack' };
let rowSeq = 0;
const newRow = (product = '', quantity = '1') => ({ k: ++rowSeq, product, quantity });
const sumOf = (rows, key) => rows.reduce((s, x) => s + (x[key] || 0), 0);

function Packs() {
  const { can } = useSession();
  const toast = useToast();
  const confirm = useConfirm();
  const [range, setRange] = useState({ preset: '90d' });
  const { data, error, loading, reload } = useApi(`/packs${qs(resolveRange(range))}`);
  const packs = data?.packs || [];
  const mix = data?.mix || { pieces: 0, packs: 0, by_product: [], by_variant: [], combos: [], unmatched: [] };
  const gap = data?.stock_gap || [];
  const aliases = data?.aliases || [];
  const products = data?.products || [];
  const canWrite = can('products:write');
  const changed = () => { reload(); notifyChanged(); };

  const removeAlias = async (a) => {
    if (!(await confirm(`Remove the match for "${a.text}"?`, { confirmLabel: 'Remove' }))) return;
    try {
      await del(`/packs/aliases?text=${encodeURIComponent(a.text)}`);
      toast('Match removed');
      changed();
    } catch (err) { toast(err.message, 'bad'); }
  };

  return (
    <>
      <PageActions>
        <RangePicker value={range} onChange={setRange} />
      </PageActions>


      <PackStock onChanged={changed} />

      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <div className="grid g4">{[0, 1, 2, 3].map((i) => <div key={i} className="card"><Loading rows={2} /></div>)}</div>}

      {data && (
        <>
          {data.stock_handled_from && <p className="faint" style={{ fontSize: 13, margin: '12px 0 0' }}>Orders from {fmtTime(data.stock_handled_from)} on are corrected in Shopify by the dashboard, so the stock gap below only counts older orders.</p>}
          <div className="grid g4" style={{ marginTop: 16 }}>
            <Stat label="Packs sold" value={num(sumOf(packs, 'packs_sold'))} />
            <Stat label="Pieces inside them" value={num(sumOf(packs, 'pieces_sold'))} />
            <Stat label="Unmatched pieces" value={num(sumOf(mix.unmatched, 'units'))} foot={mix.unmatched.length ? `${num(mix.unmatched.length)} unclear ${mix.unmatched.length === 1 ? 'text' : 'texts'}` : null} title="Pieces in the order notes that do not match a size" />
            <Stat label="Boxers to correct by hand" value={num(sumOf(gap, 'units'))} title="Boxers sold inside packs that Shopify still counts as in stock: build-your-own packs from before the pack stock helper started, and ready-made packs. Build-your-own packs after that are taken off automatically." />
          </div>

          {packs.length === 0 ? (
            <Card>
              <Empty title="No packs sold in this period">Packs show here once customers order them.</Empty>
            </Card>
          ) : packs.map((p) => <PackCard key={p.id} pack={p} products={products} onChanged={changed} />)}

          <Card title="Most picked inside packs" sub="Units">
            <HBars
              rows={mix.by_product.map((x) => ({ key: x.key, label: x.title, value: x.units }))}
              format={(v) => `${num(v)} units`}
              empty="No packs in this period"
            />
            <div style={{ marginTop: 16 }}>
              <Table
                rowKey={(x) => x.key}
                rows={mix.by_variant}
                empty="No pieces in packs"
                columns={[
                  { key: 'title', label: 'Product', render: (x) => x.title },
                  { key: 'size', label: 'Size', render: (x) => x.size || x.variant_title || '—' },
                  { key: 'units', label: 'Units', align: 'r', render: (x) => num(x.units) },
                ]}
              />
            </div>
          </Card>

          <Card title="Most common combinations" sub="Build your own packs">
            <Table
              rowKey={(x) => x.key}
              rows={mix.combos}
              empty="No build-your-own packs in this period"
              columns={[
                { key: 'key', label: 'Combination', render: (x) => x.key },
                { key: 'n', label: 'Packs', align: 'r', render: (x) => num(x.n) },
              ]}
            />
          </Card>

          <Card title="Boxers Shopify still counts after they left in packs">
            <p className="faint" style={{ fontSize: 12.5, marginTop: 0 }}>
              {data.stock_helper_from ? `Build-your-own packs ordered from ${fmtTime(data.stock_helper_from)} on are taken off automatically by the IVY pack stock helper, so they are not listed. ` : ''}
              These are the rest: older build-your-own packs and ready-made packs. Count the shelf and correct these sizes in Shopify once.
            </p>
            <Table
              rowKey={(x) => x.variant_id}
              rows={gap}
              empty="No pack pieces to correct"
              columns={[
                { key: 'title', label: 'Product', render: (x) => x.title },
                { key: 'variant_title', label: 'Size', render: (x) => x.variant_title || '—' },
                { key: 'units', label: 'Pieces sold in packs', align: 'r', render: (x) => num(x.units) },
                { key: 'shopify_stock', label: 'Shopify stock', align: 'r', render: (x) => (x.shopify_stock == null ? '—' : num(x.shopify_stock)) },
              ]}
            />
          </Card>

          {mix.unmatched.length > 0 && (
            <Card title="Pieces we couldn't match" sub="Pick the size for each one">
              <p className="faint" style={{ fontSize: 12.5, marginTop: 0 }}>
                These pieces are in the order notes but do not match a size in Shopify. Match each one to its size, so future orders count.
              </p>
              <UnmatchedPieces rows={mix.unmatched} products={products} onChanged={changed} canWrite={canWrite} />
            </Card>
          )}

          {aliases.length > 0 && (
            <Card title="Saved matches" sub="Pieces matched to a size">
              <Table
                rowKey={(a) => a.text}
                rows={aliases}
                columns={[
                  { key: 'text', label: 'Piece text', render: (a) => a.text },
                  { key: 'matched', label: 'Matched to', nosort: true, render: (a) => `${a.product_title} · ${a.variant_title}` },
                  ...(canWrite ? [{ key: 'remove', label: '', nosort: true, render: (a) => (
                    <Btn size="sm" icon="trash" aria-label={`Remove match for ${a.text}`} onClick={() => removeAlias(a)} />
                  ) }] : []),
                ]}
              />
            </Card>
          )}
        </>
      )}
    </>
  );
}

// ---------- Keep Shopify stock right for pieces sold in packs (option 3) ----------
const PS_MODE = [{ value: 'off', label: 'Off' }, { value: 'manual', label: 'Preview and apply by hand' }, { value: 'auto', label: 'Automatic after each sync' }];
const PS_STATUS = { done: ['good', 'Applied'], failed: ['bad', 'Refused'], pending: ['warn', 'Waiting to retry'], check: ['warn', 'Check in Shopify'] };
const PROBLEM_TEXT = { unmatched: 'Piece not matched to a size', no_item: 'Size not found in Shopify yet (sync again)', untracked: 'Shopify does not track stock for this size', refund_check: 'Refunded, but Shopify did not say if it went back to stock: check by hand' };
function PackStock({ onChanged }) {
  const { can } = useSession();
  const toast = useToast();
  const confirm = useConfirm();
  const { data, error, reload } = useApi('/pack-stock');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const manage = can('integrations:manage');
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <div className="card" style={{ marginTop: 16 }}><Loading rows={3} /></div>;
  const st = data.settings;
  const save = async (patchBody, msg) => {
    setBusy(true);
    try { await put('/pack-stock/settings', patchBody); toast(msg || 'Saved'); reload(); onChanged(); } catch (e) { toast(e.message, 'bad'); }
    setBusy(false);
  };
  const setMode = async (mode) => {
    if (mode !== 'off' && st.mode === 'off' && !(await confirm('From now on, the dashboard will take pieces sold in packs off the real products\' stock in Shopify. Orders placed before now are not touched. Turn it on?', { confirmLabel: 'Turn on', tone: 'primary' }))) return;
    const body = { mode };
    if (mode !== 'off' && !st.location_id && data.suggested_location) body.location_id = data.suggested_location;
    save(body, mode === 'off' ? 'Turned off' : 'Turned on');
  };
  const apply = async () => {
    const out = data.totals.out, back = data.totals.back;
    if (!(await confirm(`Send ${data.preview.length} change${data.preview.length === 1 ? '' : 's'} to Shopify: ${num(out)} piece${out === 1 ? '' : 's'} off stock${back ? `, ${num(back)} back in stock` : ''}?`, { confirmLabel: 'Send to Shopify', tone: 'primary' }))) return;
    setBusy(true); setResult(null);
    try { const r = await post('/pack-stock/apply', {}); setResult(r); toast(r.failed ? `${r.sent} applied, ${r.failed} not applied` : `${r.sent} applied in Shopify`, r.failed ? 'bad' : undefined); reload(); onChanged(); } catch (e) { toast(e.message, 'bad'); }
    setBusy(false);
  };
  const resolve = async (b, applied) => {
    if (!(await confirm(applied ? `Count order ${b.order_name}'s change as applied in Shopify?` : `Mark order ${b.order_name}'s change as not applied? It will be planned again.`, { confirmLabel: applied ? 'It was applied' : 'It was not applied', tone: 'primary' }))) return;
    try { await post(`/pack-stock/batches/${encodeURIComponent(b.key)}/resolve`, { applied }); toast('Saved'); reload(); } catch (e) { toast(e.message, 'bad'); }
  };
  const ready = data.connected && data.scopes_ok !== false && st.location_id;
  return (
    <div style={{ marginTop: 16 }}><Card title="Keep Shopify stock right" sub="pieces sold in packs">
      <p style={{ margin: '0 0 12px' }}>When this is on, every pack order takes its pieces off the real products' stock in Shopify, and puts them back when the order is cancelled or a refund is restocked. Only orders placed after it is switched on are changed. Every change is shown first and recorded, and is never sent twice.</p>
      {!data.connected && <Banner tone="warn">Connect Shopify in <a href="#/settings/integrations">Settings → Integrations</a> first.</Banner>}
      {data.connected && data.scopes_ok === false && <Banner tone="warn">The Shopify app needs these permissions: {data.scopes_needed.join(', ')}. Add them, then run the connection check again.</Banner>}
      {data.connected && data.scopes_ok == null && <Banner tone="info">Run the connection check in <a href="#/settings/integrations">Settings → Integrations</a> so the dashboard knows your permissions and locations.</Banner>}
      <div className="form cols2" style={{ marginTop: 12 }}>
        <Field label="Mode" full hint={st.manual_ok ? 'Automatic runs after every Shopify sync.' : 'Automatic unlocks after one successful run by hand.'}>
          <Seg label="Mode" value={st.mode} onChange={(m) => manage && !busy && setMode(m)} options={PS_MODE.map((o) => ({ ...o, label: o.value === 'auto' && !st.manual_ok ? `${o.label} (after one run by hand)` : o.label }))} />
        </Field>
        <Field label="Shopify location" hint={data.locations.length ? 'The stock location the pieces come off.' : 'Run the connection check to list your locations.'}>
          <Select value={st.location_id || ''} disabled={!manage || busy || !data.locations.length} placeholder="Choose a location" options={data.locations.map((l) => ({ value: l.id, label: l.name }))} onChange={(e) => e.target.value && save({ location_id: e.target.value }, 'Location saved')} />
        </Field>
        <Field label="Fixed packs too" hint="Turn on only if you make the 2-packs from single boxers when an order comes in. If you pack them in advance, Shopify already counts the pack's own stock. Switching it off puts back any fixed-pack pieces taken off earlier.">
          <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={!!st.include_fixed} disabled={!manage || busy} onChange={(e) => save({ include_fixed: e.target.checked }, 'Saved')} style={{ width: 'auto' }} /> Also take pieces of fixed packs off stock</label>
        </Field>
      </div>
      {st.from && <p className="faint" style={{ fontSize: 13 }}>Started {fmtTime(st.from)}. Orders before this are not changed.</p>}

      {st.mode !== 'off' && (
        <>
          <div className="row between" style={{ margin: '14px 0 8px' }}>
            <h3 style={{ margin: 0, fontSize: 14 }}>Waiting to send ({num(data.preview.length)})</h3>
            {manage && <Btn kind="primary" disabled={busy || !ready || !data.preview.length} onClick={apply}>{busy ? 'Sending…' : 'Apply in Shopify'}</Btn>}
          </div>
          <Table rowKey={(c) => `${c.item_id}|${c.variant_id}`} empty="Nothing to change: Shopify's stock matches the pack orders."
            columns={[
              { key: 'order_name', label: 'Order' },
              { key: 'title', label: 'Product' },
              { key: 'size', label: 'Size' },
              { key: 'delta', label: 'Change', align: 'r', render: (c) => <strong className="num">{c.delta > 0 ? `+${c.delta} back` : `${c.delta} off`}{c.reverse ? ' (no longer in the pack)' : ''}</strong> },
            ]} rows={data.preview} />
          {result && result.orders?.length > 0 && (
            <ul style={{ fontSize: 13, margin: '10px 0 0', paddingLeft: 18 }}>{result.orders.map((o, i) => <li key={i}>{o.order}: {o.status === 'done' ? 'applied' : o.reason}</li>)}</ul>
          )}
          {data.problems.length > 0 && (
            <>
              <h3 style={{ margin: '16px 0 8px', fontSize: 14 }}>Not sent ({num(data.problems.length)})</h3>
              <Table rowKey={(p) => `${p.type}|${p.order}|${p.text}`} columns={[{ key: 'order', label: 'Order' }, { key: 'text', label: 'Piece' }, { key: 'type', label: 'Why', render: (p) => PROBLEM_TEXT[p.type] || p.type }]} rows={data.problems} />
            </>
          )}
          {data.to_check.length > 0 && (
            <>
              <h3 style={{ margin: '16px 0 8px', fontSize: 14 }}>Check in Shopify</h3>
              <p className="faint" style={{ fontSize: 13, margin: '0 0 8px' }}>The connection dropped while sending these. Look at the stock of these sizes in Shopify, then say whether the change landed.</p>
              <Table rowKey={(b) => b.key} columns={[
                { key: 'order_name', label: 'Order' },
                { key: 'moves', label: 'Change', render: (b) => (b.moves || []).map((m) => `${m.title} ${m.size || ''} ${m.delta > 0 ? '+' : ''}${m.delta}`).join(', ') },
                { key: 'created_at', label: 'When', render: (b) => fmtTime(b.created_at) },
                { key: 'x', label: '', nosort: true, render: (b) => manage && <span className="row" style={{ gap: 6 }}><Btn size="sm" onClick={() => resolve(b, true)}>It was applied</Btn><Btn size="sm" onClick={() => resolve(b, false)}>It was not</Btn></span> },
              ]} rows={data.to_check} />
            </>
          )}
        </>
      )}

      {data.batches.length > 0 && (
        <details style={{ marginTop: 16 }}>
          <summary style={{ cursor: 'pointer' }}>History ({num(data.batches.length)})</summary>
          <Table rowKey={(b) => b.key} columns={[
            { key: 'created_at', label: 'When', render: (b) => fmtTime(b.created_at) },
            { key: 'order_name', label: 'Order' },
            { key: 'moves', label: 'Change', render: (b) => (b.moves || []).map((m) => `${m.title} ${m.size || ''} ${m.delta > 0 ? '+' : ''}${m.delta}`).join(', ') },
            { key: 'status', label: 'Status', render: (b) => { const [tone, label] = PS_STATUS[b.status] || ['', b.status]; return <Badge tone={tone} title={b.error || undefined}>{label}</Badge>; } },
            { key: 'user_name', label: 'By', render: (b) => b.user_name || 'Automatic' },
          ]} rows={data.batches} />
        </details>
      )}
    </Card></div>
  );
}

function UnmatchedPieces({ rows, products, onChanged, canWrite }) {
  const toast = useToast();
  const [choice, setChoice] = useState({});
  const [busy, setBusy] = useState(null);
  const sizes = products.flatMap((p) => p.variants.map((v) => ({ value: v.id, label: `${p.title} · ${v.title}` })));

  const match = async (x) => {
    const variantId = choice[x.key];
    if (!variantId) return;
    setBusy(x.key);
    try {
      await post('/packs/aliases', { text: x.key.slice(1), variant_id: variantId });
      toast('Matched');
      onChanged();
    } catch (err) { toast(err.message, 'bad'); }
    finally { setBusy(null); }
  };

  return (
    <Table
      rowKey={(x) => x.key}
      rows={rows}
      columns={[
        { key: 'text', label: 'Piece text', nosort: true, render: (x) => x.key.slice(1) },
        { key: 'units', label: 'Units', align: 'r', render: (x) => num(x.units) },
        ...(canWrite ? [{ key: 'match', label: 'Match to size', nosort: true, render: (x) => (
          <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <Field label="Size">
              <Select
                placeholder="Choose a size"
                options={sizes}
                value={choice[x.key] || ''}
                onChange={(e) => setChoice((c) => ({ ...c, [x.key]: e.target.value }))}
                style={{ minWidth: 200 }}
              />
            </Field>
            <Btn size="sm" kind="primary" disabled={!choice[x.key] || busy === x.key} onClick={() => match(x)}>{busy === x.key ? 'Matching…' : 'Match'}</Btn>
          </div>
        ) }] : []),
      ]}
    />
  );
}

function PackCard({ pack: p, products, onChanged }) {
  const { can } = useSession();
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const fixed = p.kind === 'fixed';
  const missing = fixed && p.components.length === 0;
  const canSetCost = can('costs:write') && p.suggested_cost != null && p.suggested_cost !== p.current_cost;

  const useSuggested = async () => {
    setSaving(true);
    try {
      await post(`/products/${encodeURIComponent(p.id)}/costs`, { effective_from: today(), unit_cost: toEgp(p.suggested_cost) });
      toast('Cost set to the suggestion');
      onChanged();
    } catch (err) { toast(err.message, 'bad'); }
    finally { setSaving(false); }
  };

  return (
    <Card
      title={p.title}
      actions={(
        <span className="row" style={{ gap: 6 }}>
          <Badge>{PACK_KIND[p.kind] || p.kind}</Badge>
          {missing && <Badge tone="warn">Contents not set</Badge>}
        </span>
      )}
      sub={`${num(p.packs_sold)} packs · ${num(p.pieces_sold)} pieces sold`}
    >
      <div className="row between" style={{ gap: 10, flexWrap: 'wrap' }}>
        <p style={{ margin: 0 }}>
          Cost here <strong className="num">{money(p.current_cost)}</strong> · Suggested <strong className="num">{money(p.suggested_cost)}</strong>
        </p>
        {canSetCost && <Btn size="sm" disabled={saving} onClick={useSuggested}>{saving ? 'Saving…' : 'Use suggested cost'}</Btn>}
      </div>
      <p className="faint" style={{ fontSize: 12.5, margin: '6px 0 0' }}>
        {fixed ? 'Suggested is the sum of the current costs of the pieces inside.' : 'Suggested is the average cost of the pieces customers picked.'}
      </p>

      {fixed && (
        <div style={{ marginTop: 16 }}>
          <p style={{ margin: '0 0 8px' }}><strong>What's inside</strong></p>
          {missing && (
            <p className="faint" style={{ fontSize: 12.5, marginTop: 0 }}>
              Sales of this pack cannot be split into sizes until its contents are set.
            </p>
          )}
          {can('products:write') ? (
            <PackContents key={p.id} pack={p} products={products} onSaved={onChanged} />
          ) : (
            <p style={{ margin: 0 }}>{p.components.length ? p.components.map((c) => `${c.title} × ${c.quantity}`).join(' · ') : 'Not set yet.'}</p>
          )}
        </div>
      )}
    </Card>
  );
}

function PackContents({ pack: p, products, onSaved }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [rows, setRows] = useState(() => p.components.map((c) => newRow(c.component_product_id, String(c.quantity))));
  const [saving, setSaving] = useState(false);
  const options = products.map((x) => ({ value: x.id, label: x.title }));
  const valid = rows.every((r) => r.product && isWhole(r.quantity, 1, 99));
  const patchRow = (k, change) => setRows((rs) => rs.map((r) => (r.k === k ? { ...r, ...change } : r)));

  const save = async () => {
    if (rows.length === 0 && p.components.length > 0 && !(await confirm('Clear the contents of this pack? Its sales will show as "Contents not set" until you add them again.', { confirmLabel: 'Clear contents' }))) return;
    setSaving(true);
    try {
      await put(`/packs/${encodeURIComponent(p.id)}/components`, {
        components: rows.map((r) => ({ component_product_id: r.product, quantity: Number(r.quantity) })),
      });
      toast('Contents saved');
      notifyChanged();
      onSaved();
    } catch (err) { toast(err.message, 'bad'); }
    finally { setSaving(false); }
  };

  return (
    <>
      <div className="form" style={{ gap: 10 }}>
        {rows.map((r) => (
          <div key={r.k} className="row" style={{ gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <Field label="Product">
              <Select
                placeholder="Choose a product"
                options={options}
                value={r.product}
                onChange={(e) => patchRow(r.k, { product: e.target.value })}
                style={{ minWidth: 200 }}
              />
            </Field>
            <Field label="Quantity">
              <Input type="number" min="1" max="20" step="1" value={r.quantity} onChange={(e) => patchRow(r.k, { quantity: e.target.value })} style={{ width: 96 }} />
            </Field>
            <Btn icon="trash" aria-label="Remove this piece" onClick={() => setRows((rs) => rs.filter((x) => x.k !== r.k))} />
          </div>
        ))}
      </div>
      <div className="row between" style={{ marginTop: 12, gap: 8, flexWrap: 'wrap' }}>
        <Btn size="sm" icon="plus" disabled={!options.length} onClick={() => setRows((rs) => [...rs, newRow()])}>Add piece</Btn>
        <Btn kind="primary" disabled={saving || !valid} onClick={save}>{saving ? 'Saving…' : 'Save contents'}</Btn>
      </div>
      {!valid && rows.length > 0 && <p className="faint" style={{ fontSize: 12.5, marginBottom: 0 }}>Choose a product and a quantity of 1 or more for every row.</p>}
      {!options.length && <p className="faint" style={{ fontSize: 12.5, marginBottom: 0 }}>Add the products first, then choose them here.</p>}
    </>
  );
}

// ---------------- Supplies (packaging) ----------------

const MOVE = {
  count: { title: 'Count stock', label: 'Counted now', hint: 'How many are on the shelf today. This resets the estimate.', min: 0 },
  in: { title: 'Record stock received', label: 'Received', hint: 'How many arrived.', min: 1 },
  adjust: { title: 'Adjust stock', label: 'Change', hint: 'Use a minus sign to take out. For example -20.', min: undefined },
};

function Supplies() {
  const { can } = useSession();
  const toast = useToast();
  const confirm = useConfirm();
  const { data, error, loading, reload } = useApi('/supplies');
  const [modal, setModal] = useState(null); // { type: 'add' } | { type: 'edit', s } | { type: 'move', kind, s }
  const closeModal = useCallback(() => setModal(null), []);
  const canWrite = can('products:write');
  const supplies = data?.supplies || [];
  const low = supplies.filter((s) => s.low).length;
  const saved = () => { closeModal(); reload(); notifyChanged(); };

  const remove = async (s) => {
    if (!(await confirm(`Delete ${s.name}? Its counts and history are deleted too.`))) return;
    try {
      await del(`/supplies/${encodeURIComponent(s.id)}`);
      toast('Supply deleted');
      notifyChanged();
      reload();
    } catch (e) { toast(e.message, 'bad'); }
  };

  const columns = [
    { key: 'name', label: 'Name', render: (s) => s.name },
    { key: 'estimated', label: 'Estimated left', align: 'r', render: (s) => `${num(s.estimated)} ${s.unit}` },
    { key: 'uses', label: 'Uses', nosort: true, render: (s) => `${dec(s.per_order)} per order · ${dec(s.per_unit)} per item` },
    { key: 'per_day', label: 'Per day', align: 'r', render: (s) => dec(s.per_day) },
    { key: 'days_left', label: 'Days left', align: 'r', render: (s) => (s.days_left == null ? '—' : num(s.days_left)) },
    { key: 'counted', label: 'Last count', nosort: true, render: (s) => (s.counted ? `${fmtDate(s.counted.date)} · ${num(s.counted.quantity)} ${s.unit}` : 'Never counted') },
    { key: 'value', label: 'Value', align: 'r', render: (s) => (s.value == null ? '—' : money(s.value)) },
    { key: 'status', label: 'Status', nosort: true, render: (s) => (s.low ? <Badge tone="warn">Running low</Badge> : <Badge tone="good">OK</Badge>) },
    ...(canWrite ? [{ key: 'actions', label: '', nosort: true, render: (s) => (
      <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <Btn size="sm" onClick={() => setModal({ type: 'move', kind: 'count', s })}>Count</Btn>
        <Btn size="sm" onClick={() => setModal({ type: 'move', kind: 'in', s })}>Received</Btn>
        <Btn size="sm" onClick={() => setModal({ type: 'move', kind: 'adjust', s })}>Adjust</Btn>
        <Btn size="sm" onClick={() => setModal({ type: 'edit', s })}>Edit</Btn>
        <Btn size="sm" icon="trash" aria-label={`Delete ${s.name}`} onClick={() => remove(s)} />
      </span>
    ) }] : []),
  ];

  return (
    <>
      <PageActions>
        {canWrite && <Btn kind="primary" icon="plus" onClick={() => setModal({ type: 'add' })}>Add supply</Btn>}
      </PageActions>

      <Banner tone="info">Packaging such as boxes, cards and bags. Stock goes down automatically by orders × per-order use + items × per-item use since the last count.</Banner>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Loading rows={4} />}

      {data && supplies.length === 0 && (
        <Card>
          <Empty title="No supplies yet" action={canWrite ? <Btn kind="primary" onClick={() => setModal({ type: 'add' })}>Add supply</Btn> : null}>
            Add the packaging you use, so you know when to reorder it.
          </Empty>
        </Card>
      )}

      {data && supplies.length > 0 && (
        <>
          <div className="grid g2" style={{ marginTop: 16 }}>
            <Stat label="Supplies tracked" value={num(supplies.length)} />
            <Stat label="Running low" value={num(low)} title="Estimated stock is at or below the warning level" />
          </div>
          <Card title="Packaging">
            <Table columns={columns} rows={supplies} />
          </Card>
        </>
      )}

      {modal?.type === 'add' && <SupplyModal onClose={closeModal} onSaved={saved} />}
      {modal?.type === 'edit' && <SupplyModal supply={modal.s} onClose={closeModal} onSaved={saved} />}
      {modal?.type === 'move' && <MoveModal key={`${modal.s.id}-${modal.kind}`} supply={modal.s} kind={modal.kind} onClose={closeModal} onSaved={saved} />}
    </>
  );
}

function MoveModal({ supply: s, kind, onClose, onSaved }) {
  const toast = useToast();
  const cfg = MOVE[kind];
  const [f, setF] = useState({ quantity: '', date: today() });
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await post(`/supplies/${encodeURIComponent(s.id)}/moves`, { kind, quantity: Number(f.quantity), date: f.date });
      toast('Saved');
      onSaved();
    } catch (err) { toast(err.message, 'bad'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      title={`${cfg.title}: ${s.name}`}
      onClose={onClose}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" type="submit" form="supply-move-form" disabled={saving || f.quantity === ''}>{saving ? 'Saving…' : 'Save'}</Btn></>}
    >
      <p className="faint" style={{ marginTop: 0 }}>Estimated now: <span className="num">{num(s.estimated)} {s.unit}</span></p>
      <form id="supply-move-form" className="form" onSubmit={submit}>
        <Field label={`${cfg.label} (${s.unit})`} hint={cfg.hint}>
          <Input type="number" required step="1" min={cfg.min} value={f.quantity} onChange={set('quantity')} />
        </Field>
        <Field label="Date">
          <Input type="date" required value={f.date} onChange={set('date')} />
        </Field>
      </form>
    </Modal>
  );
}

function SupplyModal({ supply: s, onClose, onSaved }) {
  const toast = useToast();
  const isNew = !s;
  const [f, setF] = useState(() => ({
    name: s?.name ?? '',
    unit: s?.unit ?? 'pcs',
    per_order: s ? String(s.per_order) : '',
    per_unit: s ? String(s.per_unit) : '',
    unit_cost: toEgp(s?.unit_cost),
    low_at: s?.low_at == null ? '' : String(s.low_at),
    stock: '',
    date: today(),
  }));
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    const body = {
      name: f.name.trim(),
      unit: f.unit.trim() || 'pcs',
      per_order: f.per_order || 0,
      per_unit: f.per_unit || 0,
      unit_cost: f.unit_cost.trim(),
      low_at: f.low_at.trim() === '' ? null : Number(f.low_at),
    };
    try {
      if (isNew) await post('/supplies', { ...body, stock: f.stock === '' ? undefined : Number(f.stock), date: f.date });
      else await patch(`/supplies/${encodeURIComponent(s.id)}`, body);
      toast(isNew ? 'Supply added' : 'Supply saved');
      onSaved();
    } catch (err) { toast(err.message, 'bad'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      title={isNew ? 'Add supply' : `Edit ${s.name}`}
      onClose={onClose}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" type="submit" form="supply-form" disabled={saving || !f.name.trim()}>{saving ? 'Saving…' : 'Save'}</Btn></>}
    >
      <form id="supply-form" className="form cols2" onSubmit={submit}>
        <Field label="Name" full>
          <Input required maxLength={80} value={f.name} onChange={set('name')} placeholder="For example, mailer box" />
        </Field>
        <Field label="Unit" hint="For example pcs, roll or m">
          <Input maxLength={20} value={f.unit} onChange={set('unit')} />
        </Field>
        <Field label="Unit cost (EGP)">
          <MoneyInput value={f.unit_cost} onChange={set('unit_cost')} />
        </Field>
        <Field label="Used per order" hint="How many one order uses. For example 1 box.">
          <Input type="number" min="0" max="100" step="any" value={f.per_order} onChange={set('per_order')} />
        </Field>
        <Field label="Used per item" hint="How many one sold item uses. For example 1 card.">
          <Input type="number" min="0" max="100" step="any" value={f.per_unit} onChange={set('per_unit')} />
        </Field>
        <Field label="Warn when below" hint="Shows Running low at this many units or fewer">
          <Input type="number" min="0" step="1" value={f.low_at} onChange={set('low_at')} />
        </Field>
        {isNew && (
          <>
            <Field label="Starting count" hint="How many you have now. You can count again later.">
              <Input type="number" min="0" step="1" value={f.stock} onChange={set('stock')} />
            </Field>
            <Field label="Counted on">
              <Input type="date" value={f.date} onChange={set('date')} />
            </Field>
          </>
        )}
      </form>
    </Modal>
  );
}

// ---------------- Production (factory batches) ----------------

function Production() {
  const { can } = useSession();
  const toast = useToast();
  const confirm = useConfirm();
  const { data, error, loading, reload } = useApi('/batches');
  const { data: prod } = useApi('/products');
  const canWrite = can('products:write');
  const canPay = can('expenses:write');
  const { data: look } = useApi(canPay ? '/lookups' : null);
  const { data: cats } = useApi(canPay ? '/categories' : null);
  const [modal, setModal] = useState(null); // { type: 'add' } | { type: 'edit', b } | { type: 'pay', b }
  const closeModal = useCallback(() => setModal(null), []);
  const saved = () => { closeModal(); reload(); notifyChanged(); };

  const batches = data?.batches || [];
  const hasMoney = data?.owed_total != null; // money:read
  const suppliers = data?.suppliers || [];
  const todayStr = today();
  const open = batches.filter((b) => b.status !== 'received' && b.status !== 'cancelled');
  const unitsOnWay = open.reduce((s, b) => s + b.quantity, 0);
  const valueOnOrder = open.reduce((s, b) => s + b.quantity * b.unit_cost, 0);
  const totalOf = (b) => b.total ?? b.quantity * b.unit_cost;
  const sizesText = (b) => (b.items?.length ? b.items.map((i) => `${i.label || 'Size'} ${num(i.quantity)}`).join(' · ') : null);

  const setStatus = async (b, status) => {
    try {
      await patch(`/batches/${encodeURIComponent(b.id)}`, { status });
      toast('Status updated');
      notifyChanged();
      reload();
    } catch (e) { toast(e.message, 'bad'); }
  };

  const remove = async (b) => {
    if (!(await confirm('Delete this batch?'))) return;
    try {
      await del(`/batches/${encodeURIComponent(b.id)}`);
      toast('Batch deleted');
      notifyChanged();
      reload();
    } catch (e) { toast(e.message, 'bad'); }
  };

  const columns = [
    { key: 'supplier', label: 'Supplier', render: (b) => b.supplier },
    { key: 'product_title', label: 'Product', render: (b) => (
      <>
        {b.product_title || '—'}
        {b.description && <div className="faint" style={{ fontSize: 12.5 }}>{b.description}</div>}
        {sizesText(b) && <div className="faint" style={{ fontSize: 12.5 }}>{sizesText(b)}</div>}
      </>
    ) },
    { key: 'quantity', label: 'Qty', align: 'r', render: (b) => num(b.quantity) },
    { key: 'unit_cost', label: 'Unit cost', align: 'r', render: (b) => money(b.unit_cost) },
    { key: 'total', label: 'Total', align: 'r', sort: totalOf, render: (b) => money(totalOf(b)) },
    ...(hasMoney ? [
      { key: 'paid', label: 'Paid', align: 'r', render: (b) => money(b.paid) },
      { key: 'owed', label: 'Owed', align: 'r', render: (b) => (
        <>
          <span className={b.owed > 0 ? 'bad' : ''}>{money(b.owed)}</span>
          {b.pending_payments > 0 && <div className="faint" style={{ fontSize: 12.5 }}>{money(b.pending_payments)} waiting for approval</div>}
          {b.overpaid > 0 && <div className="faint" style={{ fontSize: 12.5 }}>Overpaid by {money(b.overpaid)}</div>}
        </>
      ) },
    ] : []),
    { key: 'ordered_at', label: 'Ordered', render: (b) => fmtDate(b.ordered_at) },
    { key: 'expected_at', label: 'Expected', render: (b) => {
      const late = b.expected_at && b.expected_at < todayStr && b.status !== 'received' && b.status !== 'cancelled';
      return <span className={late ? 'bad' : ''}>{fmtDate(b.expected_at)}</span>;
    } },
    { key: 'status', label: 'Status', render: (b) => <Badge tone={BATCH_TONE[b.status] ?? ''}>{BATCH_LABEL[b.status] || b.status}</Badge> },
    ...(canWrite || canPay ? [{ key: 'actions', label: '', nosort: true, render: (b) => (
      <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        {canWrite && (
          <label>
            <span className="sr-only">Change status of {b.supplier}</span>
            <select className="input sm" value={b.status} onChange={(e) => setStatus(b, e.target.value)} style={{ width: 'auto' }}>
              {BATCH_STATUS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </label>
        )}
        {canPay && b.paid != null && <Btn size="sm" onClick={() => setModal({ type: 'pay', b })}>Record payment</Btn>}
        {canWrite && <Btn size="sm" onClick={() => setModal({ type: 'edit', b })}>Edit</Btn>}
        {canWrite && <Btn icon="trash" aria-label="Delete batch" onClick={() => remove(b)} />}
      </span>
    ) }] : []),
  ];

  return (
    <>
      <PageActions>
        {canWrite && <Btn kind="primary" icon="plus" onClick={() => setModal({ type: 'add' })}>Add batch</Btn>}
      </PageActions>

      <Banner tone="info">Track factory orders and what you owe for them. Record each payment with Record payment, so it counts as stock cost.</Banner>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Loading rows={5} />}

      {data && (
        <>
          <div className={`grid ${hasMoney ? 'g4' : 'g3'}`} style={{ marginTop: 16 }}>
            <Stat label="Open batches" value={num(open.length)} foot="Not received or cancelled" />
            <Stat label="Units on the way" value={num(unitsOnWay)} />
            <Stat label="Value on order" value={money(valueOnOrder)} title="Quantity times unit cost, for open batches" />
            {hasMoney && <Stat label="Owed to factories" value={money(data.owed_total)} title="Batch totals minus payments, for all batches" />}
          </div>

          {hasMoney && (
            <Card title="What we owe factories" sub="All batches">
              <Table
                rowKey={(r) => r.supplier}
                rows={suppliers}
                empty="No factory payables yet"
                columns={[
                  { key: 'supplier', label: 'Supplier', render: (r) => r.supplier },
                  { key: 'batches', label: 'Batches', align: 'r', render: (r) => num(r.batches) },
                  { key: 'total', label: 'Total', align: 'r', render: (r) => money(r.total) },
                  { key: 'paid', label: 'Paid', align: 'r', render: (r) => money(r.paid) },
                  { key: 'owed', label: 'Owed', align: 'r', render: (r) => <span className={r.owed > 0 ? 'bad' : ''}>{money(r.owed)}</span> },
                ]}
              />
            </Card>
          )}

          <Card title="Batches">
            <Table columns={columns} rows={batches} rowKey={(b) => b.id} empty="No batches yet. Add one when you order from the factory." />
          </Card>
        </>
      )}

      {modal?.type === 'add' && <AddBatch products={prod?.products || []} onClose={closeModal} onSaved={saved} />}
      {modal?.type === 'edit' && <EditBatch batch={modal.b} onClose={closeModal} onSaved={saved} />}
      {modal?.type === 'pay' && <PayBatch batch={modal.b} lookups={look} categories={cats?.categories} onClose={closeModal} onSaved={saved} />}
    </>
  );
}

function AddBatch({ products, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState({ supplier: '', product_id: '', description: '', quantity: '', unit_cost: '', ordered_at: today(), expected_at: '', status: 'ordered', notes: '' });
  const [sizes, setSizes] = useState({});
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const pickProduct = (e) => { setF((x) => ({ ...x, product_id: e.target.value })); setSizes({}); };

  const variants = products.find((p) => p.id === f.product_id)?.variants || [];
  const splitTotal = variants.reduce((s, v) => s + (Number(sizes[v.id]) || 0), 0);
  const split = splitTotal > 0;

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await post('/batches', {
        supplier: f.supplier.trim(),
        product_id: f.product_id || undefined,
        description: f.description.trim() || undefined,
        ...(split
          ? { items: variants.map((v) => ({ variant_id: v.id, quantity: Number(sizes[v.id]) || 0 })).filter((x) => x.quantity > 0) }
          : { quantity: Number(f.quantity) }),
        unit_cost: f.unit_cost.trim(),
        ordered_at: f.ordered_at || undefined,
        expected_at: f.expected_at || undefined,
        status: f.status,
        notes: f.notes.trim() || undefined,
      });
      toast('Batch added');
      onSaved();
    } catch (err) { toast(err.message, 'bad'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      title="Add batch"
      onClose={onClose}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" type="submit" form="batch-form" disabled={saving || (!split && !(Number(f.quantity) > 0))}>{saving ? 'Saving…' : 'Save batch'}</Btn></>}
    >
      <form id="batch-form" className="form cols2" onSubmit={submit}>
        <Field label="Supplier" full>
          <Input required maxLength={120} value={f.supplier} onChange={set('supplier')} />
        </Field>
        <Field label="Product" hint="Optional. Link the batch to the product it makes.">
          <Select value={f.product_id} onChange={pickProduct} placeholder="Not linked" options={products.map((p) => ({ value: p.id, label: p.title }))} />
        </Field>
        <Field label="Description">
          <Input maxLength={200} value={f.description} onChange={set('description')} />
        </Field>
        {variants.length > 0 && (
          <>
            <p className="full" style={{ margin: 0 }}>Per size (optional). Leave them empty to enter one quantity instead.</p>
            {variants.map((v) => (
              <Field key={v.id} label={v.title || 'Size'}>
                <Input type="number" min="0" step="1" value={sizes[v.id] ?? ''} onChange={(e) => setSizes((x) => ({ ...x, [v.id]: e.target.value }))} />
              </Field>
            ))}
          </>
        )}
        {split ? (
          <Field label="Quantity" hint="The sum of the sizes">
            <Input readOnly value={splitTotal} />
          </Field>
        ) : (
          <Field label="Quantity">
            <Input type="number" min="1" step="1" required value={f.quantity} onChange={set('quantity')} />
          </Field>
        )}
        <Field label="Unit cost (EGP)" hint="What you pay the factory for one item.">
          <MoneyInput required value={f.unit_cost} onChange={set('unit_cost')} />
        </Field>
        <Field label="Ordered on">
          <Input type="date" value={f.ordered_at} onChange={set('ordered_at')} />
        </Field>
        <Field label="Expected by">
          <Input type="date" value={f.expected_at} onChange={set('expected_at')} />
        </Field>
        <Field label="Status">
          <Select value={f.status} onChange={set('status')} options={BATCH_STATUS} />
        </Field>
        <Field label="Notes" full>
          <Textarea rows={2} value={f.notes} onChange={set('notes')} />
        </Field>
      </form>
    </Modal>
  );
}

function EditBatch({ batch: b, onClose, onSaved }) {
  const toast = useToast();
  const split = (b.items || []).length > 0; // sizes set: the quantity is their sum, so it is not edited here
  const [f, setF] = useState({ quantity: String(b.quantity), unit_cost: toEgp(b.unit_cost), expected_at: b.expected_at || '', notes: b.notes || '' });
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    const body = { unit_cost: f.unit_cost.trim(), expected_at: f.expected_at || null, notes: f.notes.trim() };
    if (!split) body.quantity = Number(f.quantity);
    try {
      await patch(`/batches/${encodeURIComponent(b.id)}`, body);
      toast('Batch saved');
      onSaved();
    } catch (err) { toast(err.message, 'bad'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      title={`Edit batch: ${b.supplier}`}
      onClose={onClose}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" type="submit" form="batch-edit-form" disabled={saving}>{saving ? 'Saving…' : 'Save'}</Btn></>}
    >
      <form id="batch-edit-form" className="form cols2" onSubmit={submit}>
        {split ? (
          <Field label="Quantity" hint="Set by the sizes, so it cannot be edited here.">
            <Input readOnly value={b.quantity} />
          </Field>
        ) : (
          <Field label="Quantity">
            <Input type="number" min="1" step="1" required value={f.quantity} onChange={set('quantity')} />
          </Field>
        )}
        <Field label="Unit cost (EGP)">
          <MoneyInput required value={f.unit_cost} onChange={set('unit_cost')} />
        </Field>
        <Field label="Expected by">
          <Input type="date" value={f.expected_at} onChange={set('expected_at')} />
        </Field>
        <Field label="Notes" full>
          <Textarea rows={2} value={f.notes} onChange={set('notes')} />
        </Field>
      </form>
    </Modal>
  );
}

function PayBatch({ batch: b, lookups, categories, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState({ amount: b.owed > 0 ? toEgp(b.owed) : '', date: today(), who: 'account', account_id: '', partner_id: '', description: `Payment to ${b.supplier}` });
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const setWho = (who) => setF((x) => ({ ...x, who, account_id: '', partner_id: '' }));
  const cat = (categories || []).find((c) => c.pnl_type === 'inventory' && c.active);
  const accounts = (lookups?.accounts || []).filter((a) => a.active);
  const partners = (lookups?.partners || []).filter((p) => p.active);
  const payerOk = f.who === 'account' ? !!f.account_id : !!f.partner_id;
  const ready = !saving && !!cat && parseEgp(f.amount) > 0 && payerOk && !!f.description.trim() && !!f.date;

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const row = await post('/transactions', {
        kind: 'expense',
        batch_id: b.id,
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
      title={`Payment to ${b.supplier}`}
      onClose={onClose}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" type="submit" form="pay-form" disabled={!ready}>{saving ? 'Saving…' : 'Record payment'}</Btn></>}
    >
      {!cat && <Banner tone="bad">There is no stock purchase category yet. Add one with the type "Stock purchase (via COGS)" before you record payments.</Banner>}
      <form id="pay-form" className="form cols2" onSubmit={submit}>
        <Field label="Amount (EGP)" hint={b.owed > 0 ? `Owed for this batch: ${money(b.owed)}` : 'Nothing is owed on this batch'}>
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
    </Modal>
  );
}
