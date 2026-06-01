// routes/bookings.js
const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const db = require('../lib/db');
const email = require('../lib/email');
const { requireUser } = require('../middleware/auth');
const { rateLimit } = require('../middleware/rateLimit');
const { computeSlots, findNextAvailable, triggerWaitlistForSlot, todayInTz, addDaysInTz } = require('../lib/slots');
const { isValidDate, isValidTime } = require('../lib/validators');

const bookingLimiter = rateLimit({ bucket: 'booking', max: 20, windowMs: 5 * 60 * 1000 });

async function createBookingForUser({ shopId, user, serviceId, staffId, date, time, notes, source, bookedBy }) {
  const [svcList, staffList, assignments] = await Promise.all([
    db.getServices(shopId),
    db.getStaffList(shopId),
    db.getStaffServices(shopId),
  ]);
  const svc = svcList.find(s => s.id === serviceId);
  const stf = staffList.find(s => s.id === staffId);
  if (!svc) { const e = new Error('Service not found.'); e.code = 'NOT_FOUND'; throw e; }
  if (!stf) { const e = new Error('Staff not found.');   e.code = 'NOT_FOUND'; throw e; }

  // Enforce per-staff service assignment server-side. The customer UI only
  // offers assigned staff for a chosen service (GET /staff?serviceId), but a
  // crafted request could still post an unassigned stylist+service pair — so
  // we re-check here. Enforced only when the stylist has a non-empty list; an
  // empty/absent list means "unconfigured" and stays unrestricted.
  const assigned = assignments[staffId];
  if (Array.isArray(assigned) && assigned.length && !assigned.includes(serviceId)) {
    const e = new Error(`${stf.name} does not perform ${svc.name_en}.`);
    e.code = 'STAFF_SERVICE_MISMATCH';
    throw e;
  }

  // Conflict check is best-effort: there's a small window between this read
  // and the insert below where two concurrent requests can both pass.
  // The real guarantee comes from the UNIQUE constraint on
  // (shop_id, staff_id, date, time) in the bookings table — make sure that
  // index exists in your schema. saveBooking() catches the 23505 violation
  // and throws SLOT_TAKEN, which the route handlers convert to 409.
  const existing = await db.getBookingsByDate(shopId, date);
  const [nh, nm] = time.split(':').map(Number);
  const newStart = nh * 60 + nm;
  const newEnd   = newStart + (svc.duration || 30);
  const conflict = existing.some(b => {
    if (b.staffId !== staffId || b.status === 'cancelled') return false;
    const [bh, bm] = b.time.split(':').map(Number);
    const bStart = bh * 60 + bm;
    const bEnd   = bStart + (b.serviceDuration || 30);
    return newStart < bEnd && newEnd > bStart;
  });
  if (conflict) { const e = new Error('That slot was just taken. Please pick another time.'); e.code = 'SLOT_TAKEN'; throw e; }

  const booking = {
    id:              uuidv4(),
    shopId,
    userId:          user.id,
    userName:        user.name,
    userEmail:       user.email,
    userPhone:       user.phone || null,
    serviceId:       svc.id,
    serviceName:     svc.name_en,
    serviceDuration: svc.duration,
    servicePrice:    svc.price,
    staffId:         stf.id,
    staffName:       stf.name,
    date,
    time,
    notes:           (notes || '').slice(0, 500),
    status:          'confirmed',
    staffNote:       '',
    source:          source || 'online',
    bookedByStaffId:   bookedBy?.id   || null,
    bookedByStaffName: bookedBy?.name || null,
    createdAt:       new Date().toISOString(),
  };
  await db.saveBooking(booking);

  // If this user was waitlisted for the exact slot they just booked, remove
  // that waitlist row so they don't show as "still waiting". Best-effort —
  // never let it fail the booking flow. (User-initiated bookings only; for
  // walk-in / staff-created we still try, since the user id may legitimately
  // map to a registered customer.)
  db.removeWaitlistByUserSlot(shopId, booking.userId, booking.staffId, booking.date, booking.time)
    .catch(e => console.error('[waitlist] cleanup on book failed:', e.message));

  // Create notification for staff
  try {
    await db.createNotification(shopId, booking.staffId, 'new_booking', {
      bookingId: booking.id,
      customerName: booking.userName,
      service: booking.serviceName,
      date: booking.date,
      time: booking.time,
    });
  } catch (e) { console.error('[notification] Failed to create:', e.message); }

  return { booking, svc, stf };
}

// Create booking (customer)
router.post('/', requireUser, bookingLimiter, async (req, res) => {
  try {
    const { serviceId, staffId, date, time, notes } = req.body || {};
    if (!serviceId || !staffId || !date || !time)
      return res.status(400).json({ error: 'Missing required fields.' });
    if (!isValidDate(date)) return res.status(400).json({ error: 'Invalid date.' });
    if (!isValidTime(time)) return res.status(400).json({ error: 'Invalid time.' });

    const { booking } = await createBookingForUser({
      shopId: req.shopId, user: req.currentUser,
      serviceId, staffId, date, time, notes, source: 'online',
    });

    const [cfg, emailCfg, location] = await Promise.all([
      req.getConfigCached(),
      db.getEmailConfig(req.shopId),
      db.getStaffLocation(req.shopId, booking.staffId).catch(() => null),
    ]);

    // Customer confirmation — fire-and-forget
    email.sendBookingConfirmation(booking, cfg.businessName, emailCfg, location)
      .catch(e => console.error('[email] booking confirmation failed:', e.message));

    // Staff notification — fire-and-forget; failures are counted in /api/metrics
    // The in-app notification (createNotification above) is already persisted, so
    // staff can still see the booking even if this email fails.
    ;(async () => {
      try {
        const staff = await db.getStaffById(req.shopId, booking.staffId);
        if (staff && staff.email) {
          const staffBooking = { ...booking, userName: staff.name, userEmail: staff.email, notes: `[New Booking] Customer: ${booking.userName} · ${booking.userPhone || ''}${booking.notes ? '\nNote: ' + booking.notes : ''}` };
          await email.sendBookingConfirmation(staffBooking, cfg.businessName + ' (Staff)', emailCfg);
        }
      } catch (e) {
        (req.app.locals.recordError || console.error)('email_staff_notify', e);
      }
    })();

    res.json({ ok: true, bookingId: booking.id });
  } catch (e) {
    if (e.code === 'SLOT_TAKEN') return res.status(409).json({ error: e.message });
    if (e.code === 'NOT_FOUND')  return res.status(404).json({ error: e.message });
    if (e.code === 'STAFF_SERVICE_MISMATCH') return res.status(400).json({ error: e.message, code: e.code });
    console.error('Create booking error:', e);
    res.status(500).json({ error: 'Booking failed. Please try again.' });
  }
});

// Get customer's own bookings
router.get('/mine', requireUser, async (req, res) => {
  try {
    const [bookings, reviews] = await Promise.all([
      db.getBookingsByUser(req.shopId, req.currentUser.id),
      db.getReviewsByUser(req.shopId, req.currentUser.id),
    ]);
    const byBooking = new Map();
    for (const r of reviews) byBooking.set(r.booking_id, r);
    const enriched = bookings.map(b => {
      const r = byBooking.get(b.id);
      return {
        ...b,
        reviewable:       b.status === 'completed' && !(r && r.submitted_at),
        reviewSubmitted:  !!(r && r.submitted_at),
        reviewRatingMine: r && r.submitted_at ? r.rating : null,
      };
    });
    res.json(enriched);
  } catch (e) {
    console.error('My bookings error:', e);
    res.status(500).json({ error: 'Could not load bookings' });
  }
});

// Reschedule booking (customer) — change date/time only. The customer can
// NOT switch stylist via this endpoint; if they want a different stylist
// they cancel and rebook (so policy/availability for the new stylist is
// re-checked end-to-end). The unique partial index on
// (shop_id, staff_id, date, time) where status<>'cancelled' provides
// race-safety; SLOT_TAKEN → 409.
router.patch('/:id/reschedule', requireUser, bookingLimiter, async (req, res) => {
  try {
    const { date, time } = req.body || {};
    if (!date || !time) return res.status(400).json({ error: 'date and time required' });
    if (!isValidDate(date)) return res.status(400).json({ error: 'Invalid date.' });
    if (!isValidTime(time)) return res.status(400).json({ error: 'Invalid time.' });

    const booking = await db.getBookingById(req.shopId, req.params.id);
    if (!booking) return res.status(404).json({ error: 'Not found.' });
    if (booking.userId !== req.currentUser.id) return res.status(403).json({ error: 'Forbidden.' });
    if (booking.status === 'cancelled') return res.status(400).json({ error: 'Cannot reschedule a cancelled booking.' });
    if (booking.status === 'completed') return res.status(400).json({ error: 'Cannot reschedule a completed booking.' });

    // Must not reschedule into the past.
    const newWhen = new Date(date + 'T' + time + ':00');
    if (newWhen.getTime() < Date.now()) return res.status(400).json({ error: 'Pick a future time.' });

    if (date === booking.date && time === booking.time) {
      return res.json({ ok: true, unchanged: true });
    }

    // Overlap check.
    const existing = await db.getBookingsByDate(req.shopId, date);
    const [nh, nm] = time.split(':').map(Number);
    const newStart = nh * 60 + nm;
    const newEnd   = newStart + (booking.serviceDuration || 30);
    const conflict = existing.some(b => {
      if (b.id === booking.id) return false;
      if (b.staffId !== booking.staffId || b.status === 'cancelled') return false;
      const [bh, bm] = b.time.split(':').map(Number);
      const bStart = bh * 60 + bm;
      const bEnd   = bStart + (b.serviceDuration || 30);
      return newStart < bEnd && newEnd > bStart;
    });
    if (conflict) return res.status(409).json({ error: 'That slot is already taken.' });

    try {
      await db.updateBooking(req.shopId, { ...booking, date, time, _reschedule: true });
    } catch (err) {
      if (err.code === 'SLOT_TAKEN') return res.status(409).json({ error: 'That slot is already taken.' });
      throw err;
    }

    // Free the OLD slot for anyone on the waitlist for that exact time.
    triggerWaitlistForSlot(req.shopId, booking.staffId, booking.date, booking.time, booking, req.hostname)
      .catch(e => console.error('[waitlist] trigger (customer reschedule) failed:', e.message));

    // In-app notify the staff member.
    db.createNotification(req.shopId, booking.staffId, 'booking_updated', {
      bookingId: booking.id, customerName: booking.userName,
      service: booking.serviceName,
      date, time,
      oldStatus: `${booking.date} ${booking.time}`,
      newStatus: `${date} ${time}`,
    }).catch(e => console.error('[notification] reschedule failed:', e.message));

    // Confirmation email to the customer.
    try {
      const [cfg, emailCfg, location] = await Promise.all([
        req.getConfigCached(),
        db.getEmailConfig(req.shopId),
        db.getStaffLocation(req.shopId, booking.staffId).catch(() => null),
      ]);
      if (booking.userEmail && !db.isPlaceholderEmail(booking.userEmail)) {
        const rescheduled = { ...booking, date, time };
        email.sendBookingConfirmation(rescheduled, cfg.businessName + ' — Rescheduled', emailCfg, location)
          .catch(e => console.error('[email] customer reschedule notify failed:', e.message));
      }
    } catch (e) { console.error('[email] reschedule notify outer fail:', e.message); }

    res.json({ ok: true });
  } catch (e) {
    console.error('Customer reschedule error:', e);
    res.status(500).json({ error: 'Reschedule failed.' });
  }
});

// Cancel booking
router.delete('/:id', requireUser, async (req, res) => {
  try {
    const booking = await db.getBookingById(req.shopId, req.params.id);
    if (!booking) return res.status(404).json({ error: 'Not found.' });
    if (booking.userId !== req.currentUser.id) return res.status(403).json({ error: 'Forbidden.' });
    if (booking.status === 'cancelled') return res.status(400).json({ error: 'Already cancelled.' });

    await db.updateBooking(req.shopId, { ...booking, status: 'cancelled' });

    // Loyalty cancellation penalty — fire and forget
    if (booking.userId && booking.status === 'completed') {
      db.getLoyaltyConfig(req.shopId).then(cfg => {
        const penalty = Number(cfg.pointsCancelPenalty);
        if (!cfg.enabled || !Number.isFinite(penalty) || penalty <= 0) return;
        return db.addLoyaltyPoints(req.shopId, booking.userId, {
          expDelta: 0, pointsDelta: -penalty,
          type: 'cancellation_penalty', bookingId: booking.id,
        });
      }).catch(e => console.error('[loyalty] customer cancel penalty failed:', e.message));
    }

    // From here on, the booking is cancelled. Anything that fails downstream
    // (config read, staff lookup, email send, waitlist trigger) is best-effort
    // and MUST NOT bubble up — otherwise the user sees a 500 and retries the
    // cancel, only to be told "Already cancelled."
    try {
      const [cfg, emailCfg] = await Promise.all([req.getConfigCached(), db.getEmailConfig(req.shopId)]);
      if (booking.userEmail && !db.isPlaceholderEmail(booking.userEmail)) {
        email.sendBookingCancellation(booking, cfg.businessName, emailCfg)
          .catch(e => console.error('[email] cancellation failed:', e.message));
      }
      // Notify staff
      const staff = await db.getStaffById(req.shopId, booking.staffId);
      if (staff && staff.email) {
        const staffBooking = { ...booking, userName: staff.name, userEmail: staff.email, notes: `[Cancelled] Customer: ${booking.userName} · ${booking.userPhone || ''}` };
        email.sendBookingCancellation(staffBooking, cfg.businessName + ' (Staff)', emailCfg).catch(e => console.error('[email] staff cancel notify failed:', e.message));
      }
      db.createNotification(req.shopId, booking.staffId, 'booking_cancelled', { bookingId: booking.id, customerName: booking.userName, service: booking.serviceName, date: booking.date, time: booking.time }).catch(e => console.error('[notification] cancel failed:', e.message));
      triggerWaitlistForSlot(req.shopId, booking.staffId, booking.date, booking.time, booking, req.hostname)
        .catch(e => console.error('[waitlist] trigger (user cancel) failed:', e.message));
    } catch (postErr) {
      console.error('[cancel] post-cancel side-effects failed (booking is already cancelled):', postErr.message);
    }

    res.json({ ok: true });
  } catch (e) {
    console.error('Cancel booking error:', e);
    res.status(500).json({ error: 'Cancel failed.' });
  }
});

// Slots (public)
router.get('/slots', async (req, res) => {
  try {
    const { date, staffId, serviceId } = req.query;
    if (!date || !staffId) return res.status(400).json({ error: 'date and staffId required' });
    const [cfg, services] = await Promise.all([req.getConfigCached(), req.getServicesCached()]);
    const slots = await computeSlots(req.shopId, date, staffId, serviceId, false, { cfg, services });
    res.json(slots);
  } catch (e) {
    console.error('Slots error:', e);
    res.status(500).json({ error: 'Could not load slots' });
  }
});

// Services (public)
router.get('/services', async (req, res) => {
  try { res.json(await db.getServices(req.shopId)); }
  catch (e) { res.status(500).json({ error: 'Could not load services' }); }
});

// Staff list (public)
router.get('/staff', async (req, res) => {
  try {
    const { serviceId } = req.query;
    let staffList = await db.getStaffWithLocations(req.shopId);
    if (serviceId) {
      const assignments = await db.getStaffServices(req.shopId);
      staffList = staffList.filter(s => (assignments[s.id] || []).includes(serviceId));
    }
    // Add nextAvailable, ratings, etc. (same as original)
    let nextAvailMap = {};
    let reviewStatsMap = {};
    let staffSchedules = {};
    if (serviceId && staffList.length) {
      const [cfg, services, _schedules] = await Promise.all([req.getConfigCached(), req.getServicesCached(), db.getStaffSchedules(req.shopId)]);
      staffSchedules = _schedules || {};

      // Pre-fetch the 14-day booking window in ONE query and share it across
      // all findNextAvailable() calls — previously each of those did 14
      // sequential getBookingsByDate calls per stylist (6 staff × 14 days ≈
      // 84 round-trips). Now it's a single range query for the whole window.
      const tz = (cfg && cfg.timezone) || 'UTC';
      const startIso = todayInTz(tz);
      const endIso = addDaysInTz(startIso, 13, tz);
      const rangeBookings = await db.getAllBookingsInRange(req.shopId, startIso, endIso);
      const bookingsByDate = {};
      for (const b of rangeBookings) {
        if (!bookingsByDate[b.date]) bookingsByDate[b.date] = [];
        bookingsByDate[b.date].push(b);
      }

      // Review stats: one bulk fetch instead of N queries. Group by staff_id
      // in memory.
      const allReviewStats = await db.getStaffReviewStatsBulk(req.shopId).catch(() => ({}));

      const nextResults = await Promise.all(
        staffList.map(s =>
          findNextAvailable(req.shopId, s.id, serviceId, 14, {
            cfg, services, staffSchedules, bookingsByDate,
          }).catch(_e => null)
        )
      );
      staffList.forEach((s, i) => {
        nextAvailMap[s.id] = nextResults[i];
        reviewStatsMap[s.id] = allReviewStats[s.id] || { avg: null, count: 0 };
      });
    }
    const safe = staffList.map(s => {
      const sched = staffSchedules ? (staffSchedules[s.id] || {}) : {};
      return {
        id: s.id, name: s.name, role: s.role || 'staff',
        title_en: s.title_en || s.title || null, title_el: s.title_el || null,
        photo: s.photo || null, specialties: s.specialties || [],
        email: s.email || null, locationId: s.locationId || null, location: s.location || null,
        nextAvailable: nextAvailMap[s.id] || null,
        rating: reviewStatsMap[s.id] ? reviewStatsMap[s.id].avg : null,
        reviewCount: reviewStatsMap[s.id] ? reviewStatsMap[s.id].count : 0,
        workingDays: sched.workingDays || null, timeOff: sched.timeOff || null,
      };
    });
    res.json(safe);
  } catch (e) {
    console.error('Staff list error:', e);
    res.status(500).json({ error: 'Could not load staff' });
  }
});

module.exports = router;