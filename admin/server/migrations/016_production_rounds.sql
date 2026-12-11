-- Production rounds: a batch becomes a round with cost lines (what it cost) and outputs (what it made, per product).
-- Product cost gets a source so a day can hold a manual, a round-derived and a Shopify cost side by side. Additive only.

alter table batches add column name text;
alter table batches add column legacy boolean not null default false;

create table batch_costs (
  id serial primary key,
  batch_id int not null references batches(id) on delete cascade,
  label text not null,
  supplier text,
  amount bigint not null check (amount >= 0),
  product_id text references products(id) on delete set null,   -- null means all outputs of the round
  sort int not null default 0
);
create index batch_costs_batch on batch_costs(batch_id);

create table batch_outputs (
  id serial primary key,
  batch_id int not null references batches(id) on delete cascade,
  product_id text references products(id) on delete set null,
  planned int not null check (planned >= 0),
  good int check (good >= 0),
  before_qty int check (before_qty >= 0),
  round_cost bigint,
  new_avg bigint,
  unique (batch_id, product_id)
);

alter table transactions add column batch_cost_id int references batch_costs(id) on delete set null;

alter table product_costs add column source text not null default 'manual' check (source in ('manual','batch','shopify'));
alter table product_costs add column batch_id int references batches(id) on delete set null;
update product_costs set source = 'shopify' where note = 'From Shopify cost per item';

alter table product_costs drop constraint product_costs_product_id_effective_from_key;
create unique index product_costs_day_source on product_costs(product_id, effective_from, source);

-- Existing batches: each becomes a round with one cost line and one output.
update batches set name = coalesce(description, supplier || ' · ' || coalesce(ordered_at::text, created_at::date::text));
update batches set legacy = (status = 'received');

insert into batch_costs (batch_id, label, supplier, amount, product_id, sort)
select id, 'Factory', supplier, quantity * unit_cost, null, 0 from batches;

insert into batch_outputs (batch_id, product_id, planned, good)
select id, product_id, quantity, case when status = 'received' then quantity end from batches;
