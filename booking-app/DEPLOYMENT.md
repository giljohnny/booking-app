# DEPLOYMENT.md

Operations guide for running this booking app in production.

## Before going live — checklist

### 1. Database

- [ ] **Verify the slot uniqueness index exists.** The schema uses a *partial*
  unique index that ignores cancelled rows, so a cancellation frees the slot
  for rebooking. Run in Supabase SQL editor:
  ```sql
  SELECT indexname FROM pg_indexes
   WHERE tablename = 'bookings' AND indexname = 'uniq_booking_slot';
  ```
  Exactly one row must come back. If missing, create it:
  ```sql
  CREATE UNIQUE INDEX IF NOT EXISTS uniq_booking_slot
    ON bookings(shop_id, staff_id, date, time)
    WHERE status <> 'cancelled';
  ```
  ⚠️ Do **not** create a full `UNIQUE (shop_id, staff_id, date, time)` constraint
  — that would block cancel-and-rebook (the cancelled row would still occupy
  the slot).

  Without this index, two concurrent bookings can both land on the same slot.
  The app catches the `23505` violation as `SLOT_TAKEN` and returns 409, but
  only if the index is enforcing uniqueness.

- [ ] **Run the v7 migration** (`sql/v7_job_locks.sql`). Adds the `job_locks`
  table required for safe multi-instance deployments, and defensively
  re-creates the `claim_all_waiters` RPC in case an earlier schema run was
  incomplete. The server logs a clear warning at startup if either is
  missing — check the boot logs after deploy.

- [ ] **Enable point-in-time recovery on Supabase.** Project Settings →
  Database → Backups. Free tier has no PITR — upgrade to Pro before launch
  if data loss is unacceptable.

- [ ] **Apply review-system migration** if not done already:
  ```sql
  ALTER TABLE bookings ADD COLUMN IF NOT EXISTS review_email_attempts int DEFAULT 0;
  ALTER TABLE bookings ADD COLUMN IF NOT EXISTS reminder_sent_at timestamptz;
  ALTER TABLE bookings ADD COLUMN IF NOT EXISTS review_requested boolean DEFAULT false;
  ALTER TABLE bookings ADD COLUMN IF NOT EXISTS review_requested_at timestamptz;
  ALTER TABLE bookings ADD COLUMN IF NOT EXISTS review_email_sent_at timestamptz;
  ```

### 2. Environment variables

Set in Render dashboard → Environment:

| Variable | Required? | Purpose |
|---|---|---|
| `SUPABASE_URL` | yes | Supabase project URL |
| `SUPABASE_SERVICE_KEY` | yes | Supabase service-role key (server-only) |
| `SESSION_SECRET` | yes | Random 64+ char string. Server refuses to start without it in prod. |
| `DATABASE_URL` | strongly recommended | Postgres connection string for persistent sessions. Without it, every deploy logs everyone out. Get it from Supabase → Project Settings → Database → Connection string (URI). |
| `SHOP_ID` | recommended | Default shop id (e.g. `acme-salon`). Used for unauthenticated public traffic. |
| `APP_URL` | recommended | Public origin like `https://book.acme.com`. Used in email links and CORS. |
| `NODE_ENV` | required | Set to `production` |
| `METRICS_TOKEN` | recommended | Random token. Hits to `/api/metrics?token=…` return JSON metrics. |
| `RESEND_API_KEY` *or* `EMAIL_USER` + `EMAIL_PASS` | yes | Outgoing email transport |
| `EMAIL_FROM` | recommended | From address for outgoing emails |
| `DEFAULT_TIMEZONE` | optional | Falls back to `Europe/Athens` |
| `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` | optional | Enables Google sign-in |

### 3. Sessions

Sessions go to Postgres when `DATABASE_URL` is set. On first run the app
auto-creates the `session` table. Without `DATABASE_URL`, sessions live in
memory and are lost on every restart (and don't work across multiple
instances).

### 4. Rate limits — **per-instance only**

The built-in rate limiter is in-memory. It's enforced per server instance.
On Render's single-instance starter this is fine. **Do not scale to multiple
instances** without swapping the limiter for a Redis-backed implementation
(see `middleware/rateLimit.js` — the swap is a few lines).

### 4b. Background jobs

Review-request emails, appointment reminders, and password-reset purges
acquire a Postgres lease (`job_locks` table) before running. This means
multiple instances will **not** send duplicate reminder/review emails — only
the instance that wins the lease for that poll cycle does the work.

Leases self-heal: if an instance crashes mid-job, its lease expires
(~poll-interval + 30s) and the next instance picks up cleanly. No manual
intervention required.

If the `job_locks` table is missing, the lock fails open — jobs still run,
just unlocked. The server logs a warning at startup. Run
`sql/v7_job_locks.sql` to add it before scaling.

### 5. Email deliverability

Test outgoing email before launch:
1. Log in to staff dashboard → Email Config → "Send test email".
2. Confirm it arrives (check spam folder).
3. Verify the `From` address is a domain you control with proper SPF/DKIM —
   otherwise emails will go to spam.

### 6. Backups

Supabase Pro plan = daily backups + 7-day PITR. Verify in Project Settings →
Database → Backups that backups are enabled and you've successfully tested a
restore at least once before launch.

For belt-and-braces, schedule a weekly logical dump:
```bash
pg_dump $DATABASE_URL --no-owner --no-acl > backup-$(date +%F).sql
```

## Monitoring

Three endpoints to wire up:

- **`/api/health`** — process liveness. Returns 200 if the Node process
  responds. Use for Render's auto-restart healthcheck.
- **`/api/ready`** — DB connectivity. Returns 200 if Supabase is reachable,
  503 otherwise. Use for external monitors (UptimeRobot, Better Stack).
- **`/api/metrics?token=<METRICS_TOKEN>`** — JSON metrics including uptime,
  memory, and recent error counts. Token-gated; returns 404 without it.

Recommended alerts:
- `/api/ready` returns non-200 for >2 minutes
- `/api/metrics` shows error count rising faster than 10/minute
- No new bookings in the database for >24 hours (data dashboard, not
  app-level)

For richer telemetry, drop in Sentry by adding it to `recordError` in
`server.js`.

## GDPR / privacy

The app stores: customer name, email, phone, marketing consent, booking
history. Endpoints:

- `GET /api/me/export` — customers can download all their data as JSON.
- `DELETE /api/me` — pseudonymises the customer account. PII is overwritten
  with placeholders; bookings are retained (for the shop's tax records) but
  the original customer can no longer be identified.

Add a "Delete my account" button in the customer-facing UI that calls the
DELETE endpoint.

If you operate in the EU, you also need:
- A privacy policy linked from every page (especially the login page).
- A cookie banner ONLY if you add analytics that drop tracking cookies. The
  app currently uses only one essential cookie (`connect.sid`) and the CSRF
  token cookie — neither requires consent under GDPR/ePrivacy.

## Staff key rotation

Staff keys are bcrypt-hashed once first used, but otherwise stay valid
indefinitely. Recommended hygiene:

- Rotate every 6 months: each staff member calls
  `POST /staff/api/rotate-key` with `{ currentKey, newKey }`.
- Rotate **immediately** after a staff member leaves, or after any
  suspected key leak.
- Use a password manager — keys should be ≥16 random characters.

## Running tests

```bash
npm test                  # unit/smoke tests, no DB needed
TEST_BASE_URL=https://staging.example.com npm run test:integration
```

Smoke tests cover slot computation, timezone math, email escaping, and
placeholder-email detection. Integration tests hit a real running server's
public endpoints — safe to point at production for a deploy-time smoke
check.

## Known limitations (acceptable for v1, fix later)

- Rate limits don't scale beyond one instance (see §4 above).
- Staff login auth uses a per-staff shared key — no MFA, no per-user
  lockout (the key is checked against every staff row, so we can't
  attribute a failed attempt to a specific user). IP-level lockout via
  the rate limiter is the actual brute-force defense (6 attempts / 15 min
  / IP).
- Customers cannot reschedule existing bookings, only cancel and rebook.
- No SMS notifications — email only.
- Single time zone per shop. Multi-location shops in different time zones
  need separate shop ids.

## When things go wrong

| Symptom | Likely cause | Fix |
|---|---|---|
| Users get logged out on every deploy | `DATABASE_URL` not set | Set it; sessions move to Postgres |
| Emails not arriving | Transport not configured / SPF wrong | Check Settings → Email Config; test from dashboard |
| "Slot already taken" on first-ever booking | DB unique constraint conflict on a stale row | Check the `bookings` table for duplicates |
| Map missing on home page | CSP blocking unpkg.com or no lat/lng set | Check browser console; verify Settings → Address has coordinates |
| Review emails not sending | Background job not running OR retry exhausted | `/api/metrics` to see error counts; check `review_email_attempts >= 5` rows |
| Reminder emails wrong time | Shop timezone not set | Set timezone in Settings (e.g. `Europe/Athens`) |
