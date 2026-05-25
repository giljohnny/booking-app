# Manager Panel Layout Rebuild — v2 (May 2026)

Second pass. The first pass swapped colors only; this one rebuilds the
admin/staff layout to a real sidebar dashboard while keeping every
existing capability and every existing route.

## TL;DR for the operator

| Area | What changed | Files |
| --- | --- | --- |
| Staff top bar | Purple gradient → ink (`#0A0A0D`); brand horizon mark added next to the shop name | `public/staff.html` |
| Staff tabs | Horizontally-scrolling strip on mobile **kept**; on ≥1024 px screens it becomes a left sidebar (220 px wide) via CSS Grid, grouped under Today / Shop / Growth / Admin | `public/staff.html` |
| Overview pane | **New default landing**: greeting, 4 KPIs (today's bookings, day revenue estimate, waitlist queue, 30-day rating), today's schedule, "next up" list | `public/staff.html`, `public/js/staff/overview.js`, `public/js/staff/main.js` |
| Rewards | New ⌬ Redeem sub-tab with QR scanner + manual entry + result card + recent-redemptions log | `public/staff.html`, `public/js/staff/loyalty.js` |
| Customer wallet | Every unredeemed coupon now renders as a scannable QR card | `public/rewards.html` |
| Backend | Two new endpoints + an enriched response | `routes/admin.js`, `lib/db.js` |
| Brand | New horizon-only monogram replaces the small-g-in-G mark | `public-landing/assets/*` |
| Palette | Purple `#3a1bb1` → Aegean `#2D8F8F` everywhere in the app code (the brand sheet's actual color); the legacy `--purple` token still exists so all downstream rules cascade unchanged | `public/app.css`, `public-landing/index.html`, several pages |

## What I did NOT touch

- Any backend route URL or contract (one new field added to
  `consume-coupon`, two new endpoints added — none renamed, none removed).
- Any database schema. The `coupon_voided` transaction type slots into
  the existing `loyalty_transactions.type` text column.
- The mobile barber portal layout. The sidebar only kicks in at ≥1024 px;
  below that the existing scroll-tab strip is unchanged so a barber on
  their phone gets the same UX they have today.
- Shop-level `brandColor`. Existing shops keep whatever accent they
  chose (Elite Cuts is purple — that's their setting, not GTREC's).
  Only the default fallback was updated to Aegean for new shops.

## Layout detail: how the sidebar works

The grid is implemented purely in CSS. The HTML is the same `<div class="app">`
with a `<header>`, a `<nav class="staff-tabs">`, and a bunch of
`<section class="pane">` siblings — no React, no template rewrite.

```css
@media (min-width: 1024px) {
  .app {
    display: grid;
    grid-template-columns: 220px 1fr;
    grid-template-rows: auto 1fr;
    max-width: 1400px;
  }
  .staff-top { grid-column: 1 / -1; }
  .staff-tabs {
    grid-column: 1; grid-row: 2;
    flex-direction: column; align-items: stretch;
    /* + sticky, scroll, etc. */
  }
  .pane { grid-column: 2; grid-row: 2; }
}
```

So all `.pane` siblings land in the same right-column slot, and the
existing `main.js` `display:none` / `display:block` switcher continues
to work without any modification.

## Overview pane behaviour

Pulls data client-side from existing endpoints, so no new backend route
was needed:

- `GET /staff/api/bookings?date=<today>` → today's bookings, used for the
  count, the revenue estimate (price × non-cancelled), the schedule list,
  and the "next up" list (next 5 starting at or after `HH:MM`).
- `GET /staff/api/services` → price table for the revenue estimate.
- `GET /staff/api/waitlist` → waitlist queue length.
- `GET /staff/api/reviews-overview` → 30-day shop average rating.

The barber-scope authorization on these endpoints is already in place
(`requireStaff`), so non-admins seeing the Overview just see numbers for
their own bookings — which is the right behaviour.

## Rewards · QR redemption (carried over from v1)

- `POST /staff/api/loyalty/consume-coupon` — existing endpoint; response
  now includes `customerName`, `customerEmail`, and a `reward` object.
  Backward-compatible.
- `DELETE /staff/api/loyalty/coupon/:code` — **new**, admin-only void.
  Requires `{ reason }` in body; writes a `coupon_voided` row to
  `loyalty_transactions` for audit.
- `GET /staff/api/loyalty/customer-coupons/:userId` — **new**, returns a
  customer's coupons for the Customers sub-tab.
- `lib/db.voidLoyaltyCoupon(shopId, code, { reason, staffId })` —
  marks unused coupons used + logs a `coupon_voided` transaction.

Customer side: `public/rewards.html` loads `qrcode-generator@1.4.4` from
unpkg and renders each unused coupon as a QR card.

Staff side: `public/staff.html` loads `jsqr@1.4.0` for pure-JS QR
decoding. The new Redeem panel:
- Camera viewport with overlay + scanline animation.
- Auto-stops when the user switches tabs, hides the page, or the page
  loses focus — no orange dot left dangling in the address bar.
- Manual code input fallback (no-camera situations).
- Result card with three states: ok / err / already-used.
- In-session "Recent redemptions" log.

## Files touched

```
public-landing/index.html                          — palette + brand mark in nav
public-landing/assets/gtrec-mark.{svg,png}         — new horizon-only mark
public-landing/assets/gtrec-monogram.{svg,png}     — app-icon variant
public-landing/assets/gtrec-logo-primary-{dark,light}.svg
public/app.css                                     — root token swap
public/staff.html                                  — sidebar grid + Overview + Redeem
public/js/staff/main.js                            — Overview wired as default
public/js/staff/overview.js                        — NEW
public/js/staff/loyalty.js                         — QR scanner + result + recent list
public/js/staff/analytics.js                       — bar colors → teal
public/js/staff/settings.js                        — default brand color → #2D8F8F
public/rewards.html                                — QR card per coupon
public/{my-bookings,book,index,login,…}.html       — theme-color meta update
routes/admin.js                                    — 2 new endpoints + enriched response
lib/db.js                                          — voidLoyaltyCoupon() added & exported
```

## Operator checklist

1. No SQL migration. The `coupon_voided` row uses the existing column.
2. CSP already allows `https://unpkg.com` in `scriptSrc` (server.js line ~89).
   The new client deps load from there: `jsqr@1.4.0` (~45 kB) and
   `qrcode-generator@1.4.4` (~20 kB).
3. Camera access on `/staff` requires HTTPS in production. `localhost`
   is exempt by browsers for development.
4. Hard-refresh after deploy — Chrome/Safari cache favicons aggressively.
5. Existing shops keep their saved `brandColor`. To force everyone to
   the new Aegean default, run a one-off `UPDATE shop_config SET brand_color = NULL`.
