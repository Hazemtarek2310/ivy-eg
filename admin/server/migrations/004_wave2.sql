-- Wave 2: month close, factory payables, per-size batches, supplies, targets, customer notes.

-- A closed month: nothing dated inside it can be added, edited or deleted until an owner reopens it.
create table period_locks (
  month text primary key,
  locked_by int references users(id) on delete set null,
  locked_at timestamptz not null default now(),
  note text,
  snapshot jsonb
);

-- Payments to a factory are expenses linked to a production batch.
alter table transactions add column batch_id int references batches(id) on delete set null;
alter table batches add column source text not null default 'manual';

-- Removing sample products must not fail when a batch points at one.
alter table batches drop constraint batches_product_id_fkey;
alter table batches add constraint batches_product_id_fkey foreign key (product_id) references products(id) on delete set null;

-- Optional split of a batch by size (variant), so incoming stock can be counted per size.
create table batch_items (
  id serial primary key,
  batch_id int not null references batches(id) on delete cascade,
  variant_id text references variants(id) on delete set null,
  label text,
  quantity int not null check (quantity > 0)
);

-- Packaging and other supplies used per order (boxes, bags, cards, stickers).
create table supplies (
  id serial primary key,
  name text not null unique,
  unit text not null default 'pcs',
  per_order numeric not null default 0,
  per_unit numeric not null default 0,
  unit_cost bigint,
  low_at int,
  active boolean not null default true,
  source text not null default 'manual',
  created_at timestamptz not null default now()
);
create table supply_moves (
  id serial primary key,
  supply_id int not null references supplies(id) on delete cascade,
  date date not null,
  kind text not null check (kind in ('count','in','adjust')),
  quantity int not null,
  note text,
  created_by int references users(id) on delete set null,
  created_at timestamptz not null default now()
);

-- Monthly targets.
create table targets (
  month text primary key,
  revenue bigint,
  orders int,
  net_profit bigint,
  ad_spend bigint,
  updated_at timestamptz not null default now()
);

-- Notes on a customer. key = customer id, or 'guest:<name>' for orders without a customer.
create table customer_notes (
  customer_key text primary key,
  note text,
  tags text[] not null default '{}',
  blocked boolean not null default false,
  updated_by int references users(id) on delete set null,
  updated_at timestamptz not null default now()
)
