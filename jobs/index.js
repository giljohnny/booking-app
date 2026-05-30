// jobs/index.js
const db = require('../lib/db');
const email = require('../lib/email');

const REVIEW_EMAIL_DELAY_MINUTES = parseInt(process.env.REVIEW_EMAIL_DELAY_MINUTES) || 60;
const REVIEW_EMAIL_POLL_MINUTES  = parseInt(process.env.REVIEW_EMAIL_POLL_MINUTES)  || 5;
const REVIEW_EMAIL_MAX_ATTEMPTS  = parseInt(process.env.REVIEW_EMAIL_MAX_ATTEMPTS)  || 5;

async function runReviewEmailJob() {
  // Multi-instance safety: only one instance does this work per poll cycle.
  // Lease length comfortably exceeds expected runtime; a crashed instance
  // surrenders the lease automatically once it expires.
  // Fail-open on missing table is handled in tryAcquireJobLock.
  const leaseSeconds = REVIEW_EMAIL_POLL_MINUTES * 60 + 30;
  if (!(await db.tryAcquireJobLock('review-emails', leaseSeconds))) return;
  try {
    const all = await db.getBookingsPendingReviewEmail(REVIEW_EMAIL_DELAY_MINUTES, REVIEW_EMAIL_MAX_ATTEMPTS);
    if (!all.length) return;

    // Backoff: with `attempts = N` we require (N+1) × DELAY_MINUTES to have
    // elapsed since the original review request before retrying. With the
    // default 60 min delay this yields gaps of 60/120/180/240/300 min instead
    // of hammering every 5 min after a transient failure.
    const now = Date.now();
    const due = all.filter(b => {
      const requestedAt = b.reviewRequestedAt ? Date.parse(b.reviewRequestedAt) : 0;
      if (!requestedAt) return true; // shouldn't happen, but don't strand it
      const attempts = b.reviewEmailAttempts || 0;
      const requiredAgeMs = (attempts + 1) * REVIEW_EMAIL_DELAY_MINUTES * 60 * 1000;
      return (now - requestedAt) >= requiredAgeMs;
    });
    if (!due.length) return;
    console.log('[review-job] Processing', due.length, 'pending review email(s) (of', all.length, 'eligible)');

    const byShop = new Map();
    for (const b of due) {
      if (!byShop.has(b.shopId)) byShop.set(b.shopId, []);
      byShop.get(b.shopId).push(b);
    }

    // Fallback only — the per-shop cfg.appUrl is preferred below. Without
    // per-shop appUrl, whichever Render service wins the job lock would
    // stamp its own host into EVERY tenant's review emails (cross-tenant URL
    // leak). Treat env APP_URL as a last-resort default for shops that haven't
    // configured their own URL yet.
    const fallbackAppUrl = process.env.APP_URL || '';
    for (const [shopId, bookings] of byShop) {
      let cfg, emailCfg;
      try {
        [cfg, emailCfg] = await Promise.all([db.getConfig(shopId), db.getEmailConfig(shopId)]);
      } catch (e) {
        console.error('[review-job] config load failed for', shopId, e.message);
        continue;
      }
      const shopAppUrl = (cfg.appUrl || fallbackAppUrl || '').replace(/\/+$/, '');
      if (!shopAppUrl) {
        console.warn('[review-job] no appUrl for shop', shopId, '— skipping (set cfg.appUrl in admin settings)');
        continue;
      }
      for (const booking of bookings) {
        try {
          const reviewRow = await db.getClient()
            .from('reviews').select('token, submitted_at')
            .eq('shop_id', shopId).eq('booking_id', booking.id).maybeSingle();
          const token = reviewRow.data ? reviewRow.data.token : null;
          if (!token) {
            console.warn('[review-job] No review token row for booking', booking.id, '— skipping (will retry next cycle once token is created)');
            continue;
          }
          if (reviewRow.data && reviewRow.data.submitted_at) {
            await db.updateBooking(shopId, { ...booking, reviewEmailSentAt: new Date().toISOString() });
            continue;
          }
          const reviewUrl = shopAppUrl + '/review?token=' + encodeURIComponent(token);
          await email.sendReviewRequest(booking, reviewUrl, cfg.businessName, emailCfg);
          // Email delivered. Mark as sent in a separate try so a DB failure here
          // doesn't surface as a send failure and cause a retry (which would send
          // a duplicate email). Log the error instead and accept the missed mark.
          console.log('[review-job] Sent review email for booking', booking.id);
          try {
            await db.updateBooking(shopId, {
              ...booking,
              reviewEmailSentAt: new Date().toISOString(),
              reviewEmailAttempts: (booking.reviewEmailAttempts || 0) + 1,
            });
          } catch (e2) {
            console.error('[review-job] Could not mark sent for', booking.id, '(email was delivered):', e2.message);
          }
          continue; // skip the outer catch's attempts-bump
        } catch (e) {
          const nextAttempts = (booking.reviewEmailAttempts || 0) + 1;
          console.error('[review-job] Send failed for booking', booking.id,
            '(attempt', nextAttempts, '/', REVIEW_EMAIL_MAX_ATTEMPTS + '):', e.message);
          try {
            await db.updateBooking(shopId, { ...booking, reviewEmailAttempts: nextAttempts });
          } catch (e2) {
            console.error('[review-job] Could not bump attempts for', booking.id, e2.message);
          }
        }
      }
    }
  } catch (e) {
    console.error('[review-job] Top-level error:', e.message);
  } finally {
    await db.releaseJobLock('review-emails');
  }
}

const REMINDER_POLL_MINUTES = parseInt(process.env.REMINDER_POLL_MINUTES) || 15;

async function runReminderJob() {
  // Lease covers one poll cycle plus a buffer.
  const leaseSeconds = REMINDER_POLL_MINUTES * 60 + 30;
  if (!(await db.tryAcquireJobLock('reminders', leaseSeconds))) return;
  try {
    const due = await db.getBookingsPendingReminder();
    if (!due.length) return;

    const byShop = new Map();
    for (const b of due) {
      if (!byShop.has(b.shopId)) byShop.set(b.shopId, []);
      byShop.get(b.shopId).push(b);
    }
    const now = Date.now();
    // Send if the booking is between ~2h and ~26h from now, computed in the
    // shop's own timezone. Anything outside the window is left for a later run.
    const floor  = now + 2  * 60 * 60 * 1000;
    const cutoff = now + 26 * 60 * 60 * 1000;

    const fallbackAppUrl = process.env.APP_URL || '';
    for (const [shopId, bookings] of byShop) {
      let cfg, emailCfg;
      try {
        [cfg, emailCfg] = await Promise.all([db.getConfig(shopId), db.getEmailConfig(shopId)]);
      } catch (e) {
        console.error('[reminder-job] config load failed for', shopId, e.message);
        continue;
      }
      const tz = cfg.timezone || 'UTC';
      const dueForShop = bookings.filter(b => {
        const inst = db.instantFromShopLocal(b.date, b.time, tz);
        return inst >= floor && inst <= cutoff;
      });
      if (!dueForShop.length) continue;
      // Per-shop URL so a tenant's reminder always points at that tenant's
      // domain. Falls back to env APP_URL for shops not yet configured;
      // sends without a manage link if neither is set.
      const shopAppUrl = (cfg.appUrl || fallbackAppUrl || '').replace(/\/+$/, '');
      const manageUrl  = shopAppUrl ? shopAppUrl + '/my-bookings' : null;
      console.log('[reminder-job] Sending', dueForShop.length, 'reminder(s) for shop', shopId);
      for (const booking of dueForShop) {
        if (!booking.userEmail || db.isPlaceholderEmail(booking.userEmail)) {
          await db.markReminderSent(shopId, booking.id).catch(() => {});
          continue;
        }
        try {
          await email.sendBookingReminder(booking, cfg.businessName, emailCfg, null, manageUrl);
          await db.markReminderSent(shopId, booking.id);
        } catch (e) {
          console.error('[reminder-job] Send failed for', booking.id, ':', e.message);
        }
      }
    }
  } catch (e) {
    console.error('[reminder-job] Top-level error:', e.message);
  } finally {
    await db.releaseJobLock('reminders');
  }
}

// Once-a-day GDPR cleanup of stale password reset tokens. Cheap query
// (date-indexed); we still guard against table-missing in db.js.
async function runPasswordResetPurgeJob() {
  // 12-hour lease — purge runs daily, so this is well under the interval but
  // long enough to absorb a slow query without two instances both running it.
  if (!(await db.tryAcquireJobLock('pwreset-purge', 12 * 60 * 60))) return;
  try {
    const n = await db.purgeExpiredPasswordResets();
    if (n > 0) console.log('[pwreset-purge] removed', n, 'expired token(s)');
  } catch (e) {
    console.error('[pwreset-purge] failed:', e.message);
  } finally {
    await db.releaseJobLock('pwreset-purge');
  }
}

function startJobs() {
  if (process.env.NODE_ENV !== 'test') {
    setInterval(runReviewEmailJob, REVIEW_EMAIL_POLL_MINUTES * 60 * 1000).unref();
    setTimeout(runReviewEmailJob, 30 * 1000).unref();
    setInterval(runReminderJob, REMINDER_POLL_MINUTES * 60 * 1000).unref();
    setTimeout(runReminderJob, 45 * 1000).unref();
    // Purge expired password-reset tokens once a day; first run after 2 min.
    setInterval(runPasswordResetPurgeJob, 24 * 60 * 60 * 1000).unref();
    setTimeout(runPasswordResetPurgeJob, 2 * 60 * 1000).unref();
  }
}

module.exports = { startJobs };