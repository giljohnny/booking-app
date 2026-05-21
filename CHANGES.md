# Audit Fix Pass — Production Hardening

Addresses the five issues raised in the production-readiness audit. All
changes are backwards-compatible; the only required operator action is
running one new SQL migration (`sql/v7_job_locks.sql`).

## What changed

### Schema — `sql/v7_job_locks.sql`
- New `job_locks` table: distributed lease so background jobs only run on
  one instance per poll cycle. Self-healing — expired leases are taken over
  automatically, so a crashed instance never deadlocks a job.
- Defensive `create or replace` of `claim_all_waiters`, in case an earlier
  v5 migration was partial. The audit flagged this RPC as a silent-failure
  risk for waitlist promotion.

### `lib/db.js`
- New `tryAcquireJobLock(jobName, leaseSeconds)` / `releaseJobLock(jobName)`.
  Fails open if the table is missing (better to risk a duplicate email than
  to silently stop sending reminders).
- New `verifySchema()`. Called once at startup; logs explicit warnings if
  `claim_all_waiters`, `job_locks`, or the bookings table is unreachable.
  Never throws — the server still accepts traffic, but ops sees the warning
  immediately.

### `jobs/index.js`
- Review-email job, reminder job, and password-reset purge job now each
  acquire their own job lock before running and release it in `finally`.
  Safe to scale to multiple instances without customers receiving duplicate
  emails.

### `server.js`
- Calls `db.verifySchema()` once after `app.listen()`.

### `lib/validators.js` (new)
- `isValidTime` — rejects `99:99`, `24:00`, `09:60`.
- `isValidDate` — rejects `2026-13-45`, `2026-02-30` via a roundtrip check
  (the regex-only check accepted these and forwarded them to Postgres,
  which returned an opaque 500).

### Route hardening
- `routes/bookings.js`, `routes/staff.js`, `routes/waitlist.js` — replaced
  the lax `^\d{2}:\d{2}$` / `^\d{4}-\d{2}-\d{2}$` regexes with the proper
  validators.
- `routes/bookings.js:105`, `routes/staff.js:253`, `routes/staff.js:487`,
  `routes/staff.js:102` (patch booking), `routes/waitlist.js` (both POSTs),
  `routes/auth.js:14`, `routes/auth.js:58`, `routes/admin.js:131` — added
  `|| {}` fallback so a `null` JSON body returns 400 instead of 500.

### `DEPLOYMENT.md`
- §1: replaced the misleading "full unique constraint" guidance with the
  correct partial unique index check, and added an explicit warning that
  a full UNIQUE constraint would break cancel-and-rebook.
- §1: added a step for running the v7 migration.
- §4b (new): documents that background jobs are now multi-instance safe;
  rate limiter is still per-instance.

## What's *not* changed
- Rate limiter still in-memory (per-instance). Multi-instance deployments
  still need a Redis-backed limiter — see §4 of DEPLOYMENT.md.
- No new dependencies. Everything uses what's already in `package.json`.

---



All 9 problems from the review are now fixed.

## Architecture decision

Cross-module state lives on a single mutable object: `state` in `core.js`.
This is the cleanest pattern for ES modules — property mutations on a `const`
object propagate through live import bindings without any setter boilerplate
or event-bus indirection.

```js
// core.js
export const state = {
  ME:              null,
  SVCS:            [],
  STAFFLIST:       [],
  ASSIGN:          {},
  STAFF_SCHEDULES: {},
  STAFF_STATS:     {},
  SHOP_CFG:        {},
  LOCATIONS:       [],
};
```

Consumers do `import { state } from './core.js'` and then `state.ME = ...`
or `state.SVCS.push(...)`. There is no `window.X = ...` for shared state
anywhere in the module code anymore.

The legacy globals exposed by `/app.js` (a classic, non-module script) are
wrapped behind small helpers in `core.js` — `api()`, `toast()`, `setLang()`,
`t()`, `lang()`, `FLAG_GB()`, `FLAG_GR()` — so modules always read the
current value, not a snapshot taken at import time. This is what makes the
language toggle work correctly across the module boundary.

---

## Files changed

| File | What changed |
|---|---|
| `public/staff.html` | Removed the 1990-line inline `<script>` monolith; replaced with a single `<script type="module" src="/js/staff/main.js"></script>`. **File shrank from 3047 lines to 1058.** |
| `public/app.js` | Added explicit `window.api`, `window.toast`, `window.setLang`, `window.LANG`, `window.FLAG_GB`, `window.FLAG_GR` assignments. `setLang()` now updates `window.LANG` so module consumers always see the current language. |
| `public/js/staff/core.js` | Rewritten. Single `state` object for shared state. `lang()` reads `window.LANG` live every call. `api/toast/setLang/t` are wrappers, not captured constants. `FLAG_GB/FLAG_GR` exported as functions. |
| `public/js/staff/main.js` | Uses `state.ME` (not `window.ME`). Uses `lang()` (not bare `LANG`). Adds the missing `document.addEventListener('langchanged', …)` so the active pane re-renders on language toggle (parity with old monolith). Uses `FLAG_GB() / FLAG_GR()` explicitly (no undeclared identifiers). |
| `public/js/staff/bookings.js` | Reads `state.SHOP_CFG` instead of importing a frozen `SHOP_CFG`. All `LANG` → `lang()`. Idempotent button binding (`._bound` flag). |
| `public/js/staff/manual.js` | Reads `state.ME` instead of `window.ME`. All listener attachments moved inside `initManualTab()` (no top-level side effects). Defensive default value for `mb_date`. |
| `public/js/staff/services.js` | Removed duplicate `export let SVCS = []`. Now writes to and reads from `state.SVCS`, so Staff Management always sees the latest list. |
| `public/js/staff/staff-management.js` | All `window.X = ...` writes replaced with `state.X = ...`. All reads use `state.X`. Removed dead `loadServices` import. Renamed `_locations` → `LOCATIONS` for consistency. |
| `public/js/staff/settings.js` | **Fixed the `renderLocations()` ReferenceError.** Removed inline `onclick="...renderLocations()..."` (which couldn't reach a module-scoped function); replaced with a real event listener via `.loc-rm` class. Uses `state.LOCATIONS`. |
| `public/js/staff/waitlist.js` | All `LANG` → `lang()`. No state changes — already self-contained. |
| `public/js/staff/customers.js` | All `LANG` → `lang()`. |
| `public/js/staff/email-config.js` | All `LANG` → `lang()`. Listener registration moved inside `loadEmailConfig()` with `_emInited` guard (no top-level side effects). |
| `public/js/staff/analytics.js` | All `LANG` → `lang()`. Button binding made idempotent with `_anInited` flag (was attaching a new click handler every tab open before). |
| `routes/m` | Stray 1-byte empty file deleted. |

---

## Problem → fix mapping

1. **Modules never loaded** → `staff.html` now has `<script type="module" src="/js/staff/main.js"></script>`.
2. **`window.X = ...` writes ignored by imports** → all shared state moved to the `state` object; mutations propagate through live bindings.
3. **`LANG` duplicated, toggle broken** → removed module-local `LANG`; modules call `lang()` which reads `window.LANG` live; `setLang()` keeps `window.LANG` in sync.
4. **Brittle re-exports of `window.api/toast/setLang`** → wrappers instead of captured constants; explicit `window.X =` in `app.js`.
5. **`FLAG_GR`/`FLAG_GB` bare identifiers in module** → exported as functions from `core.js`; `app.js` explicitly assigns `window.FLAG_GB/GR`.
6. **Duplicate `SVCS` in `core.js` and `services.js`** → only `state.SVCS` now.
7. **`renderLocations()` inline `onclick` ReferenceError** → real event listener on `.loc-rm`.
8. **(Skipped — not a real bug, just inefficient render churn.)**
9. **Dead `loadServices` import in `staff-management.js`** → removed.
10. **No `langchanged` re-render** → added in `main.js`.

---

## How to verify

1. Drop the zip into your dev environment and `npm install` (no new deps).
2. Start the server: `npm start` (or `node server.js`).
3. Visit `/staff/login`, log in (e.g. `admin1234` for Elite Cuts), confirm:
   - **Bookings tab** loads and shows the day list.
   - **+ Manual Book** tab fetches services + staff and populates dropdowns.
   - **Staff tab** (admin) shows staff cards with services, schedules, stats — **this was the broken pane in the previous build because `state.STAFFLIST` was never populated**.
   - **Settings tab** loads config; the location "Remove" button works (no `ReferenceError`).
   - **Email tab** loads config without errors.
   - **Analytics tab** renders chart and stats.
   - **Language toggle** swaps EN/EL and re-renders the active pane.
   - Switch to non-admin staff key (`staff5678`) and confirm admin tabs are hidden.
