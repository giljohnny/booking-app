-- =============================================================================
-- PER-SHOP MARKETING CONSENT — idempotent migration
-- Safe to run on a fresh database OR on one that already has this table.
-- Never drops or truncates data. Run the whole file in the Supabase SQL editor.
--
-- Why: the platform uses ONE global user identity (the `users` table) shared
-- across every shop, but marketing consent is a per-business decision — opting
-- in to Shop X's marketing must NOT opt the customer in to Shop Y's. This table
-- moves consent from the global `users.marketing_consent` column to a per-shop
-- record. The old column is kept as a legacy fallback for un-migrated rows; the
-- app reads/writes this table when it exists and falls back to the column when
-- it does not, so deploy order (code vs. migration) does not matter.
-- =============================================================================

create table if not exists shop_marketing_consent (
  shop_id     text not null references shops(id) on delete cascade,
  user_id     text not null,
  consent     boolean not null default false,
  updated_at  timestamptz not null default now(),
  primary key (shop_id, user_id)
);

create index if not exists idx_shop_marketing_consent_shop
  on shop_marketing_consent(shop_id);

-- Row-level security: service-key access only (matches the loyalty tables).
alter table shop_marketing_consent enable row level security;
