-- Keep the exact request text: jsonb re-orders keys, and a retry must resend byte-identical input
-- with its idempotency key.
alter table pack_stock_batches alter column request type text using request::text
