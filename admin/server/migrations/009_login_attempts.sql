-- Failed sign-in attempts, kept in the database so the limit holds across every server instance
-- (on Vercel each instance has its own memory).
create table login_attempts (
  key text primary key,
  count integer not null default 0,
  first_at timestamptz not null default now()
);
