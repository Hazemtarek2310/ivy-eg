-- Index for the shipments board, which joins courier rows to orders on every dashboard load. Additive only.
create index courier_shipments_order on courier_shipments(order_id);
