-- Partner deals: each creator can earn a commission on the sales made with their discount code.
-- commission_bp: commission in basis points (1000 = 10%). discount_bp: the code's discount, for display (1000 = 10% off).
alter table influencers add column if not exists commission_bp int not null default 0 check (commission_bp between 0 and 10000);
alter table influencers add column if not exists discount_bp int check (discount_bp between 0 and 10000);

-- Categories can carry a fixed key so the code can find them even after an owner renames them.
alter table categories add column if not exists key text unique;
insert into categories(name, color, pnl_type, sort, key) values ('Partner commission', '#6b7280', 'opex', 50, 'partner_commission')
  on conflict (name) do update set key = 'partner_commission';
