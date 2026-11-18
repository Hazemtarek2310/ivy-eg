-- Option 3: the dashboard takes pack pieces off the real products' stock in Shopify (and puts them back
-- on cancellations and restocked refunds). Every change is a batch with its own idempotency key.

alter table variants add column tracked boolean;
-- Units of this line that Shopify restocked through refunds (null = not known yet).
alter table order_items add column restocked_quantity int;

create table pack_stock_batches (
  key text primary key,
  order_id text not null,
  order_name text,
  status text not null check (status in ('pending','done','failed','check')),
  request jsonb not null,
  error text,
  created_by int references users(id) on delete set null,
  created_at timestamptz not null default now(),
  applied_at timestamptz
);
-- Never two changes in flight for the same order.
create unique index pack_stock_one_pending on pack_stock_batches(order_id) where status = 'pending';

create table pack_stock_moves (
  id serial primary key,
  batch_key text not null references pack_stock_batches(key) on delete cascade,
  order_id text not null,
  item_id text not null,
  variant_id text not null,
  inventory_item_id text not null,
  delta int not null,
  title text,
  size text
);
create index pack_stock_moves_item on pack_stock_moves(item_id, variant_id)
