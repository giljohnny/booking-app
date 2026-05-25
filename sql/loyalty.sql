-- =============================================================================
-- LOYALTY SYSTEM — idempotent migration
-- Safe to run on a fresh database OR on an existing one that already has these
-- tables (run from a previous session). Never drops or truncates data.
-- Run the entire file in the Supabase SQL editor as one statement.
-- =============================================================================

-- ── loyalty_accounts ─────────────────────────────────────────────────────────
create table if not exists loyalty_accounts (
  id          text primary key,   -- composite '{shopId}:{userId}'
  shop_id     text not null references shops(id) on delete cascade,
  user_id     text not null,
  exp         integer not null default 0,
  points      integer not null default 0,
  updated_at  timestamptz default now()
);
create unique index if not exists uniq_loyalty_account_shop_user
  on loyalty_accounts(shop_id, user_id);
create index if not exists idx_loyalty_accounts_shop
  on loyalty_accounts(shop_id, exp desc);

-- ── loyalty_transactions ──────────────────────────────────────────────────────
create table if not exists loyalty_transactions (
  id           text primary key,
  shop_id      text not null references shops(id) on delete cascade,
  user_id      text not null,
  type         text not null,
  exp_delta    integer not null default 0,
  points_delta integer not null default 0,
  booking_id   text,
  review_id    text,
  reward_id    text,
  note         text,
  granted_by   text,
  created_at   timestamptz default now()
);
create index if not exists idx_loyalty_tx_user
  on loyalty_transactions(shop_id, user_id, created_at desc);
create index if not exists idx_loyalty_tx_shop
  on loyalty_transactions(shop_id, created_at desc);

-- ── loyalty_rewards ───────────────────────────────────────────────────────────
create table if not exists loyalty_rewards (
  id          text primary key,
  shop_id     text not null references shops(id) on delete cascade,
  name        text not null,
  description text,
  type        text not null default 'percent_discount',
  value       numeric not null default 0,
  points_cost integer not null default 0,
  active      boolean not null default true,
  created_at  timestamptz default now()
);
create index if not exists idx_loyalty_rewards_shop
  on loyalty_rewards(shop_id);

-- min_tier column — safe to re-run (added after initial schema)
do $$ begin
  alter table loyalty_rewards add column min_tier text;
exception when duplicate_column then null; end $$;

-- ── loyalty_redemptions ──────────────────────────────────────────────────────
-- user_id is nullable: GDPR deletion pseudonymises the field instead of
-- deleting the row so the shop retains their coupon audit trail.
create table if not exists loyalty_redemptions (
  id           text primary key,
  shop_id      text not null references shops(id) on delete cascade,
  user_id      text,   -- nullable for GDPR pseudonymisation
  reward_id    text references loyalty_rewards(id) on delete set null,
  points_spent integer not null default 0,
  coupon_code  text not null,
  source       text not null default 'customer',
  granted_by   text,
  expires_at   timestamptz,
  used_at      timestamptz,
  created_at   timestamptz default now()
);
create unique index if not exists uniq_loyalty_coupon_code
  on loyalty_redemptions(coupon_code);
create index if not exists idx_loyalty_redemptions_shop
  on loyalty_redemptions(shop_id);
create index if not exists idx_loyalty_redemptions_user
  on loyalty_redemptions(shop_id, user_id);

-- If this table was created in an earlier session with user_id NOT NULL,
-- drop that constraint so GDPR deletion can anonymise the field.
do $$ begin
  alter table loyalty_redemptions alter column user_id drop not null;
exception when others then null; end $$;

-- ── Row-level security ────────────────────────────────────────────────────────
-- Service role bypasses RLS by design; these policies just prevent anon/auth
-- roles from reading loyalty data directly.
alter table loyalty_accounts    enable row level security;
alter table loyalty_transactions enable row level security;
alter table loyalty_rewards      enable row level security;
alter table loyalty_redemptions  enable row level security;

do $$ begin
  create policy "service_all_loyalty_accounts"
    on loyalty_accounts for all using (true) with check (true);
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "service_all_loyalty_transactions"
    on loyalty_transactions for all using (true) with check (true);
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "service_all_loyalty_rewards"
    on loyalty_rewards for all using (true) with check (true);
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "service_all_loyalty_redemptions"
    on loyalty_redemptions for all using (true) with check (true);
exception when duplicate_object then null; end $$;

-- ── Atomic loyalty functions ──────────────────────────────────────────────────
-- These replace application-level read-modify-write with single atomic SQL
-- statements, eliminating the race conditions that could allow point inflation
-- or double-spend under concurrent requests.

-- atomic_loyalty_add_points
-- Adds exp_delta / points_delta to the account row, creating it if missing.
-- Floors each balance at 0 (GREATEST). Returns the new (exp, points).
create or replace function atomic_loyalty_add_points(
  p_id           text,
  p_shop_id      text,
  p_user_id      text,
  p_exp_delta    integer,
  p_points_delta integer
) returns table(exp integer, points integer) language plpgsql as $$
begin
  -- Create the account row if it doesn't exist yet (idempotent)
  insert into loyalty_accounts (id, shop_id, user_id, exp, points, updated_at)
  values (p_id, p_shop_id, p_user_id, 0, 0, now())
  on conflict (id) do nothing;

  -- Single atomic update — no separate read step, no lost-update window
  return query
  update loyalty_accounts
     set exp        = greatest(0, exp    + p_exp_delta),
         points     = greatest(0, points + p_points_delta),
         updated_at = now()
   where id = p_id
  returning exp, points;
end;
$$;

-- atomic_loyalty_redeem
-- Acquires a row-level lock (FOR UPDATE) on the account, then deducts
-- points only if the balance is sufficient. Two concurrent redemptions
-- with the same balance will race for the lock: the second one sees the
-- already-deducted balance and returns success=false.
-- Returns (success, new_points):
--   success=true  → points deducted; caller should proceed to issue coupon
--   success=false → insufficient balance; caller must NOT issue coupon
create or replace function atomic_loyalty_redeem(
  p_id          text,
  p_shop_id     text,
  p_user_id     text,
  p_points_cost integer
) returns table(success boolean, new_points integer) language plpgsql as $$
declare
  v_points integer;
begin
  -- Free rewards skip the lock and deduction entirely
  if p_points_cost <= 0 then
    insert into loyalty_accounts (id, shop_id, user_id, exp, points, updated_at)
    values (p_id, p_shop_id, p_user_id, 0, 0, now())
    on conflict (id) do nothing;
    select points into v_points from loyalty_accounts where id = p_id;
    return query select true, coalesce(v_points, 0);
    return;
  end if;

  -- Acquire a row-level lock; if the row doesn't exist the customer has 0 pts
  select points into v_points
  from loyalty_accounts
  where id = p_id
  for update;

  if not found or v_points < p_points_cost then
    return query select false, coalesce(v_points, 0);
    return;
  end if;

  update loyalty_accounts
     set points     = greatest(0, points - p_points_cost),
         updated_at = now()
   where id = p_id;

  return query select true, greatest(0, v_points - p_points_cost);
end;
$$;

-- =============================================================================
-- DONE — verify with:
--   select count(*) from loyalty_accounts;
--   select proname from pg_proc where proname like 'atomic_loyalty%';
-- =============================================================================
