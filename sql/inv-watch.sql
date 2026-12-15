-- Adjustment & Hold Watch -- tables.
-- Run once in the Supabase SQL editor BEFORE the first sync.
-- NEW TABLES ONLY. Nothing existing is altered, and no existing table
-- is read or written by this script.

-- 1. Every inventory transaction line from the Acumatica GI
--    "LM Planner Inventory Transactions" (GI641760).
create table if not exists public.inv_transactions (
  id            text primary key,            -- doc type :: ref nbr :: line
  ref_nbr       text not null,
  line_nbr      text not null,
  doc_type      text,
  tran_type     text,
  kind          text,                        -- engine class: adjustment | transfer | po | production | sales | manual_receipt | manual_issue
  tran_date     date,
  branch        text,
  pn            text not null,
  warehouse     text,
  location      text,
  to_warehouse  text,
  to_location   text,
  qty           numeric not null default 0,  -- always positive
  direction     smallint not null default 0, -- +1 in, -1 out
  uom           text,
  unit_cost     numeric,
  ext_cost      numeric,
  reason_code   text,
  line_desc     text,
  po_receipt    text,
  so_nbr        text,
  shipment_nbr  text,
  released      boolean,
  status        text,
  source_module text,
  source_ref    text,
  doc_desc      text,
  pi_ref        text,
  created_by    text,
  created_on    timestamptz,
  synced_at     timestamptz not null default now()
);
create index if not exists inv_transactions_pn_date on public.inv_transactions (pn, tran_date);
create index if not exists inv_transactions_date    on public.inv_transactions (tran_date);
create index if not exists inv_transactions_kind    on public.inv_transactions (kind, tran_date);
create index if not exists inv_transactions_ref     on public.inv_transactions (ref_nbr);

-- 2. One row per flagged adjustment or hold move.
create table if not exists public.inv_watch_flags (
  key            text primary key,           -- ref nbr :: pn :: ADJ | HOLD
  pn             text not null,
  type           text not null,              -- ADJ_IN | ADJ_OUT | HOLD_IN | STUCK (no document: stock in no usable location)
  ref_nbr        text not null,
  tran_date      date,
  created_on     timestamptz,
  created_by     text,
  qty            numeric,
  value          numeric,
  location       text,
  from_location  text,
  to_location    text,
  reason_code    text,
  line_desc      text,
  pi_ref         text,
  verdict        text,
  confidence     text,
  ask            text,
  split          jsonb,
  evidence       jsonb,
  status         text not null default 'open',   -- open | emailed | answered | closed
  emailed_at     timestamptz,
  emailed_by     text,
  followup_count integer not null default 0,
  reason         text,                           -- inventory's answer: WHY
  answered_at    timestamptz,
  answered_by    text,
  fixed_at       timestamptz,                    -- set by the sync when Acumatica shows the fix
  fixed_how      text,
  activity       jsonb,                          -- what touched the part since
  closed_at      timestamptz,
  closed_by      text,
  closed_how     text,                           -- fixed | explained
  first_seen_at  timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists inv_watch_flags_status on public.inv_watch_flags (status, tran_date);
create index if not exists inv_watch_flags_pn     on public.inv_watch_flags (pn);

-- 3. Sync cursor + settings for the watch (one row per key).
create table if not exists public.inv_watch_state (
  key        text primary key,
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Row level security: the browser may READ. Every write goes through
-- the Netlify functions with the service role (which bypasses RLS).
alter table public.inv_transactions enable row level security;
alter table public.inv_watch_flags  enable row level security;
alter table public.inv_watch_state  enable row level security;

drop policy if exists inv_transactions_anon_select on public.inv_transactions;
create policy inv_transactions_anon_select on public.inv_transactions for select to anon using (true);
drop policy if exists inv_watch_flags_anon_select on public.inv_watch_flags;
create policy inv_watch_flags_anon_select on public.inv_watch_flags for select to anon using (true);
drop policy if exists inv_watch_state_anon_select on public.inv_watch_state;
create policy inv_watch_state_anon_select on public.inv_watch_state for select to anon using (true);

-- 4. Inbox for the daily email. The scheduled task that sends the email
--    and reads inventory's replies only INSERTS here; the sync applies
--    each row to its flag through the same rules as the tab.
create table if not exists public.inv_watch_inbox (
  id           bigint generated always as identity primary key,
  action       text not null,              -- emailed | followup | answer | (task bookkeeping: digest_drafted, digest_sent, reply_seen)
  flag_key     text,
  text         text,                       -- the reason, in inventory's words; or JSON for bookkeeping rows
  by           text,
  source       text,                       -- Outlook message id, when there is one
  created_at   timestamptz not null default now(),
  processed_at timestamptz,
  result       text
);
create index if not exists inv_watch_inbox_open on public.inv_watch_inbox (processed_at, action);
create index if not exists inv_watch_inbox_source on public.inv_watch_inbox (source);
alter table public.inv_watch_inbox enable row level security;
drop policy if exists inv_watch_inbox_anon_select on public.inv_watch_inbox;
create policy inv_watch_inbox_anon_select on public.inv_watch_inbox for select to anon using (true);

-- 5. Stock that is in the building but in no usable location (hold, mostly).
--    Built from part_locations, which the inventory sync already fills:
--      physical     warehouse on-hand (the __warehouse__ row)
--      usable       sum of the locations the inventory sync lists for the part
--      stuck        physical - usable, never more than physical - available
--      hold_ledger  net of every transaction line at a hold location
--      last_in_*    the latest transfer into hold (date, document, user,
--                   from-location, to-location)
--    The hold locations are named here and in the partial index; if the
--    list in config.holdLocations changes, change both.
create index if not exists inv_transactions_hold on public.inv_transactions (pn, tran_date)
  where upper(location) in ('INVHOLD','LMHOLD');

create or replace view public.inv_watch_stuck with (security_invoker = true) as
with wh as (select pn, sum(qty) as physical from public.part_locations where location = '__warehouse__' group by pn),
usable as (select pn, sum(qty) as usable from public.part_locations where location <> '__warehouse__' group by pn),
hold as (select pn, sum(direction * qty) as hold_ledger from public.inv_transactions
         where upper(location) in ('INVHOLD','LMHOLD') and released is not false group by pn),
-- the last move into hold from a usable location (not hold to hold)
-- last_in_from / last_in_to: where that move came from and went to, so an
-- email can say "600 in INVHOLD, moved from LM0417 on 12/14"
last_in as (select distinct on (t.pn) t.pn, t.tran_date as last_in_date, t.ref_nbr as last_in_ref, t.created_by as last_in_by,
                   t.location as last_in_to,
                   (select o.location from public.inv_transactions o
                     where o.ref_nbr = t.ref_nbr and o.pn = t.pn and o.direction = -1 limit 1) as last_in_from
            from public.inv_transactions t
            where upper(t.location) in ('INVHOLD','LMHOLD') and t.direction = 1 and t.kind = 'transfer' and t.released is not false
              and not exists (select 1 from public.inv_transactions o
                              where o.ref_nbr = t.ref_nbr and o.pn = t.pn and o.direction = -1
                                and upper(o.location) in ('INVHOLD','LMHOLD'))
            order by t.pn, t.tran_date desc, t.created_on desc nulls last),
x as (select w.pn, w.physical, coalesce(u.usable, 0) as usable,
             least(w.physical - coalesce(u.usable, 0),
                   w.physical - greatest(coalesce(nullif(p.data->>'onHand', '')::numeric, 0), 0)) as stuck
      from wh w left join usable u using (pn) left join public.parts p on p.pn = w.pn),
-- how many parts have a warehouse row in this snapshot: the inventory sync
-- deletes and re-inserts part_locations every two minutes, and a reader
-- uses this count to tell a partial read from a complete one
meta as (select count(*) as sentinels from wh)
select x.pn, x.physical, x.usable, x.stuck, coalesce(h.hold_ledger, 0) as hold_ledger, li.last_in_date, li.last_in_ref, li.last_in_by, m.sentinels,
       li.last_in_from, li.last_in_to
from x cross join meta m left join hold h using (pn) left join last_in li using (pn)
where x.stuck > 0;

grant select on public.inv_watch_stuck to anon, authenticated;
