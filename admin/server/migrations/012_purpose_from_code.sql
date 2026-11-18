-- An order's purpose can now come from its discount code (e.g. GIFT-UGC), next to tags.
alter table orders drop constraint if exists orders_purpose_source_check;
alter table orders add constraint orders_purpose_source_check check (purpose_source in ('default','auto','tag','code','manual'));
