-- Order purpose (what an order was for), creator links and shipment status. Additive only.

alter table orders add column purpose text not null default 'sale' check (purpose in ('sale','influencer','ugc','giveaway','friends_family','other_gift'));
alter table orders add column purpose_source text not null default 'default' check (purpose_source in ('default','auto','tag','manual'));
alter table orders add column influencer_id int references influencers(id) on delete set null;
alter table orders add column shipment_status text;
alter table orders add column shipment_status_at timestamptz;
alter table orders add column classified_at timestamptz;
create index orders_purpose on orders(purpose);

alter table transactions add column influencer_id int references influencers(id) on delete set null;
