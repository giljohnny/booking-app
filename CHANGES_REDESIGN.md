# Brand + Manager Panel Redesign — May 2026

A focused pass on identity, palette consistency, and the rewards/loyalty
flow. Every existing capability is preserved; the changes below are
visual + one new feature (QR coupon redemption).

## 1 · Identity — new monogram (horizon-only)

**Why:** the previous monogram tucked a lowercase "g" inside the capital G,
which read as a smudge at favicon scale and never made the "horizon and
gulls" idea pop.

**Files replaced** (same paths, new content — no reference updates needed):
- `public-landing/assets/gtrec-monogram.svg` — new SVG (ink + Aegean horizon)
- `public-landing/assets/gtrec-monogram.png` — rasterized 1200×1200
- `public-landing/assets/gtrec-mark.svg` — refined gulls/horizon mark
- `public-landing/assets/gtrec-mark.png` — rasterized 960×640
- `public-landing/assets/gtrec-logo-primary-dark.svg` — wordmark lockup
- `public-landing/assets/gtrec-logo-primary-light.svg` — wordmark lockup

The wordmark + tagline stay identical; only the symbol changed.

## 2 · Palette — Aegean across the product

**Why:** the brand sheet specifies Aegean (`#7CD4D4`) / Deep Sea (`#4FB3B3`)
/ Ink (`#0A0A0D`) / Foam (`#F5F5F2`). The app code was using a deep purple
(`#3a1bb1`) as its sole accent — visibly different from the marketing site.
Brand now reads as one system.

**Where the swap happened** (the existing `--purple` variables now hold
teal values, so every downstream rule still cascades correctly):
- `public/app.css` — root token swap (purple → `#2D8F8F` and friends)
- `public-landing/index.html` — same token swap inline
- Hardcoded `rgba(58,27,177,…)` / `rgba(74,58,134,…)` / hex `#3a1bb1` /
  `#7c5af7` in `my-bookings.html`, `staff.html`, `book.html`,
  `analytics.js`, `settings.js` → mechanically replaced with the Aegean
  equivalents (`rgba(124,212,212,…)` / `rgba(45,143,143,…)` / `#2D8F8F` /
  `#7CD4D4`)
- `<meta name="theme-color">` across all twelve customer/staff HTML files
  → `#0A0A0D` (ink) instead of the old `#1a1244` (deep purple)

## 3 · Landing page

- New `<svg>` horizon mark next to the wordmark in the top nav — first
  surface where visitors actually see your symbol.
- Palette aligned to the brand sheet (see §2).
- Hero copy and SEO blocks unchanged; JSON-LD blocks unchanged; FAQ,
  services grid, live product preview, SAP roles, contact — all unchanged.

## 4 · Rewards · QR coupon redemption (new feature)

**The flow:** the customer holds an unredeemed coupon in their wallet.
Their Rewards screen now renders a scannable QR per coupon. In the staff
panel, **Rewards → ⌬ Redeem** opens a live camera viewport. Scan the QR,
the coupon is decoded, validated and marked redeemed atomically. The
result card shows the customer name, the reward, and confirms the strike.

### New endpoints
- `POST /staff/api/loyalty/consume-coupon` — **already existed**; now
  returns `customerName`, `customerEmail`, and a `reward` object in
  addition to the previous fields. Backward-compatible (only adds fields).
- `DELETE /staff/api/loyalty/coupon/:code` — **new**, admin-only void of an
  unredeemed coupon. Requires a `{ reason }` body and writes a
  `coupon_voided` row to `loyalty_transactions` for audit.
- `GET /staff/api/loyalty/customer-coupons/:userId` — **new**, returns
  the same shape as `getLoyaltyRedemptions`; lets the manager inspect a
  single customer's coupons for striking off / voiding.

### New `lib/db.js` function
- `voidLoyaltyCoupon(shopId, code, { reason, staffId })` — marks the
  coupon used, logs a `coupon_voided` transaction. Refuses to void a
  coupon that has already been redeemed (409 on race).

### Customer-side (`public/rewards.html`)
- Loads `qrcode-generator@1.4.4` from unpkg (already allowed by CSP).
- "My Coupons" tab now renders each unused coupon as a card with a
  scannable QR plus the human-readable code (kept for accessibility and
  manual fallback).

### Staff-side (`public/staff.html` + `public/js/staff/loyalty.js`)
- New inner sub-tab `⌬ Redeem` (first in the Rewards pane).
- Live QR scanner using `jsQR@1.4.0` from unpkg (no DOM injection from
  the lib — we own the `<video>` and overlay). Falls back to
  `navigator.mediaDevices.getUserMedia` errors gracefully.
- Manual code input for offline / no-camera situations.
- Result card with three states: ok / err / already-used.
- In-session "Recent redemptions" list for quick reference during a busy
  hour.
- Camera auto-stops when the user switches sub-tab, the page tab loses
  focus, or visibility changes. No permission indicator left dangling.

## 5 · No-op / preserved

- All existing routes, all existing functions, the loyalty SQL schema,
  the customer auth flow, the booking flow, the multi-tenant guard,
  CSP rules, GDPR exports, the i18n attributes — untouched.
- The customer booking site (`book.html` and the bottom-tab portal) has
  the palette pulled in by the `--purple` token swap and nothing else.

## Files touched (summary)

```
public-landing/index.html              palette + brand mark in nav
public-landing/assets/                 6 new logo files (SVG + PNG)
public/app.css                         root token swap
public/staff.html                      Redeem sub-tab + CSS + jsQR script tag + theme color
public/rewards.html                    QR card per coupon + qrcode-generator script
public/my-bookings.html                hardcoded purple swap + theme color
public/book.html                       hardcoded purple swap + theme color
public/{index,login,account,...}.html  theme-color meta update only
public/js/staff/loyalty.js             new redeem panel logic
public/js/staff/analytics.js           bar colors → teal
public/js/staff/settings.js            default brand color picker
routes/admin.js                        2 new loyalty endpoints, enriched consume-coupon
lib/db.js                              voidLoyaltyCoupon() added + exported
```

## Operator checklist before deploy

1. No new SQL migration needed. The `coupon_voided` transaction type
   reuses the existing `loyalty_transactions.type` text column.
2. Confirm CSP still allows `https://unpkg.com` in `scriptSrc` (it
   already does — see `server.js` line ~89). Two new tiny libs load
   from there:
   - `jsqr@1.4.0` (staff Redeem scanner, ~45 kB)
   - `qrcode-generator@1.4.4` (customer wallet QR, ~20 kB)
3. Camera access on `/staff` requires HTTPS in production (already in
   place via your existing TLS). On `localhost` the browser allows it
   without TLS for development.
4. After deploy, give browsers a hard refresh — the favicon updates
   are cached aggressively by Chrome/Safari.
