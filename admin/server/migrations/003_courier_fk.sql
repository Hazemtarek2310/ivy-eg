-- Deleting an order (e.g. removing sample data) keeps the courier shipment and just unlinks it.
alter table courier_shipments drop constraint courier_shipments_order_id_fkey;
alter table courier_shipments add constraint courier_shipments_order_id_fkey foreign key (order_id) references orders(id) on delete set null;
