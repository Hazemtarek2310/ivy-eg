-- A blank fee or return-fee cell on a courier statement is unknown (NULL), not 0. Relaxes the two columns only:
-- existing rows keep their values, and "0" typed in a statement is still stored as 0. Additive.
alter table courier_shipments alter column fee drop not null;
alter table courier_shipments alter column fee drop default;
alter table courier_shipments alter column return_fee drop not null;
alter table courier_shipments alter column return_fee drop default;
