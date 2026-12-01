-- Automatic order money (Cash & accounts): InstaPay orders into the InstaPay account, and COD orders through the
-- courier account (delivery, fee, payout). Each automatic row has a reference 'auto:<order id>:<part>'; the unique
-- index makes a repeated run unable to record the same part twice.
alter table transactions add column if not exists order_id text references orders(id) on delete set null;
create unique index if not exists transactions_auto_ref on transactions(reference) where deleted_at is null and reference like 'auto:%';
create index if not exists transactions_order on transactions(order_id) where order_id is not null;
