// lib/db.js — Supabase data access, always shop-scoped via shopId parameter
//
// Schema notes (run these once via the Supabase SQL editor if you haven't):
//   ALTER TABLE bookings ADD COLUMN IF NOT EXISTS review_email_attempts int DEFAULT 0;
//   -- ensures the retry-cap path in getBookingsPendingReviewEmail works.
//
'use strict';

const { createClient } = require('@supabase/supabase-js');
const { v4: uuidv4 }   = require('uuid');
const crypto           = require('crypto');

let _client = null;
function getClient() {
  if (!_client) {
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY)
      throw new Error('SUPABASE_URL and SUPABASE_SERVICE_KEY must be set');
    _client = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
  }
  return _client;
}

// ── Row mappers ───────────────────────────────────────────────────────────────
function mapUser(r) {
  if (!r) return null;
  return {
    id:        r.id,
    name:      r.name,
    email:     r.email,
    phone:     r.phone        || null,
    password:  r.password     || null,
    googleId:  r.google_id    || null,
    avatar:    r.avatar       || null,
    provider:  r.provider     || 'local',
    marketingConsent: r.marketing_consent === true,
    createdAt: r.created_at,
  };
}

function mapBooking(r) {
  return {
    id:                r.id,
    shopId:            r.shop_id,
    userId:            r.user_id,
    userName:          r.user_name,
    userEmail:         r.user_email,
    userPhone:         r.user_phone           || null,
    serviceId:         r.service_id,
    serviceName:       r.service_name,
    serviceDuration:   r.service_duration,
    servicePrice:      r.service_price,
    staffId:           r.staff_id,
    staffName:         r.staff_name,
    date:              r.date,
    time:              r.time,
    notes:             r.notes               || '',
    status:            r.status,
    staffNote:         r.staff_note          || '',
    bookedByStaffId:   r.booked_by_staff_id   || null,
    bookedByStaffName: r.booked_by_staff_name || null,
    source:            r.source              || 'online',
    createdAt:         r.created_at,
    // Review workflow fields (added by review system migration). All optional —
    // older rows return null/undefined and that's fine.
    reviewRequested:    !!r.review_requested,
    reviewRequestedAt:  r.review_requested_at  || null,
    reviewEmailSentAt:  r.review_email_sent_at || null,
    reviewEmailAttempts: r.review_email_attempts || 0,
  };
}

function mapStaff(r) {
  return {
    id:          r.id,
    shopId:      r.shop_id,
    name:        r.name,
    role:        r.role,
    title:       r.title       || null,
    bio:         r.bio         || null,
    photo:       r.photo       || null,
    specialties: r.specialties || [],
    email:       r.email       || null,
    locationId:  r.location_id || null,
  };
}

function mapWaitlist(r) {
  return {
    id:          r.id,
    shopId:      r.shop_id,
    userId:      r.user_id,
    userName:    r.user_name,
    userEmail:   r.user_email,
    serviceId:   r.service_id,
    serviceName: r.service_name,
    staffId:     r.staff_id,
    staffName:   r.staff_name,
    date:        r.date,
    time:        r.time,
    notified:    r.notified,
    createdAt:   r.created_at,
  };
}

// ── Users ─────────────────────────────────────────────────────────────────────
async function getUserById(id) {
  const { data, error } = await getClient()
    .from('users').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return mapUser(data);
}

async function getUserByEmail(email) {
  const { data, error } = await getClient()
    .from('users').select('*').eq('email', email.toLowerCase()).maybeSingle();
  if (error) throw error;
  return mapUser(data);
}

async function getUserByGoogleId(googleId) {
  const { data, error } = await getClient()
    .from('users').select('*').eq('google_id', googleId).maybeSingle();
  if (error) throw error;
  return mapUser(data);
}

async function saveUser(user) {
  const row = {
    id:         user.id,
    name:       user.name,
    email:      user.email.toLowerCase(),
    phone:      user.phone     || null,
    password:   user.password  || null,
    google_id:  user.googleId  || null,
    avatar:     user.avatar    || null,
    provider:   user.provider  || 'local',
    created_at: user.createdAt || new Date().toISOString(),
  };
  // Only set marketing_consent if explicitly provided — preserves existing DB
  // value on re-save (e.g. when Google OAuth re-saves an existing user).
  if (user.marketingConsent !== undefined) {
    row.marketing_consent = !!user.marketingConsent;
  }
  const { error } = await getClient().from('users').upsert(row, { onConflict: 'id' });
  if (error) {
    // If marketing_consent column doesn't exist yet, retry without it so
    // the app still works on un-migrated databases.
    if (user.marketingConsent !== undefined && error.message && /marketing_consent/i.test(error.message)) {
      delete row.marketing_consent;
      const retry = await getClient().from('users').upsert(row, { onConflict: 'id' });
      if (retry.error) throw retry.error;
      return;
    }
    throw error;
  }
}

// Patch a subset of fields (used by profile-edit endpoint)
async function updateUserFields(userId, fields) {
  const map = {
    name:             'name',
    phone:            'phone',
    avatar:           'avatar',
    marketingConsent: 'marketing_consent',
  };
  const row = {};
  for (const k of Object.keys(map)) {
    if (fields[k] !== undefined) row[map[k]] = fields[k];
  }
  if (!Object.keys(row).length) return;
  const { error } = await getClient().from('users').update(row).eq('id', userId);
  if (error) {
    // Graceful fallback if marketing_consent column doesn't exist yet
    if (row.marketing_consent !== undefined && error.message && /marketing_consent/i.test(error.message)) {
      delete row.marketing_consent;
      if (Object.keys(row).length) {
        const retry = await getClient().from('users').update(row).eq('id', userId);
        if (retry.error) throw retry.error;
      }
      return;
    }
    throw error;
  }
}

// ── Per-shop marketing consent ────────────────────────────────────────────────
// Identity is global (one `users` row per email) but marketing consent is a
// per-business decision: opting in to Shop X must not opt the customer in to
// Shop Y. These two helpers treat `shop_marketing_consent` as the source of
// truth and fall back to the legacy global `users.marketing_consent` column
// when the table isn't migrated yet — so code and migration can deploy in any
// order without breaking.
function _isMissingConsentTable(error) {
  return !!error && (error.code === '42P01' || /shop_marketing_consent/i.test(error.message || ''));
}

async function getMarketingConsent(shopId, userId) {
  const { data, error } = await getClient().from('shop_marketing_consent')
    .select('consent').eq('shop_id', shopId).eq('user_id', userId).maybeSingle();
  if (error) {
    if (_isMissingConsentTable(error)) {
      const u = await getUserById(userId);
      return !!(u && u.marketingConsent);
    }
    throw error;
  }
  if (data) return !!data.consent;
  // No per-shop row yet → inherit the legacy global value as a one-time default.
  const u = await getUserById(userId);
  return !!(u && u.marketingConsent);
}

async function setMarketingConsent(shopId, userId, consent) {
  const row = {
    shop_id: shopId, user_id: userId,
    consent: !!consent, updated_at: new Date().toISOString(),
  };
  const { error } = await getClient().from('shop_marketing_consent')
    .upsert(row, { onConflict: 'shop_id,user_id' });
  if (error) {
    // Table not migrated yet → preserve old behavior by writing the global column.
    if (_isMissingConsentTable(error)) {
      await updateUserFields(userId, { marketingConsent: !!consent });
      return;
    }
    throw error;
  }
}

async function bumpUserFailedLogin(email) {
  const { data } = await getClient()
    .from('users').select('failed_logins, locked_until').eq('email', email.toLowerCase()).maybeSingle();
  // If a previous lock has expired, treat the slate as clean so the user
  // gets a fresh window of attempts instead of locking again on attempt 1.
  const priorLockExpired = data?.locked_until && new Date(data.locked_until) <= new Date();
  const prior = priorLockExpired ? 0 : (data?.failed_logins || 0);
  const fails = prior + 1;
  const lockedUntil = fails >= 8 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
  await getClient().from('users').update({ failed_logins: fails, locked_until: lockedUntil })
    .eq('email', email.toLowerCase());
}
async function resetUserFailedLogin(email) {
  await getClient().from('users').update({ failed_logins: 0, locked_until: null })
    .eq('email', email.toLowerCase());
}
async function isUserLocked(email) {
  const { data } = await getClient()
    .from('users').select('locked_until').eq('email', email.toLowerCase()).maybeSingle();
  return !!(data?.locked_until && new Date(data.locked_until) > new Date());
}

// GDPR right-to-erasure. Pseudonymises the user record (rather than deleting)
// so historical bookings — referenced by user_id and used for tax/analytics —
// stay intact, but every PII column is overwritten. The original email is
// freed so the same person can re-register later if they want to.
async function deleteUserAccount(userId) {
  const tag = 'deleted-' + uuidv4().slice(0, 12);
  const c = getClient();
  // 1. Pseudonymise the user row (PII → placeholders, credentials nulled).
  await c.from('users').update({
    name: 'Deleted user',
    email: tag + '@deleted.invalid',
    phone: null,
    password: null,
    google_id: null,
    avatar: null,
    provider: 'deleted',
    marketing_consent: false,
    locked_until: null,
    failed_logins: 0,
  }).eq('id', userId);
  // 2. Scrub PII from bookings rows (we keep the booking itself for the shop's
  //    records but the customer can no longer be identified).
  await c.from('bookings').update({
    user_name: 'Deleted user',
    user_email: tag + '@deleted.invalid',
    user_phone: null,
    notes: '',
  }).eq('user_id', userId);
  // 3. Remove waitlist entries entirely — no business value once the user is gone.
  await c.from('waitlist').delete().eq('user_id', userId);
  // 4. Reviews: keep rating + comment (shop value) but strip the name.
  await c.from('reviews').update({ user_name: 'Anonymous' }).eq('user_id', userId);
  // 5. Loyalty: delete the account + transaction history (no shop value without identity).
  //    For redemptions, pseudonymise user_id instead of deleting so the shop retains
  //    their coupon audit trail (e.g. which coupons were consumed and when).
  await c.from('loyalty_transactions').delete().eq('user_id', userId).catch(() => {});
  await c.from('loyalty_redemptions').update({ user_id: null }).eq('user_id', userId).catch(() => {});
  await c.from('loyalty_accounts').delete().eq('user_id', userId).catch(() => {});
  // 6. Per-shop marketing consent: delete outright — no value once identity is gone.
  await c.from('shop_marketing_consent').delete().eq('user_id', userId).catch(() => {});
}

// ── Password resets ──────────────────────────────────────────────────────────
// Tokens are single-use, 60-minute TTL. We store only the SHA-256 hash of the
// token; the raw token lives solely in the emailed link. The token is a 256-bit
// CSPRNG value, so a fast hash is enough — a DB/backup leak yields only hashes,
// which can't be used to forge a reset (no need for bcrypt's slow-hash defence
// against guessing). We hash on write and on every lookup.
function hashResetToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}
async function createPasswordResetToken({ token, userId, email, ttlMinutes = 60 }) {
  const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000).toISOString();
  const { error } = await getClient().from('password_resets').insert({
    token: hashResetToken(token), user_id: userId, email: (email || '').toLowerCase(), expires_at: expiresAt,
  });
  if (error) {
    if (error.message && /relation .*password_resets.* does not exist/i.test(error.message)) {
      const e = new Error('Password reset table not migrated — run v6_changes.sql');
      e.code = 'NO_TABLE';
      throw e;
    }
    throw error;
  }
}

async function getPasswordResetByToken(token) {
  const { data, error } = await getClient().from('password_resets')
    .select('*').eq('token', hashResetToken(token)).maybeSingle();
  if (error) {
    if (error.message && /relation .*password_resets.* does not exist/i.test(error.message)) {
      return null;
    }
    throw error;
  }
  if (!data) return null;
  return {
    userId:    data.user_id,
    email:     data.email,
    createdAt: data.created_at,
    expiresAt: data.expires_at,
    usedAt:    data.used_at,
  };
}

async function markPasswordResetUsed(token) {
  const { error } = await getClient().from('password_resets')
    .update({ used_at: new Date().toISOString() })
    .eq('token', hashResetToken(token)).is('used_at', null);
  if (error) throw error;
}

// GDPR-friendly cleanup: delete password reset rows whose expiry passed more
// than 7 days ago (so we keep recent ones around for audit/debugging but
// don't hoard stale tokens forever). Idempotent; called on a daily timer.
async function purgeExpiredPasswordResets() {
  const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { error, count } = await getClient().from('password_resets')
    .delete({ count: 'exact' })
    .lt('expires_at', cutoff);
  if (error) {
    // Treat "table missing" as a no-op so a half-migrated env doesn't crash the job.
    if (error.message && /relation .*password_resets.* does not exist/i.test(error.message)) return 0;
    throw error;
  }
  return count || 0;
}

// Set a new bcrypt-hashed password for the given user. Caller must hash.
async function updateUserPassword(userId, bcryptHash) {
  const { error } = await getClient().from('users')
    .update({ password: bcryptHash, failed_logins: 0, locked_until: null })
    .eq('id', userId);
  if (error) throw error;
}

// ── Job locks ────────────────────────────────────────────────────────────────
// Distributed lease for background jobs. Returns true if THIS instance now
// holds the lock for `jobName`. Returns false if another instance still holds
// a non-expired lease. Self-healing: an expired lease is automatically taken
// over by the next caller, so a crashed instance can't deadlock the job.
//
// The race is resolved by Postgres: the upsert with the WHERE clause matches
// at most one row at a time per (job_name) and uses MVCC, so two instances
// calling tryAcquireJobLock at the same millisecond will see exactly one
// winner. The loser sees no rows updated and returns false.
//
// Usage:
//   if (!await db.tryAcquireJobLock('review-emails', 5*60)) return;
//   try { await doWork(); } finally { await db.releaseJobLock('review-emails'); }
//
// Lease length should be longer than the worst-case job runtime. If your job
// takes 3 minutes on a bad day, lease for 10 minutes — the next poll cycle
// will skip while you're still working, and pick up cleanly if you crashed.
async function tryAcquireJobLock(jobName, leaseSeconds) {
  // INSTANCE_ID identifies this process in logs; not security-critical.
  const owner =
    process.env.RENDER_INSTANCE_ID ||
    process.env.HOSTNAME ||
    `pid-${process.pid}`;
  const nowIso = new Date().toISOString();
  const expiresIso = new Date(Date.now() + leaseSeconds * 1000).toISOString();

  // Strategy: try a conditional UPDATE first (overwrite an expired or
  // self-held lease). If 0 rows updated, try INSERT (no row existed). If
  // INSERT collides with a fresh row from another instance, return false.
  const client = getClient();

  // 1) Update if expired or already ours.
  const { data: updated, error: upErr } = await client.from('job_locks')
    .update({ owner, acquired_at: nowIso, expires_at: expiresIso })
    .eq('job_name', jobName)
    .or(`expires_at.lt.${nowIso},owner.eq.${owner}`)
    .select('owner');
  if (upErr) {
    // Table missing → treat as "no lock available", caller skips. Logged once.
    if (upErr.message && /relation .*job_locks.* does not exist/i.test(upErr.message)) {
      if (!tryAcquireJobLock._warned) {
        console.warn('[job-lock] job_locks table missing — run sql/v7_job_locks.sql. Jobs will run unlocked.');
        tryAcquireJobLock._warned = true;
      }
      // Fail open: better to risk a duplicate email on a misconfigured env
      // than to silently stop sending reminders/review requests entirely.
      return true;
    }
    throw upErr;
  }
  if (updated && updated.length > 0) return true;

  // 2) No existing row matched (either no row at all, or a fresh lease held
  // by someone else). Try INSERT — if it conflicts, the other instance wins.
  const { error: insErr } = await client.from('job_locks').insert({
    job_name: jobName, owner, acquired_at: nowIso, expires_at: expiresIso,
  });
  if (!insErr) return true;
  if (insErr.code === '23505') return false; // another instance got there first
  throw insErr;
}

// Release the lock if we still hold it. Safe to call from finally{}.
// We only delete rows owned by us so a late-finishing crashed instance
// can't accidentally release a lock another instance has since taken over.
async function releaseJobLock(jobName) {
  const owner =
    process.env.RENDER_INSTANCE_ID ||
    process.env.HOSTNAME ||
    `pid-${process.pid}`;
  const { error } = await getClient().from('job_locks')
    .delete().eq('job_name', jobName).eq('owner', owner);
  // Best-effort: never throw from a finally{}. Lease will expire on its own.
  if (error && !/relation .*job_locks.* does not exist/i.test(error.message || '')) {
    console.error('[job-lock] release failed for', jobName, error.message);
  }
}

// ── Schema sanity check ──────────────────────────────────────────────────────
// Called once at startup from server.js. Verifies that the SQL functions and
// tables this app depends on actually exist in the connected Supabase project,
// and logs clear warnings if not. Never throws — startup must not fail just
// because verification couldn't run.
async function verifySchema() {
  const checks = [];

  // 1) claim_all_waiters RPC — silent failure of waitlist promotion without it.
  try {
    const { error } = await getClient().rpc('claim_all_waiters', {
      p_shop_id: '__schema_check__', p_staff_id: '__none__',
      p_date: '1970-01-01', p_time: '00:00',
    });
    if (error) {
      // 404 = function missing; PGRST202 from PostgREST is the same.
      if (error.code === 'PGRST202' || /Could not find the function|does not exist/i.test(error.message || '')) {
        checks.push({ ok: false, name: 'claim_all_waiters', msg: 'function missing — run sql/v7_job_locks.sql. Waitlist promotion will silently fail until fixed.' });
      } else {
        // Any other error from a no-op call (e.g. permission) — log but don't fail.
        checks.push({ ok: true, name: 'claim_all_waiters', msg: 'reachable (rpc returned: ' + error.message + ')' });
      }
    } else {
      checks.push({ ok: true, name: 'claim_all_waiters' });
    }
  } catch (e) {
    checks.push({ ok: false, name: 'claim_all_waiters', msg: 'check failed: ' + e.message });
  }

  // 2) job_locks table — without it, jobs run unlocked (duplicate emails on multi-instance).
  try {
    const { error } = await getClient().from('job_locks').select('job_name').limit(1);
    if (error) {
      if (/relation .*job_locks.* does not exist/i.test(error.message || '')) {
        checks.push({ ok: false, name: 'job_locks', msg: 'table missing — run sql/v7_job_locks.sql. Safe on single instance, but DO NOT scale until fixed.' });
      } else {
        checks.push({ ok: true, name: 'job_locks', msg: 'reachable' });
      }
    } else {
      checks.push({ ok: true, name: 'job_locks' });
    }
  } catch (e) {
    checks.push({ ok: false, name: 'job_locks', msg: 'check failed: ' + e.message });
  }

  // 3) uniq_booking_slot — the race-safety guarantee.
  try {
    const { data, error } = await getClient().from('bookings')
      .select('id', { count: 'exact', head: true }).limit(0);
    if (!error) {
      // We can't introspect pg_indexes directly via PostgREST without a custom
      // RPC, so we just log that we couldn't verify. The code in saveBooking
      // depends on the index existing; if it doesn't, duplicate inserts will
      // succeed and surface as a different kind of failure (two confirmation
      // emails for the same slot). Operator should verify per DEPLOYMENT.md.
      checks.push({ ok: true, name: 'bookings reachable (slot-uniqueness index must be verified manually — see DEPLOYMENT.md §1)' });
    }
  } catch (e) { /* ignore */ }

  // 4) loyalty_accounts — without this the entire loyalty system 500s.
  try {
    const { error } = await getClient().from('loyalty_accounts').select('id').limit(1);
    if (error) {
      if (/relation .*loyalty_accounts.* does not exist/i.test(error.message || '')) {
        checks.push({ ok: false, name: 'loyalty_accounts', msg: 'table missing — run sql/loyalty.sql in Supabase. Loyalty grant/redeem will 500 until fixed.' });
      } else {
        checks.push({ ok: true, name: 'loyalty_accounts', msg: 'reachable' });
      }
    } else {
      checks.push({ ok: true, name: 'loyalty_accounts' });
    }
  } catch (e) {
    checks.push({ ok: false, name: 'loyalty_accounts', msg: 'check failed: ' + e.message });
  }

  // 5) atomic_loyalty_add_points RPC — called on every booking completion and admin grant.
  try {
    const { error } = await getClient().rpc('atomic_loyalty_add_points', {
      p_id: '__schema_check__', p_shop_id: '__none__', p_user_id: '__none__',
      p_exp_delta: 0, p_points_delta: 0,
    });
    if (error && (error.code === 'PGRST202' || /Could not find the function|does not exist/i.test(error.message || ''))) {
      checks.push({ ok: false, name: 'atomic_loyalty_add_points', msg: 'RPC missing — run sql/loyalty.sql in Supabase. Loyalty points will not be awarded.' });
    } else {
      checks.push({ ok: true, name: 'atomic_loyalty_add_points' });
    }
  } catch (e) {
    checks.push({ ok: false, name: 'atomic_loyalty_add_points', msg: 'check failed: ' + e.message });
  }

  // Log results.
  for (const c of checks) {
    if (c.ok) console.log('[schema]', c.name, c.msg ? '— ' + c.msg : 'OK');
    else      console.warn('[schema]', c.name, '— WARNING:', c.msg);
  }
  return checks;
}

// ── Staff ─────────────────────────────────────────────────────────────────────
async function getStaffList(shopId) {
  const { data, error } = await getClient()
    .from('staff').select('*').eq('shop_id', shopId).order('name');
  if (error) throw error;
  return (data || []).map(mapStaff);
}

async function getAllStaffForAuth(shopId) {
  const { data, error } = await getClient()
    .from('staff').select('id, shop_id, name, role, username, auth_key, auth_key_hash, locked_until, failed_logins')
    .eq('shop_id', shopId);
  if (error) throw error;
  return data || [];
}

async function getStaffById(shopId, id) {
  const { data, error } = await getClient()
    .from('staff').select('*').eq('shop_id', shopId).eq('id', id).maybeSingle();
  if (error) throw error;
  return data ? mapStaff(data) : null;
}

// Defense-in-depth: take shopId even though staff IDs are UUIDs. Callers
// already know which shop they're operating on; an extra `.eq('shop_id')`
// closes off the theoretical case where a forged staff id from another
// tenant could be passed in.
async function resetStaffFailedLogin(shopId, staffId) {
  await getClient().from('staff').update({ failed_logins: 0, locked_until: null })
    .eq('shop_id', shopId).eq('id', staffId);
}
// Mirror of bumpUserFailedLogin for staff: +1 failed attempt, and after 8 fails
// lock the account for 15 minutes. An expired prior lock resets the slate so
// the next window starts fresh rather than re-locking on attempt 1.
async function bumpStaffFailedLogin(shopId, staffId) {
  const { data } = await getClient()
    .from('staff').select('failed_logins, locked_until').eq('shop_id', shopId).eq('id', staffId).maybeSingle();
  const priorLockExpired = data?.locked_until && new Date(data.locked_until) <= new Date();
  const prior = priorLockExpired ? 0 : (data?.failed_logins || 0);
  const fails = prior + 1;
  const lockedUntil = fails >= 8 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
  await getClient().from('staff').update({ failed_logins: fails, locked_until: lockedUntil })
    .eq('shop_id', shopId).eq('id', staffId);
}
async function updateStaffAuthHash(shopId, staffId, hash) {
  const { error } = await getClient().from('staff').update({ auth_key_hash: hash })
    .eq('shop_id', shopId).eq('id', staffId);
  if (error) throw error;
}

// ── Bookings ──────────────────────────────────────────────────────────────────
async function saveBooking(b) {
  const { error } = await getClient().from('bookings').insert({
    id:                   b.id,
    shop_id:              b.shopId,
    user_id:              b.userId,
    user_name:            b.userName,
    user_email:           b.userEmail,
    user_phone:           b.userPhone           || null,
    service_id:           b.serviceId,
    service_name:         b.serviceName,
    service_duration:     b.serviceDuration,
    service_price:        b.servicePrice,
    staff_id:             b.staffId,
    staff_name:           b.staffName,
    date:                 b.date,
    time:                 b.time,
    notes:                b.notes               || '',
    status:               b.status              || 'confirmed',
    staff_note:           b.staffNote           || '',
    booked_by_staff_id:   b.bookedByStaffId     || null,
    booked_by_staff_name: b.bookedByStaffName   || null,
    source:               b.source              || 'online',
    created_at:           b.createdAt           || new Date().toISOString(),
  });
  if (error) {
    if (error.code === '23505') {
      const e = new Error('That slot was just taken. Please pick another time.');
      e.code = 'SLOT_TAKEN';
      throw e;
    }
    throw error;
  }
}

async function getBookingById(shopId, id) {
  const { data, error } = await getClient()
    .from('bookings').select('*').eq('shop_id', shopId).eq('id', id).maybeSingle();
  if (error) throw error;
  return data ? mapBooking(data) : null;
}
async function getBookingsByDate(shopId, date) {
  const { data, error } = await getClient()
    .from('bookings').select('*').eq('shop_id', shopId).eq('date', date).order('time');
  if (error) throw error;
  return (data || []).map(mapBooking);
}
async function getBookingsByUser(shopId, userId) {
  const { data, error } = await getClient()
    .from('bookings').select('*').eq('shop_id', shopId).eq('user_id', userId)
    .order('date', { ascending: false }).order('time', { ascending: false });
  if (error) throw error;
  return (data || []).map(mapBooking);
}
// Pages through the bookings table so a busy shop's range query isn't silently
// capped at 1000 rows by PostgREST. Used by analytics (90-day window) and by
// the staff bookings tab's calendar/month views.
async function getAllBookingsInRange(shopId, fromDate, toDate) {
  const PAGE = 1000;
  const MAX  = 20000; // safety ceiling
  const all = [];
  let offset = 0;
  let pageCount;
  do {
    const { data, error } = await getClient()
      .from('bookings').select('*')
      .eq('shop_id', shopId).gte('date', fromDate).lte('date', toDate)
      .order('date').order('time')
      .range(offset, offset + PAGE - 1);
    if (error) throw error;
    const rows = data || [];
    pageCount = rows.length;
    all.push(...rows);
    offset += pageCount;
    if (all.length >= MAX) break;
  } while (pageCount === PAGE);
  return all.map(mapBooking);
}
async function updateBooking(shopId, b) {
  // Patch a whitelisted set of columns. Anything not provided stays as-is.
  const patch = {
    status: b.status, staff_note: b.staffNote || '',
  };
  // Review workflow fields — only patched when explicitly provided so we
  // don't accidentally clobber an existing review_requested flag.
  if (b.reviewRequested !== undefined) patch.review_requested = !!b.reviewRequested;
  if (b.reviewRequestedAt !== undefined) patch.review_requested_at = b.reviewRequestedAt;
  if (b.reviewEmailSentAt !== undefined) patch.review_email_sent_at = b.reviewEmailSentAt;
  if (b.reviewEmailAttempts !== undefined) patch.review_email_attempts = b.reviewEmailAttempts;
  // Reschedule fields — only patched when explicitly set. The partial
  // unique index uniq_booking_slot(shop_id, staff_id, date, time) WHERE
  // status <> 'cancelled' will throw 23505 on conflict; we surface that as
  // SLOT_TAKEN so the route layer can return 409.
  if (b._reschedule) {
    if (b.date)        patch.date         = b.date;
    if (b.time)        patch.time         = b.time;
    if (b.staffId)     patch.staff_id     = b.staffId;
    if (b.staffName)   patch.staff_name   = b.staffName;
    if (b.serviceId)   patch.service_id   = b.serviceId;
    if (b.serviceName) patch.service_name = b.serviceName;
    if (b.serviceDuration !== undefined) patch.service_duration = b.serviceDuration;
    if (b.servicePrice    !== undefined) patch.service_price    = b.servicePrice;
  }
  const { error } = await getClient().from('bookings').update(patch)
    .eq('shop_id', shopId).eq('id', b.id);
  if (error) {
    if (error.code === '23505') {
      const e = new Error('Slot already booked');
      e.code = 'SLOT_TAKEN';
      throw e;
    }
    throw error;
  }
}

// ── Reviews ───────────────────────────────────────────────────────────────────
function mapReview(r) {
  if (!r) return null;
  return {
    id:          r.id,
    shopId:      r.shop_id,
    bookingId:   r.booking_id,
    staffId:     r.staff_id,
    userId:      r.user_id,
    userName:    r.user_name,
    rating:      r.rating,
    comment:     r.comment || '',
    token:       r.token,
    createdAt:   r.created_at,
    submittedAt: r.submitted_at || null,
  };
}

// Create a pending review row (no rating/comment yet — those land when the
// user submits via the emailed link). Token is unguessable.
async function createPendingReview(review) {
  const { error } = await getClient().from('reviews').insert({
    id:          review.id,
    shop_id:     review.shopId,
    booking_id:  review.bookingId,
    staff_id:    review.staffId,
    user_id:     review.userId,
    user_name:   review.userName,
    token:       review.token,
    rating:      null,
    comment:     null,
    created_at:  new Date().toISOString(),
    submitted_at: null,
  });
  if (error) {
    // booking_id has a UNIQUE constraint — one review per booking
    if (error.code === '23505') {
      const e = new Error('Review already exists for this booking');
      e.code = 'REVIEW_EXISTS';
      throw e;
    }
    throw error;
  }
}

// Token is globally unique (128-bit entropy) — shop_id filter not critical
async function getReviewByToken(token) {
  const { data, error } = await getClient()
    .from('reviews').select('*').eq('token', token).maybeSingle();
  if (error) throw error;
  return data ? mapReview(data) : null;
}

// Look up the review row for a given booking. Used by the in-app review flow
// so a logged-in customer can submit a review even if they never clicked the
// emailed link (or the email never fired).
async function getReviewByBookingId(shopId, bookingId) {
  const { data, error } = await getClient()
    .from('reviews').select('*').eq('shop_id', shopId).eq('booking_id', bookingId).maybeSingle();
  if (error) throw error;
  return data ? mapReview(data) : null;
}

// Get-or-create a review row for a booking. Returns the row (with token).
// Used when a customer opens "Leave a review" on a past booking in the app.
// We always go through the same reviews table so review_email_sent_at logic
// and the unique-per-booking constraint keep working.
async function getOrCreateReviewForBooking(booking) {
  const existing = await getReviewByBookingId(booking.shopId, booking.id);
  if (existing) return existing;
  const review = {
    id:        uuidv4(),
    shopId:    booking.shopId,
    bookingId: booking.id,
    staffId:   booking.staffId,
    userId:    booking.userId,
    userName:  booking.userName,
    token:     uuidv4().replace(/-/g, '') + uuidv4().replace(/-/g, ''),
  };
  try {
    await createPendingReview(review);
  } catch (e) {
    if (e.code !== 'REVIEW_EXISTS' && e.code !== '23505') throw e;
  }
  return await getReviewByBookingId(booking.shopId, booking.id);
}

async function submitReview(token, rating, comment) {
  const r = Number(rating);
  if (!Number.isFinite(r) || r < 1 || r > 5) {
    const e = new Error('Rating must be 1-5'); e.code = 'BAD_RATING'; throw e;
  }
  const c = String(comment || '').slice(0, 300);
  const { error } = await getClient().from('reviews').update({
    rating: Math.round(r), comment: c, submitted_at: new Date().toISOString(),
  }).eq('token', token).is('submitted_at', null); // can only submit once
  if (error) throw error;
}

// All reviews (submitted or pending) belonging to a single user — used by
// the my-bookings listing to add a `reviewable` / `reviewSubmitted` flag per
// booking without N round-trips.
async function getReviewsByUser(shopId, userId) {
  const { data, error } = await getClient()
    .from('reviews').select('booking_id, submitted_at, rating')
    .eq('shop_id', shopId).eq('user_id', userId);
  if (error) throw error;
  return data || [];
}

async function getStaffReviews(shopId, staffId, limit = 20) {
  const { data, error } = await getClient()
    .from('reviews').select('id, rating, comment, user_name, submitted_at')
    .eq('shop_id', shopId).eq('staff_id', staffId)
    .not('submitted_at', 'is', null)
    .order('submitted_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data || []).map(r => ({
    id: r.id, rating: r.rating, comment: r.comment || '',
    userName: r.user_name, submittedAt: r.submitted_at,
  }));
}

// Bulk version of getStaffReviewStats — one query, grouped client-side.
// Returns { [staffId]: { avg, count, distribution: [c1,c2,c3,c4,c5] } }.
// Used by the public staff-list endpoint to avoid N queries on page load.
async function getStaffReviewStatsBulk(shopId) {
  const { data, error } = await getClient()
    .from('reviews').select('staff_id, rating')
    .eq('shop_id', shopId).not('submitted_at', 'is', null);
  if (error) throw error;
  const rows = data || [];
  const byStaff = {};
  for (const r of rows) {
    const sid = r.staff_id;
    if (!byStaff[sid]) byStaff[sid] = { sum: 0, count: 0, distribution: [0, 0, 0, 0, 0] };
    const n = Math.round(Number(r.rating) || 0);
    byStaff[sid].sum += Number(r.rating) || 0;
    byStaff[sid].count++;
    if (n >= 1 && n <= 5) byStaff[sid].distribution[n - 1]++;
  }
  const out = {};
  for (const [sid, s] of Object.entries(byStaff)) {
    out[sid] = { avg: s.count ? s.sum / s.count : null, count: s.count, distribution: s.distribution };
  }
  return out;
}

async function getStaffReviewStats(shopId, staffId) {
  const { data, error } = await getClient()
    .from('reviews').select('rating')
    .eq('shop_id', shopId).eq('staff_id', staffId)
    .not('submitted_at', 'is', null);
  if (error) throw error;
  const rows = data || [];
  if (!rows.length) return { avg: null, count: 0, distribution: [0,0,0,0,0] };
  const sum = rows.reduce((acc, r) => acc + (Number(r.rating) || 0), 0);
  // Distribution by star: index 0 = 1-star count, index 4 = 5-star count
  const distribution = [0, 0, 0, 0, 0];
  for (const r of rows) {
    const n = Math.round(Number(r.rating) || 0);
    if (n >= 1 && n <= 5) distribution[n - 1]++;
  }
  return { avg: sum / rows.length, count: rows.length, distribution };
}

// Shop-wide review overview — aggregated per staff member. Used by the
// admin "Reviews" pane. Returns numbers only (no comment text) so it's
// cheap and safe to render in a table.
async function getShopReviewOverview(shopId) {
  const { data, error } = await getClient()
    .from('reviews').select('staff_id, rating, submitted_at')
    .eq('shop_id', shopId).not('submitted_at', 'is', null);
  if (error) throw error;
  const rows = data || [];

  // Group by staff_id
  const byStaff = {};
  let shopSum = 0, shopCount = 0;
  const shopDist = [0, 0, 0, 0, 0];
  for (const r of rows) {
    const n = Math.round(Number(r.rating) || 0);
    if (n < 1 || n > 5) continue;
    const sid = r.staff_id || 'unknown';
    if (!byStaff[sid]) byStaff[sid] = { count: 0, sum: 0, distribution: [0,0,0,0,0] };
    byStaff[sid].count++;
    byStaff[sid].sum += n;
    byStaff[sid].distribution[n - 1]++;
    shopSum += n;
    shopCount++;
    shopDist[n - 1]++;
  }

  // Resolve staff names so the UI doesn't have to do a second round-trip
  const staff = await getStaffList(shopId);
  const nameById = {};
  for (const s of staff) nameById[s.id] = s.name;

  const perStaff = Object.keys(byStaff).map(sid => ({
    staffId: sid,
    name:    nameById[sid] || '(removed)',
    count:   byStaff[sid].count,
    avg:     byStaff[sid].count ? byStaff[sid].sum / byStaff[sid].count : null,
    distribution: byStaff[sid].distribution,
  })).sort((a, b) => (b.count - a.count) || ((b.avg||0) - (a.avg||0)));

  return {
    shopAvg:   shopCount ? shopSum / shopCount : null,
    shopCount,
    shopDistribution: shopDist,
    perStaff,
  };
}

// Latest submitted reviews with a comment, across all staff for the shop.
// Joins the staff name via FK so callers don't need a second round-trip.
async function getShopLatestReviews(shopId, limit = 6) {
  const { data, error } = await getClient()
    .from('reviews')
    .select('id, rating, comment, user_name, submitted_at, staff:staff_id(name)')
    .eq('shop_id', shopId)
    .not('submitted_at', 'is', null)
    .not('comment', 'is', null)
    .neq('comment', '')
    .order('submitted_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data || []).map(r => ({
    id:          r.id,
    rating:      r.rating,
    comment:     r.comment || '',
    userName:    r.user_name,
    staffName:   r.staff?.name || null,
    submittedAt: r.submitted_at,
  }));
}

// System-level: intentionally cross-tenant. Returns all shops for job dispatch.
// Find bookings whose review email is due to be sent: status=completed,
// review_requested=true, no email sent yet, request was at least
// `delayMinutes` ago, and we haven't exceeded the per-booking attempts cap.
// Used by the background scheduler.
async function getBookingsPendingReviewEmail(delayMinutes = 60, maxAttempts = 5) {
  const cutoff = new Date(Date.now() - delayMinutes * 60 * 1000).toISOString();
  const { data, error } = await getClient()
    .from('bookings').select('*')
    .eq('status', 'completed')
    .eq('review_requested', true)
    .is('review_email_sent_at', null)
    .lte('review_requested_at', cutoff)
    .lt('review_email_attempts', maxAttempts)
    .limit(50);
  if (error) throw error;
  return (data || []).map(mapBooking);
}

// ── Customers ─────────────────────────────────────────────────────────────────
// Page through bookings in chunks of PostgREST's default cap (1000) so shops
// with more than 1000 non-cancelled bookings don't silently get a truncated
// customer list. Each page is sorted by date DESC; we stop when the server
// returns fewer rows than requested.
const CUSTOMER_PAGE_SIZE = 1000;
const CUSTOMER_MAX_ROWS  = 20000; // hard cap — protects memory on huge shops.

async function _aggregateCustomerBookings(buildQuery) {
  const map = {};
  let offset = 0;
  let pageCount;
  let scanned = 0;
  do {
    const { data, error } = await buildQuery()
      .order('date', { ascending: false })
      .range(offset, offset + CUSTOMER_PAGE_SIZE - 1);
    if (error) throw error;
    const rows = data || [];
    pageCount = rows.length;
    for (const b of rows) {
      if (!map[b.user_id]) {
        map[b.user_id] = {
          id: b.user_id, name: b.user_name, email: b.user_email,
          phone: b.user_phone || null, count: 0, last: b.date,
        };
      }
      map[b.user_id].count++;
      if (b.date > map[b.user_id].last) map[b.user_id].last = b.date;
    }
    offset += pageCount;
    scanned += pageCount;
    if (scanned >= CUSTOMER_MAX_ROWS) break;
  } while (pageCount === CUSTOMER_PAGE_SIZE);
  return Object.values(map).sort((a, b) => b.count - a.count);
}

async function getCustomers(shopId) {
  return _aggregateCustomerBookings(() => getClient()
    .from('bookings').select('user_id, user_name, user_email, user_phone, date')
    .eq('shop_id', shopId).neq('status', 'cancelled'));
}

// Same as getCustomers but scoped to a single staff member's bookings.
async function getCustomersByStaff(shopId, staffId) {
  return _aggregateCustomerBookings(() => getClient()
    .from('bookings').select('user_id, user_name, user_email, user_phone, date')
    .eq('shop_id', shopId).eq('staff_id', staffId).neq('status', 'cancelled'));
}

// Find or create a user for a walk-in / phone booking.
// Resolve "who is this customer?" for a staff-initiated booking.
//
// Identity rule: email IS the user. If an email is supplied and it already
// exists in the users table — whether the user has a password, a Google ID,
// or is a previous walk-in — we always return that row. There is no "is this
// a real account?" confirm prompt because that prompt was the root cause of
// orphan waitlist rows: staff would dismiss it, the call would create a fresh
// walk-in with a different user_id, and the waitlist entry under the real
// user's id would never get cleaned up.
//
// Resolution order:
//   1. If email is supplied → look it up. Found → return. Not found → create
//      a new walk-in row with that email and return.
//   2. No email → dedup by phone across ALL users (not just walk-ins).
//   3. No phone → dedup by name among walk-ins with no phone on file.
//   4. Last resort → create a new walk-in with a synthetic placeholder email.
//
// The legacy second argument is accepted (and ignored) so any in-flight calls
// from older route code don't crash on rollout.
async function findOrCreateWalkInUser(shopId, { name, email, phone }, _legacyArg) {
  const trimmedEmail = email ? email.toLowerCase().trim() : null;
  const trimmedPhone = phone ? phone.trim() : null;
  const trimmedName  = (name  || '').trim();

  // 1. Email present → email IS identity. Look up; create if unknown.
  if (trimmedEmail) {
    const existing = await getUserByEmail(trimmedEmail);
    if (existing) return existing;
    // Unknown email — create a new walk-in row pinned to that email so future
    // lookups land on the same user_id.
    const fresh = {
      id:        uuidv4(),
      name:      trimmedName || 'Customer',
      email:     trimmedEmail,
      phone:     trimmedPhone,
      password:  null,
      googleId:  null,
      avatar:    null,
      provider:  'walkin',
      createdAt: new Date().toISOString(),
    };
    await saveUser(fresh);
    return fresh;
  }

  // 2. No email → match by phone, scoped to users who have at least one booking
  // at this shop. A cross-tenant phone lookup would leak users across shops.
  // Phone is selective, so we query users first (no booking-count limit needed),
  // then verify per-shop affinity via the bookings table.
  if (trimmedPhone) {
    const { data: phoneMatches } = await getClient().from('users')
      .select('*').eq('phone', trimmedPhone);
    if (phoneMatches && phoneMatches.length) {
      const ids = phoneMatches.map(u => u.id);
      const { data: shopBks } = await getClient()
        .from('bookings').select('user_id')
        .eq('shop_id', shopId).in('user_id', ids).limit(1);
      if (shopBks && shopBks.length) {
        const matched = phoneMatches.find(u => u.id === shopBks[0].user_id);
        if (matched) return mapUser(matched);
      }
    }
  }

  // 3. No phone → match by name among walk-ins that also had no phone. This
  // is the same conservative rule as before; name-matching across users with
  // contact info would be too risky.
  if (!trimmedPhone && trimmedName) {
    const { data, error } = await getClient().from('users')
      .select('*').eq('provider', 'walkin').is('phone', null).ilike('name', trimmedName).limit(1);
    if (!error && data && data.length) return mapUser(data[0]);
  }

  // 4. Truly new walk-in. Use a synthetic placeholder email so the unique
  // constraint on users.email doesn't collide across multiple emailless walk-ins.
  const user = {
    id:        uuidv4(),
    name:      trimmedName || 'Walk-in Customer',
    email:     `walkin-${uuidv4()}@walkin.invalid`,
    phone:     trimmedPhone,
    password:  null,
    googleId:  null,
    avatar:    null,
    provider:  'walkin',
    createdAt: new Date().toISOString(),
  };
  await saveUser(user);
  return user;
}

// Helper: is this email a placeholder (no real address)?
// Matches both new (@walkin.invalid) and legacy (@no-email.local) shapes.
function isPlaceholderEmail(email) {
  if (!email) return true;
  return /@walkin\.invalid$/i.test(email) || /@no-email\.local$/i.test(email);
}

// ── Settings ──────────────────────────────────────────────────────────────────
async function getSetting(shopId, key) {
  const { data, error } = await getClient()
    .from('settings').select('value').eq('shop_id', shopId).eq('key', key).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return typeof data.value === 'string' ? JSON.parse(data.value) : data.value;
}
async function setSetting(shopId, key, value) {
  const { error } = await getClient()
    .from('settings').upsert({ shop_id: shopId, key, value }, { onConflict: 'shop_id,key' });
  if (error) throw error;
}

// ── Services ──────────────────────────────────────────────────────────────────
async function getServices(shopId) {
  const { data, error } = await getClient()
    .from('services').select('*').eq('shop_id', shopId).order('name_en');
  if (error) throw error;
  return (data || []).map(s => ({
    id: s.id, name_en: s.name_en, name_el: s.name_el || null,
    duration: s.duration, price: Number(s.price),
  }));
}

async function saveServices(shopId, services) {
  const existing    = await getServices(shopId);
  const incomingIds = new Set();
  const rows = (services || []).map(s => {
    const id = (s.id && !String(s.id).startsWith('new_')) ? s.id : uuidv4();
    incomingIds.add(id);
    return {
      id, shop_id: shopId,
      name_en:  (s.name_en || s.name || '').trim(),
      name_el:  (s.name_el || '').trim() || null,
      duration: Number(s.duration) || 30,
      price:    Number(s.price)    || 0,
    };
  });
  if (rows.length) {
    const { error } = await getClient().from('services').upsert(rows, { onConflict: 'id' });
    if (error) throw error;
  }
  const toDelete = existing.filter(e => !incomingIds.has(e.id)).map(e => e.id);
  if (toDelete.length) {
    const { error } = await getClient().from('services').delete().eq('shop_id', shopId).in('id', toDelete);
    if (error) throw error;
  }
}

// ── Config ────────────────────────────────────────────────────────────────────
async function getConfig(shopId) {
  const defaults = {
    businessName: 'Your Business', address: '', phone: '',
    workingHours: { start: '09:00', end: '19:00' },
    workingDays:  [1, 2, 3, 4, 5, 6],
    slotDuration: 30,
    lat: null, lng: null,
    // Shop timezone — used for date-string calculations (e.g. "today"). Defaults
    // to the server's local TZ if not set. IANA format (e.g. 'Europe/Athens').
    timezone: process.env.DEFAULT_TIMEZONE || 'Europe/Athens',
  };
  const { data: shop } = await getClient().from('shops').select('name').eq('id', shopId).maybeSingle();
  const saved  = await getSetting(shopId, 'config');
  const merged = { ...defaults, ...(saved || {}) };
  if (shop && (!merged.businessName || merged.businessName === 'Your Business'))
    merged.businessName = shop.name;
  return merged;
}
async function saveConfig(shopId, cfg) {
  await setSetting(shopId, 'config', cfg);
  if (cfg.businessName) {
    await getClient().from('shops').update({ name: cfg.businessName }).eq('id', shopId);
  }
}

async function getEmailConfig(shopId) { return getSetting(shopId, 'email_config'); }
async function saveEmailConfig(shopId, cfg) {
  if (cfg === null) {
    // Revert to env-var defaults by removing the per-shop override entirely.
    // We must DELETE rather than upsert(null) because the settings.value column
    // is NOT NULL — PostgREST would reject a SQL-null upsert with a constraint error.
    const { error } = await getClient().from('settings')
      .delete().eq('shop_id', shopId).eq('key', 'email_config');
    if (error) throw error;
    return;
  }
  await setSetting(shopId, 'email_config', cfg);
}

async function getStaffServices(shopId) { return (await getSetting(shopId, 'staff_services')) || {}; }
async function saveStaffServices(shopId, map) { await setSetting(shopId, 'staff_services', map); }

// Pure predicate: may `staffId` be booked for `serviceId`, given the shop's
// staff_services assignment map? Mirrors the public booking contract (the
// GET /api/bookings/staff?serviceId filter in routes/bookings.js):
//   • If NO stylist in the shop has any service assigned, the feature is
//     unconfigured → allow everything, so a brand-new shop can still take
//     manual/walk-in bookings before assignments are set up.
//   • Once ANY assignment exists, the shop is using the feature: a stylist
//     performs a service only if it's in their own list. An empty/absent list
//     therefore means that stylist performs nothing — exactly as the public
//     flow hides an unassigned stylist from every service.
function staffPerformsService(assignments, staffId, serviceId) {
  const inUse = assignments && Object.values(assignments).some(a => Array.isArray(a) && a.length > 0);
  if (!inUse) return true;
  const assigned = assignments[staffId];
  return Array.isArray(assigned) && assigned.includes(serviceId);
}

// ── Waitlist ──────────────────────────────────────────────────────────────────
async function addToWaitlist(shopId, entry) {
  const { error } = await getClient().from('waitlist').insert({
    id: entry.id, shop_id: shopId,
    user_id: entry.userId, user_name: entry.userName, user_email: entry.userEmail,
    service_id: entry.serviceId, service_name: entry.serviceName,
    staff_id: entry.staffId, staff_name: entry.staffName,
    date: entry.date, time: entry.time,
    notified: false, created_at: new Date().toISOString(),
  });
  if (error) {
    if (error.code === '23505') {
      const e = new Error('Already on waitlist');
      e.code = 'ALREADY_WAITLISTED';
      throw e;
    }
    throw error;
  }
}

async function claimWaitersForSlot(shopId, staffId, date, time) {
  const { data, error } = await getClient().rpc('claim_all_waiters', {
    p_shop_id: shopId, p_staff_id: staffId, p_date: date, p_time: time,
  });
  if (error) throw error;
  return (data || []).map(mapWaitlist);
}

async function getWaitlistByUser(shopId, userId) {
  const { data, error } = await getClient()
    .from('waitlist').select('*').eq('shop_id', shopId).eq('user_id', userId)
    .order('date').order('time');
  if (error) throw error;
  return (data || []).map(mapWaitlist);
}
async function removeFromWaitlist(shopId, id, userId) {
  const { error } = await getClient().from('waitlist').delete()
    .eq('shop_id', shopId).eq('id', id).eq('user_id', userId);
  if (error) throw error;
}

// Remove a user's waitlist entries for any slot with the same stylist on the
// same date as the booking they just made. Called from booking-create flows
// (customer self-book + staff manual book) so a customer who waitlisted ANY
// time slot with stylist X on day D no longer shows as "still waiting" once
// they have a confirmed booking with stylist X on day D.
//
// Why not just match the exact (staff, date, time)? Because a customer who
// waitlisted 14:00 and then booked 14:30 with the same stylist on the same
// day clearly had their wait satisfied. Stricter matching used to leave
// orphan "still waiting" rows after a successful booking, which is what staff
// were seeing on the waitlist panel.
//
// We DO NOT touch waitlist rows for a DIFFERENT stylist or a DIFFERENT date —
// the customer presumably still wants those.
//
// Silent no-op if nothing matches. Returns the count of rows removed.
async function removeWaitlistByUserSlot(shopId, userId, staffId, date, _timeIgnored) {
  if (!userId || !staffId || !date) return 0;
  const { data, error } = await getClient().from('waitlist').delete()
    .eq('shop_id', shopId).eq('user_id', userId)
    .eq('staff_id', staffId).eq('date', date)
    .select('id');
  if (error) {
    // Don't break the booking flow if this fails — log + continue.
    console.error('[waitlist] removeByUserSlot failed:', error.message);
    return 0;
  }
  return (data || []).length;
}

// ── Delete staff member ───────────────────────────────────────────────────
async function deleteStaff(shopId, staffId) {
  // Remove from staff_services assignments first
  const assignments = await getStaffServices(shopId);
  if (assignments[staffId]) {
    delete assignments[staffId];
    await saveStaffServices(shopId, assignments);
  }
  // Remove the per-staff schedule row (new layout) AND, defensively, scrub
  // the legacy single-blob key if it still exists.
  await getClient().from('settings').delete()
    .eq('shop_id', shopId).eq('key', 'staff_schedule:' + staffId)
    .then(() => {}, () => {});
  try {
    const legacy = await getSetting(shopId, 'staff_schedules');
    if (legacy && legacy[staffId]) {
      delete legacy[staffId];
      await setSetting(shopId, 'staff_schedules', legacy);
    }
  } catch (_e) {}
  // Delete the staff row (CASCADE handles reviews, but bookings reference
  // staff_name as text so historical data is preserved)
  const { error } = await getClient().from('staff').delete()
    .eq('shop_id', shopId).eq('id', staffId);
  if (error) throw error;
}

// ── Per-staff schedules ──────────────────────────────────────────────────
// Each staff member's schedule lives under its own settings key
// 'staff_schedule:<staffId>'. Previously the whole map was stored under a
// single 'staff_schedules' key — concurrent saves by different staff would
// overwrite each other's entries (last-write-wins on the JSON blob).
// We still read the legacy 'staff_schedules' key as a fallback so existing
// data keeps working without a migration; new writes always go to the
// per-staff keys.
async function getStaffSchedules(shopId) {
  // Pull every per-staff row in a single query.
  const { data, error } = await getClient()
    .from('settings').select('key, value')
    .eq('shop_id', shopId).like('key', 'staff_schedule:%');
  const out = {};
  if (!error && data) {
    for (const row of data) {
      const id = row.key.slice('staff_schedule:'.length);
      let val;
      try { val = typeof row.value === 'string' ? JSON.parse(row.value) : row.value; }
      catch (_e) { console.error('[db] corrupt staff_schedule row for', id); continue; }
      if (id && val) out[id] = val;
    }
  }
  // Legacy single-blob fallback (only fills in staff ids missing from per-key data).
  const legacy = (await getSetting(shopId, 'staff_schedules')) || {};
  for (const [id, val] of Object.entries(legacy)) {
    if (!out[id]) out[id] = val;
  }
  return out;
}

// Save a partial map: only the staff ids present in `map` are written.
// Each id gets its own settings row, so concurrent writers updating
// different ids no longer overwrite each other.
async function saveStaffSchedules(shopId, map) {
  if (!map || typeof map !== 'object') return;
  const ids = Object.keys(map);
  if (!ids.length) return;
  // Use upsert for atomicity per row.
  const rows = ids.map(id => ({
    shop_id: shopId,
    key:     'staff_schedule:' + id,
    value:   map[id],
  }));
  const { error } = await getClient()
    .from('settings').upsert(rows, { onConflict: 'shop_id,key' });
  if (error) throw error;
}

// ── Staff stats (booking count + review avg) ─────────────────────────────
// Returns { [staffId]: { bookings: N, avgRating: X|null, reviewCount: N } }
async function getStaffStats(shopId) {
  // Count bookings per staff (non-cancelled)
  const { data: bkData, error: bkErr } = await getClient()
    .from('bookings').select('staff_id')
    .eq('shop_id', shopId).neq('status', 'cancelled');
  if (bkErr) throw bkErr;

  const bkMap = {};
  for (const b of (bkData || [])) {
    bkMap[b.staff_id] = (bkMap[b.staff_id] || 0) + 1;
  }

  // Review stats per staff (submitted only)
  const { data: rvData, error: rvErr } = await getClient()
    .from('reviews').select('staff_id, rating')
    .eq('shop_id', shopId).not('submitted_at', 'is', null);
  if (rvErr) throw rvErr;

  const rvMap = {};
  for (const r of (rvData || [])) {
    if (!rvMap[r.staff_id]) rvMap[r.staff_id] = { sum: 0, count: 0 };
    rvMap[r.staff_id].sum += Number(r.rating) || 0;
    rvMap[r.staff_id].count++;
  }

  // Merge
  const allIds = new Set([...Object.keys(bkMap), ...Object.keys(rvMap)]);
  const result = {};
  for (const id of allIds) {
    const rv = rvMap[id];
    result[id] = {
      bookings:    bkMap[id] || 0,
      avgRating:   rv ? (rv.sum / rv.count) : null,
      reviewCount: rv ? rv.count : 0,
    };
  }
  return result;
}

// System-level: intentionally cross-tenant. Returns all shops for job dispatch.
// Find bookings whose 24-hour reminder is due. Returns a coarse list (status
// confirmed, no reminder sent yet, date within today..tomorrow+1). The exact
// "≈ 24h from now" filter must be applied by the caller using the shop's
// timezone — we can't do it here because multiple shops with different
// timezones may be returned in one batch.
async function getBookingsPendingReminder() {
  const now = new Date();
  const today = now.toISOString().split('T')[0];
  // +2 days buffer — covers any timezone offset for "tomorrow" in the shop's local time.
  const horizon = new Date(now.getTime() + 48 * 60 * 60 * 1000).toISOString().split('T')[0];
  const { data, error } = await getClient()
    .from('bookings').select('*')
    .eq('status', 'confirmed')
    .is('reminder_sent_at', null)
    .gte('date', today).lte('date', horizon)
    .limit(200);
  if (error) {
    if (error.message && /reminder_sent_at/i.test(error.message)) return []; // not migrated yet
    throw error;
  }
  return (data || []).map(mapBooking);
}

// Compute the UTC instant for a "YYYY-MM-DD HH:mm" wall-clock in `tz`.
// Returns a millisecond timestamp. Robust to DST because we ask Intl what the
// UTC offset is at noon of that day in that zone.
function instantFromShopLocal(dateStr, timeStr, tz) {
  const [h, m] = (timeStr || '00:00').split(':').map(Number);
  const [y, mo, d] = dateStr.split('-').map(Number);
  // Probe the offset at the target date/time. Use an iterative correction so
  // DST transitions are handled. One round of correction is enough in practice.
  let utcGuess = Date.UTC(y, mo - 1, d, h, m, 0);
  for (let i = 0; i < 2; i++) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(new Date(utcGuess));
    const get = (t) => parseInt(parts.find(p => p.type === t).value, 10);
    const wallY = get('year'), wallMo = get('month'), wallD = get('day');
    let wallH = get('hour'), wallM = get('minute');
    if (wallH === 24) wallH = 0; // some zones format 00 as 24
    const wallUtc = Date.UTC(wallY, wallMo - 1, wallD, wallH, wallM, 0);
    const offset = wallUtc - utcGuess; // ms that local is ahead of UTC
    utcGuess = Date.UTC(y, mo - 1, d, h, m, 0) - offset;
  }
  return utcGuess;
}

async function markReminderSent(shopId, bookingId) {
  const { error } = await getClient().from('bookings')
    .update({ reminder_sent_at: new Date().toISOString() })
    .eq('shop_id', shopId).eq('id', bookingId);
  if (error && !/reminder_sent_at/i.test(error.message)) throw error;
}

// ── Locations ────────────────────────────────────────────────────────────
function mapLocation(r) {
  return {
    id:       r.id,
    shopId:   r.shop_id,
    name:     r.name,
    address:  r.address || '',
    phone:    r.phone   || null,
    mapsUrl:  r.maps_url || null,
    lat:      r.lat,
    lng:      r.lng,
    timezone: r.timezone || null,
    workingHours: r.working_hours || null,
    workingDays:  r.working_days  || null,
  };
}

async function getLocations(shopId) {
  const { data, error } = await getClient()
    .from('locations').select('*').eq('shop_id', shopId).order('name');
  if (error) {
    // Table missing → behave as if no locations are configured rather than crashing
    if (error.message && /relation .*locations.* does not exist/i.test(error.message)) {
      return [];
    }
    throw error;
  }
  return (data || []).map(mapLocation);
}

// Whole-list replace: insert new rows, update existing, delete missing. Lets
// the admin manage all locations from one form like staff_services / services.
async function saveLocations(shopId, locations) {
  const existing = await getLocations(shopId);
  const incomingIds = new Set();
  const rows = (locations || []).map(l => {
    const id = (l.id && !String(l.id).startsWith('new_')) ? l.id : uuidv4();
    incomingIds.add(id);
    return {
      id,
      shop_id:  shopId,
      name:     (l.name || 'Main').toString().trim().slice(0, 100),
      address:  (l.address || '').toString().slice(0, 300),
      phone:    l.phone ? l.phone.toString().slice(0, 30) : null,
      maps_url: l.mapsUrl || l.maps_url || null,
      lat:      Number.isFinite(parseFloat(l.lat)) ? parseFloat(l.lat) : null,
      lng:      Number.isFinite(parseFloat(l.lng)) ? parseFloat(l.lng) : null,
      timezone: l.timezone || null,
      working_hours: l.workingHours || null,
      working_days:  l.workingDays  || null,
    };
  });
  if (rows.length) {
    const { error } = await getClient().from('locations').upsert(rows, { onConflict: 'id' });
    if (error) throw error;
  }
  const toDelete = existing.filter(e => !incomingIds.has(e.id)).map(e => e.id);
  if (toDelete.length) {
    const { error } = await getClient().from('locations').delete().eq('shop_id', shopId).in('id', toDelete);
    if (error) throw error;
  }
}

// Staff list joined with their location's display name. Used by booking carousel.
async function getStaffWithLocations(shopId) {
  const staff = await getStaffList(shopId);
  if (!staff.length) return staff;
  let locs = [];
  try { locs = await getLocations(shopId); }
  catch (e) { /* graceful: no locations table → just return staff as-is */ }
  const byId = new Map(locs.map(l => [l.id, l]));
  return staff.map(s => {
    const loc = s.locationId ? byId.get(s.locationId) : null;
    return {
      ...s,
      location: loc ? { id: loc.id, name: loc.name, address: loc.address } : null,
    };
  });
}

// Return the FULL location object (including lat/lng/maps_url/phone) for a
// given staff member. Used by booking-confirmation emails so the customer gets
// the right "Get directions" link for the stylist they booked. Falls back to
// the shop's main address/coords (from `config`) when:
//   - the staff has no locationId set
//   - the locations table is missing or empty
//   - the referenced location row no longer exists
// Returns null if nothing at all is configured (older shops without an address).
async function getStaffLocation(shopId, staffId) {
  let staff = null;
  try { staff = await getStaffById(shopId, staffId); } catch (_e) {}
  // 1. Per-staff location
  if (staff && staff.locationId) {
    try {
      const locs = await getLocations(shopId);
      const loc = locs.find(l => l.id === staff.locationId);
      if (loc && (loc.address || (loc.lat != null && loc.lng != null))) {
        return {
          name:    loc.name || null,
          address: loc.address || '',
          phone:   loc.phone || null,
          lat:     loc.lat,
          lng:     loc.lng,
          mapsUrl: loc.mapsUrl || null,
        };
      }
    } catch (_e) {}
  }
  // 2. Fallback to shop config
  try {
    const cfg = await getConfig(shopId);
    if (cfg && (cfg.address || (cfg.lat != null && cfg.lng != null))) {
      return {
        name:    cfg.businessName || null,
        address: cfg.address || '',
        phone:   cfg.phone || null,
        lat:     cfg.lat != null ? cfg.lat : null,
        lng:     cfg.lng != null ? cfg.lng : null,
        mapsUrl: null,
      };
    }
  } catch (_e) {}
  return null;
}

// Edit photo/email/locationId. The endpoint already checks permission.
async function updateStaffProfile(shopId, staffId, { photo, email, locationId }) {
  const row = {};
  if (photo !== undefined) {
    if (photo) {
      try {
        const u = new URL(photo);
        if (u.protocol !== 'https:') throw new Error('https only');
        row.photo = photo.slice(0, 500);
      } catch {
        const err = new Error('Photo must be a valid https:// URL');
        err.code = 'INVALID_PHOTO';
        throw err;
      }
    } else {
      row.photo = null;
    }
  }
  if (email      !== undefined) row.email       = (email      || '').toString().toLowerCase().trim().slice(0, 200) || null;
  if (locationId !== undefined) row.location_id = locationId || null;
  if (!Object.keys(row).length) return;
  const { error } = await getClient().from('staff').update(row)
    .eq('shop_id', shopId).eq('id', staffId);
  if (error) {
    // Survive un-migrated DBs gracefully
    if (error.message && /(email|location_id|photo).*does not exist/i.test(error.message)) {
      // Strip whatever column is missing and retry once. Best-effort.
      const cleaned = { ...row };
      ['email', 'location_id', 'photo'].forEach(c => {
        if (error.message.toLowerCase().includes(c)) delete cleaned[c];
      });
      if (Object.keys(cleaned).length) {
        const retry = await getClient().from('staff').update(cleaned)
          .eq('shop_id', shopId).eq('id', staffId);
        if (retry.error) throw retry.error;
      }
      return;
    }
    throw error;
  }
}

// ── Notifications (staff bell) ──────────────────────────────────────────
function mapNotification(r) {
  return {
    id:        r.id,
    shopId:    r.shop_id,
    staffId:   r.staff_id,
    type:      r.type,
    payload:   r.payload || {},
    readAt:    r.read_at || null,
    createdAt: r.created_at,
  };
}

async function createNotification(shopId, staffId, type, payload) {
  try {
    const { error } = await getClient().from('notifications').insert({
      id: uuidv4(),
      shop_id: shopId,
      staff_id: staffId,
      type: String(type).slice(0, 50),
      payload: payload || {},
      created_at: new Date().toISOString(),
    });
    if (error) {
      // If notifications table doesn't exist yet, silently no-op
      if (error.message && /relation .*notifications.* does not exist/i.test(error.message)) return;
      throw error;
    }
  } catch (e) {
    // Never let notification persistence break the parent flow
    console.error('[notifications] insert failed:', e.message);
  }
}

async function getNotifications(shopId, staffId, limit = 50) {
  const { data, error } = await getClient()
    .from('notifications').select('*')
    .eq('shop_id', shopId).eq('staff_id', staffId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) {
    if (error.message && /relation .*notifications.* does not exist/i.test(error.message)) return [];
    throw error;
  }
  return (data || []).map(mapNotification);
}

async function markNotificationsRead(shopId, staffId) {
  const { error } = await getClient().from('notifications')
    .update({ read_at: new Date().toISOString() })
    .eq('shop_id', shopId).eq('staff_id', staffId).is('read_at', null);
  if (error) {
    if (error.message && /relation .*notifications.* does not exist/i.test(error.message)) return;
    throw error;
  }
}

async function getUnreadNotificationCount(shopId, staffId) {
  const { count, error } = await getClient().from('notifications')
    .select('id', { count: 'exact', head: true })
    .eq('shop_id', shopId).eq('staff_id', staffId).is('read_at', null);
  if (error) {
    if (error.message && /relation .*notifications.* does not exist/i.test(error.message)) return 0;
    throw error;
  }
  return count || 0;
}

// ── Shop-wide waitlist (for staff "Waitlist" tab) ──────────────────────
// Optional per-entry position override stored in settings under 'waitlist_order'.
// Shape: { "<waitlistId>": positionNumber, ... }. Entries without an override
// sort by created_at (their natural arrival order).
async function getWaitlistOrder(shopId) {
  return (await getSetting(shopId, 'waitlist_order')) || {};
}
async function saveWaitlistOrder(shopId, order) {
  await setSetting(shopId, 'waitlist_order', order || {});
}

async function getWaitlistByShop(shopId) {
  const { data, error } = await getClient()
    .from('waitlist').select('*')
    .eq('shop_id', shopId).eq('notified', false)
    .order('date').order('time');
  if (error) throw error;
  const rows = (data || []).map(mapWaitlist);
  const order = await getWaitlistOrder(shopId);
  // Sort by: date, time, then explicit position (if any), then created_at.
  // Entries without an override get a large position so they sort after
  // explicitly-ordered ones at the same date+time.
  rows.sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    if (a.time !== b.time) return a.time.localeCompare(b.time);
    const pa = order[a.id] !== undefined ? order[a.id] : Number.MAX_SAFE_INTEGER;
    const pb = order[b.id] !== undefined ? order[b.id] : Number.MAX_SAFE_INTEGER;
    if (pa !== pb) return pa - pb;
    return (a.createdAt || '').localeCompare(b.createdAt || '');
  });
  return rows;
}

// ── Loyalty ───────────────────────────────────────────────────────────────────

const LOYALTY_DEFAULTS = {
  enabled: false,
  pointsName: 'GT Points',
  expPerBooking: 30,
  pointsPerBooking: 20,
  expPerFiveStar: 50,
  pointsPerFiveStar: 30,
  expPerEuro: 2,
  pointsPerEuro: 2,
  pointsCancelPenalty: 50,
  tierThresholds: { bronze: 0, silver: 300, gold: 1200, vip: 3000 },
};

const TIER_META = {
  bronze: { name: 'Bronze', color: '#cd7f32', sort: 0 },
  silver: { name: 'Silver', color: '#a8a9ad', sort: 1 },
  gold:   { name: 'Gold',   color: '#ffd700', sort: 2 },
  vip:    { name: 'VIP',    color: '#8b5cf6', sort: 3 },
};

async function getLoyaltyConfig(shopId) {
  const stored = await getSetting(shopId, 'loyalty_config');
  return Object.assign({}, LOYALTY_DEFAULTS, stored || {});
}

async function saveLoyaltyConfig(shopId, cfg) {
  const clampInt   = (v, min, max) => Math.min(max, Math.max(min, Math.floor(Number(v) || 0)));
  const clampFloat = (v, min, max) => Math.min(max, Math.max(min, Number(v) || 0));
  const safe = {};
  if (cfg.enabled       !== undefined) safe.enabled           = !!cfg.enabled;
  if (cfg.pointsName    !== undefined) safe.pointsName        = String(cfg.pointsName || '').slice(0, 30) || 'GT Points';
  if (cfg.expPerBooking    !== undefined) safe.expPerBooking    = clampInt(cfg.expPerBooking,    0, 9999);
  if (cfg.pointsPerBooking !== undefined) safe.pointsPerBooking = clampInt(cfg.pointsPerBooking, 0, 9999);
  if (cfg.expPerFiveStar   !== undefined) safe.expPerFiveStar   = clampInt(cfg.expPerFiveStar,   0, 9999);
  if (cfg.pointsPerFiveStar !== undefined) safe.pointsPerFiveStar = clampInt(cfg.pointsPerFiveStar, 0, 9999);
  if (cfg.expPerEuro        !== undefined) safe.expPerEuro        = clampFloat(cfg.expPerEuro,    0, 100);
  if (cfg.pointsPerEuro     !== undefined) safe.pointsPerEuro     = clampFloat(cfg.pointsPerEuro, 0, 100);
  if (cfg.pointsCancelPenalty !== undefined) safe.pointsCancelPenalty = clampInt(cfg.pointsCancelPenalty, 0, 9999);
  if (cfg.tierThresholds !== undefined) {
    const tt = cfg.tierThresholds || {};
    safe.tierThresholds = {
      bronze: 0,
      silver: clampInt(tt.silver, 1, 999999),
      gold:   clampInt(tt.gold,   1, 999999),
      vip:    clampInt(tt.vip,    1, 999999),
    };
  }
  await setSetting(shopId, 'loyalty_config', safe);
}

function resolveTier(exp, thresholds) {
  const d = LOYALTY_DEFAULTS.tierThresholds;
  const t = thresholds || d;
  // Use ?? so a legitimately-configured threshold of 0 is respected
  const tiers = [
    { key: 'vip',    min: t.vip    ?? d.vip    },
    { key: 'gold',   min: t.gold   ?? d.gold   },
    { key: 'silver', min: t.silver ?? d.silver },
    { key: 'bronze', min: t.bronze ?? 0        },
  ];
  const tier = tiers.find(t => exp >= t.min) || tiers[tiers.length - 1];
  const meta = TIER_META[tier.key];
  const ORDER = ['bronze', 'silver', 'gold', 'vip'];
  const currentIdx = ORDER.indexOf(tier.key);
  const nextKey = currentIdx < ORDER.length - 1 ? ORDER[currentIdx + 1] : null;
  return {
    key:           tier.key,
    name:          meta.name,
    color:         meta.color,
    nextThreshold: nextKey ? (t[nextKey] ?? null) : null,
    nextName:      nextKey ? TIER_META[nextKey].name : null,
  };
}

async function getOrCreateLoyaltyAccount(shopId, userId) {
  const id = `${shopId}:${userId}`;
  const { error: upsertErr } = await getClient().from('loyalty_accounts')
    .upsert({ id, shop_id: shopId, user_id: userId }, { onConflict: 'id', ignoreDuplicates: true });
  if (upsertErr) throw upsertErr;
  const { data, error } = await getClient().from('loyalty_accounts')
    .select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error(`Failed to create loyalty account for user ${userId}`);
  return data;
}

async function addLoyaltyPoints(shopId, userId, { expDelta = 0, pointsDelta = 0, type, bookingId, reviewId, rewardId, note, grantedBy } = {}) {
  const id = `${shopId}:${userId}`;
  // Single atomic SQL update via RPC — eliminates the read-modify-write race
  // condition that could cause lost updates under concurrent requests.
  // The function creates the account row if it doesn't exist yet.
  const { data: balData, error: rpcErr } = await getClient().rpc('atomic_loyalty_add_points', {
    p_id: id, p_shop_id: shopId, p_user_id: userId,
    p_exp_delta: expDelta || 0, p_points_delta: pointsDelta || 0,
  });
  if (rpcErr) throw rpcErr;
  const bal = (balData && balData[0]) || { exp: 0, points: 0 };

  const tx = {
    id: uuidv4(), shop_id: shopId, user_id: userId, type,
    exp_delta: expDelta, points_delta: pointsDelta,
    booking_id: bookingId || null, review_id: reviewId || null,
    reward_id: rewardId || null, note: note || null,
    granted_by: grantedBy || null, created_at: new Date().toISOString(),
  };
  const { error: txErr } = await getClient().from('loyalty_transactions').insert(tx);
  if (txErr) throw txErr;
  return { exp: bal.exp, points: bal.points };
}

async function getLoyaltyAccount(shopId, userId) {
  const cfg = await getLoyaltyConfig(shopId);
  const { data, error } = await getClient().from('loyalty_accounts')
    .select('*').eq('shop_id', shopId).eq('user_id', userId).maybeSingle();
  if (error) throw error;
  if (!data) return { exp: 0, points: 0, tier: resolveTier(0, cfg.tierThresholds), pointsName: cfg.pointsName };
  const tier = resolveTier(data.exp || 0, cfg.tierThresholds);
  return { exp: data.exp || 0, points: data.points || 0, tier, pointsName: cfg.pointsName };
}

async function getLoyaltyTransactions(shopId, userId, limit = 20) {
  const { data, error } = await getClient().from('loyalty_transactions')
    .select('*').eq('shop_id', shopId).eq('user_id', userId)
    .order('created_at', { ascending: false }).limit(limit);
  if (error) throw error;
  return (data || []).map(r => ({
    id: r.id, type: r.type, expDelta: r.exp_delta, pointsDelta: r.points_delta,
    bookingId: r.booking_id, note: r.note, createdAt: r.created_at,
  }));
}

async function getLoyaltyRewards(shopId, activeOnly = true) {
  let q = getClient().from('loyalty_rewards').select('*').eq('shop_id', shopId);
  if (activeOnly) q = q.eq('active', true);
  const { data, error } = await q.order('points_cost');
  if (error) throw error;
  return (data || []).map(r => ({
    id: r.id, name: r.name, description: r.description || null,
    type: r.type, value: Number(r.value), pointsCost: r.points_cost,
    minTier: r.min_tier || null, active: r.active,
  }));
}

const VALID_REWARD_TYPES = new Set(['percent_discount', 'fixed_amount', 'free_service']);

async function saveLoyaltyRewards(shopId, rewards) {
  const existing = await getLoyaltyRewards(shopId, false);
  const existingIds = new Set(existing.map(e => e.id));
  const incomingIds = new Set();
  const rows = (rewards || []).map(r => {
    const isNew = !r.id || String(r.id).startsWith('new_');
    const id = isNew ? uuidv4() : r.id;
    // Security: reject any supplied ID that doesn't already belong to this shop
    if (!isNew && !existingIds.has(id)) throw Object.assign(new Error(`Reward ${id} not found in this shop`), { code: 'FORBIDDEN' });
    incomingIds.add(id);
    const name = String(r.name || '').trim().slice(0, 100);
    if (!name) throw Object.assign(new Error('Reward name required'), { code: 'BAD_REQUEST' });
    const type = VALID_REWARD_TYPES.has(r.type) ? r.type : 'percent_discount';
    const value = Number(r.value);
    if (!Number.isFinite(value) || value < 0) throw Object.assign(new Error('Invalid reward value'), { code: 'BAD_REQUEST' });
    const pointsCost = Math.floor(Number(r.pointsCost) || 0);
    if (!Number.isFinite(pointsCost) || pointsCost < 0) throw Object.assign(new Error('Invalid points cost'), { code: 'BAD_REQUEST' });
    return {
      id, shop_id: shopId,
      name,
      description: String(r.description || '').slice(0, 300) || null,
      type,
      value: Math.max(0, value),
      points_cost: Math.max(0, pointsCost),
      min_tier: ['bronze','silver','gold','vip'].includes(r.minTier) ? r.minTier : null,
      active: r.active !== false,
    };
  });
  if (rows.length) {
    const { error } = await getClient().from('loyalty_rewards').upsert(rows, { onConflict: 'id' });
    if (error) throw error;
  }
  const toDelete = existing.filter(e => !incomingIds.has(e.id)).map(e => e.id);
  if (toDelete.length) {
    // Rewards that have been redeemed must be soft-deleted (active=false) rather
    // than hard-deleted so the coupon audit trail (loyalty_redemptions.reward_id)
    // stays intact. Rewards with no redemptions can be hard-deleted.
    const { data: used } = await getClient().from('loyalty_redemptions')
      .select('reward_id').in('reward_id', toDelete);
    const usedIds = new Set((used || []).map(r => r.reward_id).filter(Boolean));
    const softDelete = toDelete.filter(id => usedIds.has(id));
    const hardDelete = toDelete.filter(id => !usedIds.has(id));
    if (softDelete.length) {
      const { error } = await getClient().from('loyalty_rewards')
        .update({ active: false }).eq('shop_id', shopId).in('id', softDelete);
      if (error) throw error;
    }
    if (hardDelete.length) {
      const { error } = await getClient().from('loyalty_rewards')
        .delete().eq('shop_id', shopId).in('id', hardDelete);
      if (error) throw error;
    }
  }
}

async function redeemReward(shopId, userId, rewardId) {
  const [account, rewards] = await Promise.all([
    getLoyaltyAccount(shopId, userId),
    getLoyaltyRewards(shopId, true),
  ]);
  const reward = rewards.find(r => r.id === rewardId);
  if (!reward) throw Object.assign(new Error('Reward not found'), { code: 'NOT_FOUND' });

  if (reward.minTier) {
    const tierOrder = { bronze: 0, silver: 1, gold: 2, vip: 3 };
    if ((tierOrder[account.tier.key] || 0) < (tierOrder[reward.minTier] || 0))
      throw Object.assign(new Error('Tier requirement not met'), { code: 'TIER_REQUIRED' });
  }
  // Fast pre-check before acquiring the DB row lock
  if (account.points < reward.pointsCost)
    throw Object.assign(new Error('Insufficient points'), { code: 'INSUFFICIENT_POINTS' });

  // Atomically deduct points under a Postgres row-level lock. Two concurrent
  // redeems racing with the same balance can only both succeed if balance ≥ 2×cost;
  // the second one sees the already-deducted balance and returns success=false.
  const accountId = `${shopId}:${userId}`;
  const { data: rd, error: rdErr } = await getClient().rpc('atomic_loyalty_redeem', {
    p_id: accountId, p_shop_id: shopId, p_user_id: userId,
    p_points_cost: reward.pointsCost,
  });
  if (rdErr) throw rdErr;
  const dr = rd && rd[0];
  if (!dr || !dr.success)
    throw Object.assign(new Error('Insufficient points'), { code: 'INSUFFICIENT_POINTS' });

  const couponCode = shopId.toUpperCase().slice(0, 8) + '-' + require('crypto').randomBytes(5).toString('hex').toUpperCase();
  const { error: couponErr } = await getClient().from('loyalty_redemptions').insert({
    id: uuidv4(), shop_id: shopId, user_id: userId, reward_id: rewardId,
    points_spent: reward.pointsCost, coupon_code: couponCode,
    source: 'customer', created_at: new Date().toISOString(),
  });
  if (couponErr) {
    // Points were already deducted — refund them so the customer isn't left short.
    await getClient().rpc('atomic_loyalty_add_points', {
      p_id: accountId, p_shop_id: shopId, p_user_id: userId,
      p_exp_delta: 0, p_points_delta: reward.pointsCost,
    }).catch(e => console.error('[loyalty] refund after coupon insert failure:', e.message));
    throw couponErr;
  }

  // Log the deduction transaction (best-effort — the actual deduction is already committed)
  await getClient().from('loyalty_transactions').insert({
    id: uuidv4(), shop_id: shopId, user_id: userId, type: 'redemption',
    exp_delta: 0, points_delta: -reward.pointsCost,
    reward_id: rewardId, note: reward.name, created_at: new Date().toISOString(),
  }).catch(e => console.error('[loyalty] redemption tx log failed:', e.message));

  return { couponCode, reward };
}

async function adminPushReward(shopId, userId, rewardId, staffId) {
  const rewards = await getLoyaltyRewards(shopId, false);
  const reward = rewards.find(r => r.id === rewardId);
  if (!reward) throw Object.assign(new Error('Reward not found'), { code: 'NOT_FOUND' });

  const couponCode = shopId.toUpperCase().slice(0, 8) + '-' + require('crypto').randomBytes(5).toString('hex').toUpperCase();
  const { error } = await getClient().from('loyalty_redemptions').insert({
    id: uuidv4(), shop_id: shopId, user_id: userId, reward_id: rewardId,
    points_spent: 0, coupon_code: couponCode,
    source: 'admin_push', granted_by: staffId || null,
    created_at: new Date().toISOString(),
  });
  if (error) throw error;

  await addLoyaltyPoints(shopId, userId, {
    expDelta: 0, pointsDelta: 0,
    type: 'admin_push', rewardId, note: `Pushed: ${reward.name}`, grantedBy: staffId,
  });
  return { couponCode, reward };
}

async function adminGrantPoints(shopId, userId, { points, note, staffId } = {}) {
  const delta = Number(points);
  if (!Number.isFinite(delta) || delta <= 0) throw new Error('points must be a positive number');
  return addLoyaltyPoints(shopId, userId, {
    expDelta: 0, pointsDelta: delta,
    type: 'admin_grant', note: note || null, grantedBy: staffId || null,
  });
}

async function voidLoyaltyCoupon(shopId, couponCode, opts = {}) {
  const normalized = String(couponCode || '').trim().toUpperCase();
  if (!normalized) throw Object.assign(new Error('Coupon code required'), { code: 'BAD_REQUEST' });
  const reason = (opts.reason || '').toString().trim().slice(0, 200);
  const staffId = opts.staffId || null;

  // Fetch the coupon first so we can log against it and refuse if already used.
  const { data, error } = await getClient().from('loyalty_redemptions')
    .select('*').eq('shop_id', shopId).eq('coupon_code', normalized).maybeSingle();
  if (error) throw error;
  if (!data) throw Object.assign(new Error('Coupon not found'), { code: 'NOT_FOUND' });
  if (data.used_at) throw Object.assign(new Error('Coupon already used'), { code: 'ALREADY_USED' });

  // Mark used (so it can't be redeemed). A 'voided' source on the audit row
  // distinguishes voids from real redemptions.
  const { data: updated, error: updateErr } = await getClient().from('loyalty_redemptions')
    .update({ used_at: new Date().toISOString() })
    .eq('id', data.id)
    .is('used_at', null)
    .select('used_at')
    .maybeSingle();
  if (updateErr) throw updateErr;
  if (!updated) throw Object.assign(new Error('Coupon already used'), { code: 'ALREADY_USED' });

  // Log the void as a transaction for audit. Best-effort.
  addLoyaltyPoints(shopId, data.user_id, {
    expDelta: 0, pointsDelta: 0,
    type: 'coupon_voided', rewardId: data.reward_id,
    note: `Voided coupon ${normalized}${reason ? ' — ' + reason : ''}`,
    grantedBy: staffId,
  }).catch(e => console.error('[loyalty] coupon_voided tx log failed:', e.message));

  return { couponCode: normalized, reason };
}

async function consumeLoyaltyRedemption(shopId, couponCode) {
  const normalized = String(couponCode || '').trim().toUpperCase();
  if (!normalized) throw Object.assign(new Error('Coupon code required'), { code: 'BAD_REQUEST' });

  const { data, error } = await getClient().from('loyalty_redemptions')
    .select('*').eq('shop_id', shopId).eq('coupon_code', normalized).maybeSingle();
  if (error) throw error;
  if (!data) throw Object.assign(new Error('Coupon not found'), { code: 'NOT_FOUND' });
  if (data.used_at) throw Object.assign(new Error('Coupon already used'), { code: 'ALREADY_USED' });
  if (data.expires_at && new Date(data.expires_at) <= new Date()) {
    throw Object.assign(new Error('Coupon expired'), { code: 'EXPIRED' });
  }

  const { data: updated, error: updateErr } = await getClient().from('loyalty_redemptions')
    .update({ used_at: new Date().toISOString() })
    .eq('id', data.id)
    .is('used_at', null)
    .select('used_at')
    .maybeSingle();
  if (updateErr) throw updateErr;
  if (!updated) throw Object.assign(new Error('Coupon already used'), { code: 'ALREADY_USED' });

  return { ...data, used_at: updated.used_at };
}

async function getLoyaltyRedemptions(shopId, userId) {
  const { data, error } = await getClient().from('loyalty_redemptions')
    .select('*, reward:reward_id(name, type, value)')
    .eq('shop_id', shopId).eq('user_id', userId)
    .order('created_at', { ascending: false }).limit(50);
  if (error) throw error;
  return (data || []).map(r => ({
    id: r.id, couponCode: r.coupon_code, source: r.source,
    pointsSpent: r.points_spent, usedAt: r.used_at, expiresAt: r.expires_at,
    createdAt: r.created_at,
    rewardName: r.reward?.name || null, rewardType: r.reward?.type || null, rewardValue: r.reward?.value || null,
  }));
}

async function getCustomerLoyaltyBalances(shopId) {
  const cfg = await getLoyaltyConfig(shopId);
  const { data, error } = await getClient().from('loyalty_accounts')
    .select('*')
    .eq('shop_id', shopId)
    .order('exp', { ascending: false });
  if (error) throw error;

  const rows = data || [];
  const userIds = [...new Set(rows.map(r => r.user_id).filter(Boolean))];
  const usersById = new Map();
  if (userIds.length) {
    const { data: users, error: usersError } = await getClient()
      .from('users').select('id,name,email').in('id', userIds);
    if (usersError) throw usersError;
    for (const u of users || []) usersById.set(u.id, u);
  }

  return rows.map(r => {
    const user = usersById.get(r.user_id);
    return {
      userId: r.user_id,
      name: user?.name || null,
      email: user?.email || null,
      exp: r.exp || 0,
      points: r.points || 0,
      tier: resolveTier(r.exp || 0, cfg.tierThresholds),
    };
  });
}

async function getLoyaltyShopTransactions(shopId, limit = 100) {
  const { data, error } = await getClient().from('loyalty_transactions')
    .select('*')
    .eq('shop_id', shopId)
    .order('created_at', { ascending: false }).limit(limit);
  if (error) throw error;

  const rows = data || [];
  const userIds = [...new Set(rows.map(r => r.user_id).filter(Boolean))];
  const usersById = new Map();
  if (userIds.length) {
    const { data: users, error: usersError } = await getClient()
      .from('users').select('id,name').in('id', userIds);
    if (usersError) throw usersError;
    for (const u of users || []) usersById.set(u.id, u);
  }

  return rows.map(r => ({
    id: r.id,
    userId: r.user_id,
    userName: usersById.get(r.user_id)?.name || null,
    type: r.type,
    expDelta: r.exp_delta,
    pointsDelta: r.points_delta,
    bookingId: r.booking_id,
    note: r.note,
    grantedBy: r.granted_by,
    createdAt: r.created_at,
  }));
}

module.exports = {
  getClient,
  getUserById, getUserByEmail, getUserByGoogleId, saveUser, updateUserFields,
  getMarketingConsent, setMarketingConsent,
  bumpUserFailedLogin, resetUserFailedLogin, isUserLocked, deleteUserAccount,
  // Password reset
  createPasswordResetToken, getPasswordResetByToken, markPasswordResetUsed, updateUserPassword,
  purgeExpiredPasswordResets,
  // Job locks (background jobs in multi-instance deployments)
  tryAcquireJobLock, releaseJobLock,
  // Schema verification (called once at startup)
  verifySchema,
  getStaffList, getAllStaffForAuth, getStaffById, deleteStaff,
  resetStaffFailedLogin, bumpStaffFailedLogin, updateStaffAuthHash,
  saveBooking, getBookingById, getBookingsByDate, getBookingsByUser,
  getAllBookingsInRange, updateBooking,
  getBookingsPendingReminder, markReminderSent, instantFromShopLocal,
  getCustomers, getCustomersByStaff, findOrCreateWalkInUser, isPlaceholderEmail,
  getServices, saveServices,
  getConfig, saveConfig,
  getEmailConfig, saveEmailConfig,
  getStaffServices, saveStaffServices, staffPerformsService,
  getStaffSchedules, saveStaffSchedules,
  getStaffStats,
  getSetting, setSetting,
  addToWaitlist, claimWaitersForSlot, getWaitlistByUser, removeFromWaitlist,
  removeWaitlistByUserSlot,
  getWaitlistByShop, saveWaitlistOrder,
  // Locations + staff profile
  getLocations, saveLocations, getStaffWithLocations, getStaffLocation, updateStaffProfile,
  // Notifications
  createNotification, getNotifications, markNotificationsRead, getUnreadNotificationCount,
  // Review system
  createPendingReview, getReviewByToken, submitReview,
  getReviewByBookingId, getOrCreateReviewForBooking, getReviewsByUser,
  getStaffReviews, getStaffReviewStats, getStaffReviewStatsBulk, getShopReviewOverview, getShopLatestReviews,
  getBookingsPendingReviewEmail,
  // Loyalty
  getLoyaltyConfig, saveLoyaltyConfig, resolveTier,
  getLoyaltyAccount, getOrCreateLoyaltyAccount, addLoyaltyPoints, getLoyaltyTransactions,
  getLoyaltyRewards, saveLoyaltyRewards,
  redeemReward, adminPushReward, adminGrantPoints, consumeLoyaltyRedemption, voidLoyaltyCoupon,
  getLoyaltyRedemptions, getCustomerLoyaltyBalances, getLoyaltyShopTransactions,
};
