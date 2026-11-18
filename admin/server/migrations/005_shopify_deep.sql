-- Wave 3: deeper Shopify connection. Packs opened into real pieces, order journey and delivery data,
-- product costs from Shopify, abandoned checkouts, and a ledger for changes written back to Shopify.

-- What is inside a fixed pack ("Essential Basics - Pack of 2"): the size comes from the pack's own variant.
create table pack_components (
  id serial primary key,
  pack_product_id text not null references products(id) on delete cascade,
  component_product_id text not null references products(id) on delete cascade,
  quantity int not null default 1 check (quantity > 0 and quantity <= 20),
  unique (pack_product_id, component_product_id)
);

-- A piece text that does not match a product by name (e.g. after a rename) mapped by hand to a variant.
create table piece_aliases (
  text text primary key,
  variant_id text not null references variants(id) on delete cascade,
  created_by int references users(id) on delete set null,
  created_at timestamptz not null default now()
);

alter table orders add column attributes jsonb;
alter table orders add column journey jsonb;
alter table orders add column fulfilled_at timestamptz;
alter table orders add column delivered_at timestamptz;
alter table orders add column tracking_company text;
alter table orders add column tracking_number text;
alter table orders add column risk text;
alter table orders add column note text;
alter table orders add column details_synced_at timestamptz;

alter table variants add column inventory_item_id text;
alter table variants add column shopify_cost bigint;

create table abandoned_checkouts (
  id text primary key,
  name text,
  created_at timestamptz not null,
  updated_at timestamptz,
  completed_at timestamptz,
  url text,
  subtotal bigint not null default 0,
  total bigint not null default 0,
  customer_name text,
  email text,
  phone text,
  governorate text,
  city text,
  items jsonb not null default '[]',
  discount_codes text[] not null default '{}',
  source text not null default 'shopify',
  contacted_at timestamptz,
  contacted_by int references users(id) on delete set null,
  contact_note text
);
create index abandoned_created on abandoned_checkouts(created_at);

-- Every change written back to Shopify, once per (action, key), so a retry never repeats it.
create table shopify_actions (
  id serial primary key,
  action text not null,
  key text not null,
  status text not null check (status in ('done','failed')),
  request jsonb,
  response jsonb,
  created_by int references users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (action, key)
)
