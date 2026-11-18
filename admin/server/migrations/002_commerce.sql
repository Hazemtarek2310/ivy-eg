-- Shopify mirror + costs + marketing + courier. source = 'shopify' | 'sample' | 'manual'

create table products (
  id text primary key,
  title text not null,
  handle text,
  status text,
  product_type text,
  tags text[] not null default '{}',
  image text,
  source text not null default 'shopify',
  updated_at timestamptz not null default now()
);

create table variants (
  id text primary key,
  product_id text not null references products(id) on delete cascade,
  title text,
  sku text,
  price bigint not null default 0,
  inventory int,
  source text not null default 'shopify'
);

-- Unit cost per product from a date. breakdown = {"garment":15000,"packaging":2000,...}
create table product_costs (
  id serial primary key,
  product_id text not null references products(id) on delete cascade,
  effective_from date not null,
  unit_cost bigint not null check (unit_cost >= 0),
  breakdown jsonb,
  note text,
  created_at timestamptz not null default now(),
  unique (product_id, effective_from)
);

create table customers (
  id text primary key,
  name text,
  email text,
  phone text,
  governorate text,
  city text,
  source text not null default 'shopify'
);

create table orders (
  id text primary key,
  name text not null,
  created_at timestamptz not null,
  local_date date not null,
  financial_status text,
  fulfillment_status text,
  cancelled_at timestamptz,
  cancel_reason text,
  test boolean not null default false,
  excluded boolean not null default false,
  exclude_reason text,
  subtotal bigint not null default 0,
  discounts bigint not null default 0,
  shipping bigint not null default 0,
  tax bigint not null default 0,
  total bigint not null default 0,
  refunded bigint not null default 0,
  discount_codes text[] not null default '{}',
  customer_id text references customers(id),
  customer_name text,
  governorate text,
  city text,
  payment_method text,
  tags text[] not null default '{}',
  source text not null default 'shopify',
  updated_at timestamptz not null default now()
);
create index orders_local_date on orders(local_date);

create table order_items (
  id text primary key,
  order_id text not null references orders(id) on delete cascade,
  product_id text,
  variant_id text,
  title text not null,
  variant_title text,
  sku text,
  quantity int not null,
  price bigint not null,
  discount bigint not null default 0,
  refunded_quantity int not null default 0,
  properties jsonb
);
create index order_items_order on order_items(order_id);

create table ad_insights (
  platform text not null,
  date date not null,
  campaign_id text not null,
  campaign_name text,
  spend bigint not null default 0,
  impressions bigint not null default 0,
  reach bigint not null default 0,
  clicks bigint not null default 0,
  purchases int not null default 0,
  purchase_value bigint not null default 0,
  source text not null default 'api',
  primary key (platform, date, campaign_id)
);

create table social_daily (
  platform text not null,
  date date not null,
  followers int,
  reach int,
  impressions int,
  profile_views int,
  source text not null default 'api',
  primary key (platform, date)
);

create table influencers (
  id serial primary key,
  name text not null,
  handle text,
  platform text,
  followers int,
  date date,
  items_sent text,
  cost bigint not null default 0,
  fee bigint not null default 0,
  discount_code text,
  status text not null default 'planned',
  notes text,
  created_at timestamptz not null default now()
);

create table courier_statements (
  id serial primary key,
  courier text not null,
  statement_date date not null,
  reference text,
  filename text,
  payout bigint not null default 0,
  transaction_id int references transactions(id),
  created_at timestamptz not null default now()
);

create table courier_shipments (
  id serial primary key,
  statement_id int references courier_statements(id) on delete cascade,
  order_name text,
  order_id text references orders(id),
  tracking text,
  status text not null,
  cod_expected bigint not null default 0,
  cod_collected bigint not null default 0,
  fee bigint not null default 0,
  return_fee bigint not null default 0,
  date date
);

create table batches (
  id serial primary key,
  supplier text not null,
  product_id text references products(id),
  description text,
  quantity int not null,
  unit_cost bigint not null,
  ordered_at date,
  expected_at date,
  received_at date,
  status text not null default 'ordered' check (status in ('ordered','in_production','received','cancelled')),
  notes text,
  created_at timestamptz not null default now()
);

create table tasks (
  id serial primary key,
  title text not null,
  kind text not null default 'task',
  due date,
  assignee_partner_id int references partners(id),
  status text not null default 'open' check (status in ('open','doing','done')),
  notes text,
  created_by int references users(id),
  created_at timestamptz not null default now()
);

create table sync_runs (
  id serial primary key,
  integration text not null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  ok boolean,
  stats jsonb,
  error text
);
