-- All money columns are BIGINT piastres (1 EGP = 100). All business dates are Cairo dates.

create table settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

create table partners (
  id serial primary key,
  name text not null,
  email text,
  phone text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- A share plan says "from this date, ownership is split like this". Items sum to 10000 basis points.
create table share_plans (
  id serial primary key,
  effective_from date not null unique,
  note text,
  created_at timestamptz not null default now()
);

create table share_plan_items (
  plan_id int not null references share_plans(id) on delete cascade,
  partner_id int not null references partners(id),
  bp int not null check (bp >= 0 and bp <= 10000),
  primary key (plan_id, partner_id)
);

create table users (
  id serial primary key,
  email text not null unique,
  name text not null,
  password_hash text not null,
  role text not null check (role in ('owner','partner','staff','viewer')),
  partner_id int references partners(id),
  totp_secret text,
  active boolean not null default true,
  must_change_password boolean not null default false,
  last_login_at timestamptz,
  created_at timestamptz not null default now()
);

create table sessions (
  id text primary key,
  user_id int not null references users(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  ip text,
  user_agent text
);

create table accounts (
  id serial primary key,
  name text not null,
  kind text not null check (kind in ('bank','instapay','wallet','cash','courier','card','other')),
  holder_partner_id int references partners(id),
  opening_balance bigint not null default 0,
  opening_date date,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- pnl_type: opex = operating expense in P&L, inventory = stock purchase (P&L sees it through COGS), cogs = direct cost booked straight to COGS, excluded = not in P&L
create table categories (
  id serial primary key,
  name text not null unique,
  color text not null default '#6b7280',
  pnl_type text not null default 'opex' check (pnl_type in ('opex','inventory','cogs','excluded')),
  monthly_budget bigint,
  active boolean not null default true,
  sort int not null default 0
);

create table vendors (
  id serial primary key,
  name text not null unique,
  kind text,
  phone text,
  notes text
);

create table recurring (
  id serial primary key,
  description text not null,
  category_id int references categories(id),
  amount bigint not null check (amount > 0),
  day_of_month int not null default 1 check (day_of_month between 1 and 28),
  paid_by_partner_id int references partners(id),
  account_id int references accounts(id),
  vendor_id int references vendors(id),
  start_month text not null,
  end_month text,
  last_generated text,
  active boolean not null default true
);

-- One ledger for every movement of money.
-- kind:
--   expense     business cost; paid from account_id OR by partner_id personally
--   income      other income into account_id (not Shopify sales)
--   sale        sales cash received into account_id (e.g. courier payout of COD)
--   capital_in  partner_id puts money into account_id
--   withdrawal  money from account_id to partner_id (drawings, reimbursement, profit payout)
--   settlement  partner_id pays to_partner_id directly
--   transfer    account_id -> to_account_id
create table transactions (
  id serial primary key,
  kind text not null check (kind in ('expense','income','sale','capital_in','withdrawal','settlement','transfer')),
  subtype text,
  date date not null,
  amount bigint not null check (amount > 0),
  description text,
  category_id int references categories(id),
  vendor_id int references vendors(id),
  account_id int references accounts(id),
  to_account_id int references accounts(id),
  partner_id int references partners(id),
  to_partner_id int references partners(id),
  status text not null default 'approved' check (status in ('approved','pending','rejected')),
  approved_by int references users(id),
  approved_at timestamptz,
  recurring_id int references recurring(id),
  reference text,
  notes text,
  created_by int references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint expense_payer check (kind <> 'expense' or ((account_id is null) <> (partner_id is null))),
  constraint capital_shape check (kind <> 'capital_in' or (partner_id is not null and account_id is not null)),
  constraint withdrawal_shape check (kind <> 'withdrawal' or (partner_id is not null and account_id is not null)),
  constraint settlement_shape check (kind <> 'settlement' or (partner_id is not null and to_partner_id is not null and partner_id <> to_partner_id)),
  constraint transfer_shape check (kind <> 'transfer' or (account_id is not null and to_account_id is not null and account_id <> to_account_id)),
  constraint inflow_shape check (kind not in ('income','sale') or account_id is not null)
);
create index transactions_date on transactions(date) where deleted_at is null;
create index transactions_kind on transactions(kind) where deleted_at is null;

create table attachments (
  id serial primary key,
  transaction_id int references transactions(id) on delete cascade,
  entity text,
  entity_id int,
  filename text not null,
  stored_name text not null,
  mime text not null,
  size int not null,
  uploaded_by int references users(id),
  created_at timestamptz not null default now()
);

create table audit_log (
  id bigserial primary key,
  user_id int references users(id),
  action text not null,
  entity text not null,
  entity_id text,
  data jsonb,
  ip text,
  at timestamptz not null default now()
);
create index audit_log_at on audit_log(at desc);
