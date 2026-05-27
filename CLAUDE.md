# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm start                 # production server
npm run dev               # nodemon dev server (auto-restart)
npm test                  # smoke tests (no DB needed)
npm run test:integration  # integration tests against a running server
TEST_BASE_URL=https://staging.example.com npm run test:integration
```

Tests use Node's built-in `node:test` runner — no Jest/Mocha.

## Required environment variables

| Variable | Purpose |
|---|---|
| `SUPABASE_URL` + `SUPABASE_SERVICE_KEY` | Database access (required) |
| `SESSION_SECRET` | Required in production — server exits without it |
| `DATABASE_URL` | Postgres for persistent sessions (strongly recommended) |
| `SHOP_ID` | Default shop id for unauthenticated traffic |
| `APP_URL` | Public origin — used in email links and CORS |
| `RESEND_API_KEY` or `EMAIL_USER`+`EMAIL_PASS` | Email transport |
| `NODE_ENV=production` | Enables secure cookies, strict CORS, trust proxy |

## Architecture

This is a multi-tenant booking SaaS. The core isolation primitive is **shop_id** — every DB query is scoped to a `shopId` and every route trusts `req.shopId` set by `shopIdMiddleware` in `server.js`. The middleware validates the id against the `shops` table (5-minute in-memory cache) and staff sessions are pinned to their shop at login.

**Route split:**
- `/auth/*` — user login/register, Google OAuth (`routes/auth.js`)
- `/api/*` — customer-facing API (`routes/bookings.js`, `routes/waitlist.js`, `routes/reviews.js`)
- `/staff/api/*` — three co-mounted routers: `routes/staff.js` (requireStaff), `routes/admin.js` (requireAdmin), `routes/analytics.js` (requireAdmin). No two define the same method+path. Adding a route: pick the file whose role matches.

**Auth layers (middleware/auth.js):**
- `requireUser` — checks `req.session.user || req.user` (passport compat)
- `requireStaff` — checks `req.session.staff`, enforces shop match
- `requireAdmin` — same but also checks `role === 'admin'`

**Data layer (`lib/db.js`):** Thin wrappers around `@supabase/supabase-js` with a lazy singleton client. All functions take `shopId` as their first argument. Row mappers (`mapUser`, `mapBooking`, `mapStaff`, etc.) convert snake_case columns to camelCase objects.

**Per-request cache (`middleware/cache.js`):** `attachReqCache` adds `req.getConfigCached()` and `req.getServicesCached()` to avoid redundant DB calls within one request.

**Slot computation (`lib/slots.js`):** Pure-ish function `computeSlots(shopId, date, staffId, serviceId, includePast, opts)`. Accepts pre-fetched `opts.cfg`, `opts.services`, `opts.staffSchedules` to avoid extra DB calls. Timezone-aware: uses `Intl.DateTimeFormat` with the shop's configured timezone. Day-of-week uses ISO numbering (Mon=1, Sun=7) internally.

**Background jobs (`jobs/index.js`):** `startJobs()` is called at server startup. Currently runs a review email job on a poll interval (`REVIEW_EMAIL_POLL_MINUTES`, default 5). Uses exponential backoff: attempt N requires (N+1)×delay to have elapsed.

**Email (`lib/email.js`):** Supports two transports — Resend (`RESEND_API_KEY`) or Nodemailer SMTP (`EMAIL_USER`+`EMAIL_PASS`). All user-supplied strings must be HTML-escaped before embedding in email templates.

**CSRF (`middleware/csrf.js`):** Cookie-to-header double-submit pattern. Applied globally — all state-mutating requests from the browser need the CSRF token.

**Rate limiting (`middleware/rateLimit.js`):** In-memory, per-instance only. Safe for single-instance deploys; requires Redis swap for horizontal scaling.

## Multi-tenancy invariant

Never query or expose data without scoping by `req.shopId`. The shop id comes from (in priority order): staff session pin → `X-Shop-Id` header → `shopId` query param → `DEFAULT_SHOP_ID` env var — and is always validated against the DB before use.

## Key DB constraint

The `bookings` table must have a unique constraint on `(shop_id, staff_id, date, time)` to prevent double-booking under concurrent requests. See `DEPLOYMENT.md` for the migration.

## Frontend

Static HTML/JS/CSS in `public/`. Staff UI has its own JS under `public/js/staff/`. Pages are served either as public, user-protected (`serveProtected`), or staff-protected (`serveStaff`) — see the route handlers at the bottom of `server.js`.

### Border-radius scale (intentional per surface)

Three different radii by design — don't homogenize:

| Surface | Radius | Rationale |
|---|---|---|
| Customer app (`public/`) | `0` | Brand's "After Dark" aesthetic — sharp, editorial |
| Staff cockpit (`public/staff.*`) | `8px` | Rounded panels for the HUD/cockpit metaphor |
| Marketing landing (`public-landing/`) | `10–16px` | Softer, approachable — marketing warmth |

### Theming

One switch: `<html data-theme="light\|dark">` set by `public/js/theme.js`. Defaults to OS preference, persists explicit user choice to `localStorage.gtbook_theme`. Customer app dark mode lives in `public/app.css` under `:root[data-theme="dark"]`. Staff cockpit inherits via `--sp-*` aliases (staff.css:1442). Landing has its own self-contained `@media (prefers-color-scheme: dark)` block — no toggle button, follows OS only. Branded "always-dark" panels (`.hero`, `.topbar`, `.auth-wrap`, `.auth-top`) stay dark in both themes; they have explicit overrides in app.css that pin background to `#1a1a22`.
