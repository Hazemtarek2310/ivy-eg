-- Couriers: each courier has its own dated prices per governorate, its cash-collection fee and the days it was in use.
-- Replaces the flat order_money fee settings (those keys stay in settings but are no longer read for fees).
-- Seeds Accurate and Bosta; the live prices are copied from the settings by a one-time step (server/couriers.js). Additive only.
create table couriers (
  id serial primary key,
  name text unique not null,
  active boolean not null default true,
  cod_fee_bp int not null default 0,
  notes text
);

create table courier_in_use (
  id serial primary key,
  courier_id int not null references couriers(id),
  from_date date not null unique
);

create table courier_rates (
  id serial primary key,
  courier_id int not null references couriers(id) on delete cascade,
  gov text not null,
  delivery_fee bigint,
  return_fee bigint,
  effective_from date not null,
  unique (courier_id, gov, effective_from)
);

create table governorate_aliases (
  text text primary key,
  gov text not null
);

alter table orders add column shipping_paid bigint;
alter table orders add column province_code text;

insert into couriers (name, cod_fee_bp) values ('Accurate', 0), ('Bosta', 0);

insert into courier_in_use (courier_id, from_date) select id, date '2000-01-01' from couriers where name = 'Accurate';

insert into courier_rates (courier_id, gov, delivery_fee, return_fee, effective_from)
  select c.id, r.gov, r.fee, null, date '2000-01-01'
  from couriers c
  join (values ('cairo', 7500), ('giza', 7500), ('alexandria', 12000), ('damietta', 12000)) as r(gov, fee) on true
  where c.name = 'Accurate';
