// lib/slots.js
const db = require('./db');
const email = require('./email');

async function computeSlots(shopId, date, staffId, serviceId, includePast = false, opts = {}) {
  const cfg = opts.cfg || await db.getConfig(shopId);
  // Bookings for the day can be provided by the caller — important when this
  // function runs in a loop (findNextAvailable, batch staff availability).
  // Without this, a 14-day x 6-staff lookup fires 84+ DB queries.
  const bookings = opts.bookings || await db.getBookingsByDate(shopId, date);
  const slotMinutes = cfg.slotDuration || 30;

  let requestedSvc = null;
  if (serviceId) {
    const svcs = opts.services || await db.getServices(shopId);
    requestedSvc = svcs.find(s => s.id === serviceId) || null;
  }

  const staffSchedules = opts.staffSchedules || await db.getStaffSchedules(shopId);
  const staffSched = staffSchedules[staffId] || {};

  const tz = cfg.timezone || 'UTC';
  let dayOfWeek;
  try {
    const wd = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      weekday: 'short',
    }).format(new Date(date + 'T12:00:00Z'));
    const map = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    // Fallback uses UTC, not server-local, so deployments in different
    // timezones than the shop don't shift the day-of-week.
    dayOfWeek = map[wd] != null ? map[wd] : new Date(date + 'T12:00:00Z').getUTCDay();
  } catch (e) {
    dayOfWeek = new Date(date + 'T12:00:00Z').getUTCDay();
  }
  const isoDay = dayOfWeek === 0 ? 7 : dayOfWeek;
  const workDays = staffSched.workingDays || cfg.workingDays || [1,2,3,4,5,6];
  if (!workDays.includes(isoDay)) return [];

  const staffHours = staffSched.workingHours || cfg.workingHours || {};
  const [startH, startM] = (staffHours.start || '09:00').split(':').map(Number);
  const [endH,   endM]   = (staffHours.end   || '19:00').split(':').map(Number);
  const startTotal = startH * 60 + startM;
  const endTotal   = endH   * 60 + endM;

  const staffBookings = bookings.filter(b => b.staffId === staffId && b.status !== 'cancelled');

  const slots = [];
  const todayIso = todayInTz(tz);
  const isToday = date === todayIso;
  let nowMinutesOfDay = 0;
  if (isToday) {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false,
      }).formatToParts(new Date());
      const hh = parseInt(parts.find(p => p.type === 'hour').value, 10);
      const mm = parseInt(parts.find(p => p.type === 'minute').value, 10);
      nowMinutesOfDay = hh * 60 + mm;
    } catch (e) {
      const now = new Date();
      nowMinutesOfDay = now.getHours() * 60 + now.getMinutes();
    }
  }

  for (let t = startTotal; t + slotMinutes <= endTotal; t += slotMinutes) {
    const h    = String(Math.floor(t / 60)).padStart(2, '0');
    const m    = String(t % 60).padStart(2, '0');
    const time = `${h}:${m}`;

    if (isToday && !includePast) {
      if (t <= nowMinutesOfDay) { slots.push({ time, available: false }); continue; }
    }

    const requestedDuration = requestedSvc ? requestedSvc.duration : slotMinutes;
    const slotEnd = t + requestedDuration;
    if (slotEnd > endTotal) { slots.push({ time, available: false }); continue; }

    const conflict = staffBookings.some(b => {
      const [bh, bm] = b.time.split(':').map(Number);
      const bStart = bh * 60 + bm;
      const bEnd   = bStart + (b.serviceDuration || slotMinutes);
      return t < bEnd && slotEnd > bStart;
    });
    slots.push({ time, available: !conflict });
  }
  return slots;
}

function todayInTz(timezone) {
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || 'UTC',
      year: 'numeric', month: '2-digit', day: '2-digit',
    });
    return fmt.format(new Date());
  } catch (e) {
    return new Date().toISOString().split('T')[0];
  }
}

function addDaysInTz(isoDate, days, timezone) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  dt.setUTCDate(dt.getUTCDate() + days);
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || 'UTC',
      year: 'numeric', month: '2-digit', day: '2-digit',
    });
    return fmt.format(dt);
  } catch (e) {
    return dt.toISOString().split('T')[0];
  }
}

async function findNextAvailable(shopId, staffId, serviceId, daysAhead = 14, opts = {}) {
  const cfg = opts.cfg || await db.getConfig(shopId);
  const services = opts.services || await db.getServices(shopId);
  const staffSchedules = opts.staffSchedules || await db.getStaffSchedules(shopId);
  const tz = cfg.timezone || 'UTC';
  const startIso = todayInTz(tz);

  // Pre-fetch the bookings for the entire scan window in a single DB query
  // and index them by date. Callers can also pre-supply opts.bookingsByDate
  // (e.g. the staff-list endpoint that runs this for every stylist in one
  // request — it fetches the range once and shares the result).
  let bookingsByDate = opts.bookingsByDate;
  if (!bookingsByDate) {
    const endIso = addDaysInTz(startIso, daysAhead - 1, tz);
    const rangeBookings = await db.getAllBookingsInRange(shopId, startIso, endIso);
    bookingsByDate = {};
    for (const b of rangeBookings) {
      if (!bookingsByDate[b.date]) bookingsByDate[b.date] = [];
      bookingsByDate[b.date].push(b);
    }
  }

  let iso = startIso;
  for (let i = 0; i < daysAhead; i++) {
    const slots = await computeSlots(shopId, iso, staffId, serviceId, false, {
      cfg, services, staffSchedules, bookings: bookingsByDate[iso] || [],
    });
    const first = slots.find(s => s.available);
    if (first) return { date: iso, time: first.time };
    iso = addDaysInTz(iso, 1, tz);
  }
  return null;
}

async function triggerWaitlistForSlot(shopId, staffId, date, time, baseSlot, hostname) {
  try {
    const [cfg, emailCfg] = await Promise.all([db.getConfig(shopId), db.getEmailConfig(shopId)]);
    const waiters = await db.claimWaitersForSlot(shopId, staffId, date, time);
    // Per-shop appUrl (admin-configured) wins, then env APP_URL, then the
    // request host as a last resort. Without this preference, a cancel
    // triggered on shop A could email shop B's waitlist with a shop-A URL.
    const appUrl  = (cfg.appUrl || process.env.APP_URL || 'https://' + hostname).replace(/\/+$/, '');
    const bookUrl = appUrl + '/book';
    const concurrency = Math.max(1, parseInt(process.env.WAITLIST_EMAIL_CONCURRENCY, 10) || 5);
    for (let i = 0; i < waiters.length; i += concurrency) {
      const batch = waiters.slice(i, i + concurrency);
      await Promise.all(batch.map(waiter =>
        email.sendWaitlistAvailable(waiter, baseSlot, bookUrl, cfg.businessName, emailCfg)
          .catch(e => console.error('[email] waitlist available failed for', waiter.userEmail || waiter.id, ':', e.message))
      ));
    }
    // Notify the staff member personally — one notification per affected slot,
    // not per waiter, so the staff bell doesn't get flooded when a popular slot
    // has many waiters. Fire-and-forget; never let it break the email loop.
    if (waiters.length) {
      console.log('[waitlist] Notified', waiters.length, 'waiter(s) for', date, time);
      db.createNotification(shopId, staffId, 'waitlist_promoted', {
        date, time,
        service: baseSlot && baseSlot.serviceName ? baseSlot.serviceName : null,
        waitersNotified: waiters.length,
      }).catch(e => console.error('[notification] waitlist_promoted failed:', e.message));
    }
  } catch (e) {
    console.error('[waitlist] Notification error:', e.message);
  }
}

module.exports = { computeSlots, findNextAvailable, triggerWaitlistForSlot, todayInTz, addDaysInTz };