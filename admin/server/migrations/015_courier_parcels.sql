-- Live parcel status from a courier's webhook (Bosta first). Status only: money keeps coming from automatic order money
-- and statement uploads. One row per parcel; each newer event updates it. Additive only.
create table courier_parcels (
  id serial primary key,
  courier text not null,
  tracking text not null,
  business_reference text,
  order_id text references orders(id) on delete set null,
  type text,
  forward boolean not null default true,       -- false for customer returns / exchanges (they never change the order's delivery status)
  state_code int,
  grp text not null,                            -- not_shipped | with_courier | delivered | returned | lost | customer_return | customer_return_done
  picked_up boolean not null default false,     -- the courier has had the parcel at least once
  attempts int,
  exception_code int,
  exception_reason text,
  cod bigint,                                   -- piastres, as reported on delivery
  event_at timestamptz not null,                -- the courier's own time of the latest event
  event_date date not null,                     -- event_at as a Cairo date
  raw jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (courier, tracking)
);
create index courier_parcels_order on courier_parcels(order_id);
create index courier_parcels_unmatched on courier_parcels(courier) where order_id is null;
