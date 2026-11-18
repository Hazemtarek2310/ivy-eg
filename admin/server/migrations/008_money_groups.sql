-- Rows recorded together share a group_id and are shared between partners as ONE movement:
--   subtype 'split'     one expense paid from several sources (e.g. Partner 1 2,000 + Bank 1,000)
--   subtype 'top_up'    "even up": partners who are behind put money into the brand
--   subtype 'pay_back'  "even up": the brand pays back partners who are ahead
--   subtype 'profit'    a profit payout split by shares
-- All rows of a group have the same kind, date and approval state (checked in Partners → Books check).
alter table transactions add column group_id text;
create index transactions_group on transactions(group_id) where group_id is not null;
