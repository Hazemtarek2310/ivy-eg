-- WhatsApp confirmation and marketing message trees, plus inbound conversations.

create table wa_trees (
  id text primary key,
  name text not null,
  kind text not null check (kind in ('confirmation', 'marketing')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table wa_nodes (
  id text primary key,
  tree_id text not null references wa_trees(id) on delete cascade,
  body text not null,
  sort int not null default 0,
  is_root boolean not null default false
);
create index wa_nodes_tree on wa_nodes(tree_id);

create table wa_choices (
  id text primary key,
  node_id text not null references wa_nodes(id) on delete cascade,
  label text not null,
  action text not null check (action in ('next', 'confirm', 'decline', 'end')),
  next_node_id text references wa_nodes(id) on delete set null,
  sort int not null default 0
);
create index wa_choices_node on wa_choices(node_id);

create table wa_conversations (
  id text primary key,
  phone text not null,
  order_id text references orders(id) on delete set null,
  tree_id text references wa_trees(id) on delete set null,
  node_id text,
  status text not null default 'open',
  last_wa_message_id text,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index wa_conversations_phone on wa_conversations(phone);
create index wa_conversations_status on wa_conversations(status);
create index wa_conversations_order on wa_conversations(order_id);

create table wa_messages (
  id text primary key,
  conversation_id text not null references wa_conversations(id) on delete cascade,
  direction text not null check (direction in ('out', 'in')),
  body text,
  wa_id text,
  payload jsonb,
  created_at timestamptz not null default now()
);
create index wa_messages_conv on wa_messages(conversation_id);

create table wa_shipments (
  id text primary key,
  conversation_id text references wa_conversations(id) on delete set null,
  order_id text,
  courier_ok boolean,
  courier_ref text,
  courier_error text,
  shopify_ok boolean,
  shopify_error text,
  created_at timestamptz not null default now()
);
