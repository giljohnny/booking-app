// routes/staff.js - all endpoints accessible by any staff member (read-only for most)
const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const db = require('../lib/db');
const email = require('../lib/email');
const { requireStaff } = require('../middleware/auth');
const { computeSlots, findNextAvailable, triggerWaitlistForSlot } = require('../lib/slots');

// ──────────────────────────────────────────────────────────────
// Staff info & utility
// ──────────────────────────────────────────────────────────────
router.get('/me', requireStaff, (req, res) => {
  res.json({ id: req.currentStaff.id, name: req.currentStaff.name, role: req.currentStaff.role });
});

router.get('/slots', requireStaff, async (req, res) => {
  try {
    const { date, staffId, serviceId } = req.query;
    if (!date || !staffId) return res.status(400).json({ error: 'date and staffId required' });
    const [cfg, services] = await Promise.all([req.getConfigCached(), req.getServicesCached()]);
    const slots = await computeSlots(req.shopId, date, staffId, serviceId, true, { cfg, services });
    res.json(slots);
  } catch (e) {
    console.error('Staff slots error:', e);
    res.status(500).json({ error: 'Could not load slots' });
  }
});

// ──────────────────────────────────────────────────────────────
// Services (staff can view)
// ──────────────────────────────────────────────────────────────
router.get('/services', requireStaff, async (req, res) => {
  try {
    res.json(await db.getServices(req.shopId));
  } catch (e) {
    console.error('Services error:', e);
    res.status(500).json({ error: 'Could not load services' });
  }
});

// ──────────────────────────────────────────────────────────────
// Staff‑services mapping (staff can view)
// ──────────────────────────────────────────────────────────────
router.get('/staff-services', requireStaff, async (req, res) => {
  try {
    res.json(await db.getStaffServices(req.shopId));
  } catch (e) {
    console.error('Staff services error:', e);
    res.status(500).json({ error: 'Error' });
  }
});

// ──────────────────────────────────────────────────────────────
// Shop config (staff can view)
// ──────────────────────────────────────────────────────────────
router.get('/config', requireStaff, async (req, res) => {
  try {
    res.json(await db.getConfig(req.shopId));
  } catch (e) {
    console.error('Config error:', e);
    res.status(500).json({ error: 'Error' });
  }
});

// ──────────────────────────────────────────────────────────────
// Locations (staff can view)
// ──────────────────────────────────────────────────────────────
router.get('/locations', requireStaff, async (req, res) => {
  try {
    const locations = await db.getLocations(req.shopId);
    res.json(locations);
  } catch (err) {
    if (err.message?.includes('relation "locations" does not exist')) {
      return res.status(501).json({ error: 'Locations feature not available' });
    }
    res.status(500).json({ error: err.message });
  }
});

// ──────────────────────────────────────────────────────────────
// Bookings (list, update, manual create)
// ──────────────────────────────────────────────────────────────
router.get('/bookings', requireStaff, async (req, res) => {
  try {
    const { date, from, to } = req.query;
    let bookings;
    if (from && to) bookings = await db.getAllBookingsInRange(req.shopId, from, to);
    else if (date)  bookings = await db.getBookingsByDate(req.shopId, date);
    else return res.status(400).json({ error: 'date OR (from + to) is required' });
    if (req.currentStaff.role !== 'admin') {
      bookings = bookings.filter(b => b.staffId === req.currentStaff.id);
    }
    res.json(bookings);
  } catch (e) {
    console.error('Staff bookings error:', e);
    res.status(500).json({ error: 'Could not load bookings' });
  }
});

router.patch('/bookings/:id', requireStaff, async (req, res) => {
  try {
    const booking = await db.getBookingById(req.shopId, req.params.id);
    if (!booking) return res.status(404).json({ error: 'Not found.' });
    if (req.currentStaff.role !== 'admin' && booking.staffId !== req.currentStaff.id)
      return res.status(403).json({ error: 'Forbidden.' });

    const allowedStatuses = ['confirmed', 'completed', 'cancelled', 'no-show'];
    const newStatus = req.body.status && allowedStatuses.includes(req.body.status) ? req.body.status : booking.status;
    const transitioningToCompleted = newStatus === 'completed' && booking.status !== 'completed';
    const wantsReview = !!req.body.requestReview;
    const hasRealEmail = booking.userEmail && !db.isPlaceholderEmail(booking.userEmail);
    const patch = {
      ...booking,
      status: newStatus,
      staffNote: (req.body.staffNote || booking.staffNote || '').slice(0, 500),
    };
    if (transitioningToCompleted && wantsReview && hasRealEmail) {
      patch.reviewRequested = true;
      patch.reviewRequestedAt = new Date().toISOString();
      try {
        await db.createPendingReview({
          id: uuidv4(), shopId: req.shopId, bookingId: booking.id,
          staffId: booking.staffId, userId: booking.userId, userName: booking.userName,
          token: uuidv4().replace(/-/g, '') + uuidv4().replace(/-/g, ''),
        });
      } catch (e) { if (e.code !== 'REVIEW_EXISTS') console.error(e.message); }
    }
    await db.updateBooking(req.shopId, patch);

    if (newStatus !== booking.status) {
      await db.createNotification(req.shopId, booking.staffId, 'booking_updated', {
        bookingId: booking.id, customerName: booking.userName,
        service: booking.serviceName, date: booking.date, time: booking.time,
        oldStatus: booking.status, newStatus: newStatus,
      }).catch(e => console.error(e.message));
    }

    if (newStatus === 'cancelled' && booking.status !== 'cancelled') {
      if (hasRealEmail) {
        const [cfg, emailCfg] = await Promise.all([req.getConfigCached(), db.getEmailConfig(req.shopId)]);
        email.sendBookingCancellation(booking, cfg.businessName, emailCfg).catch(e => console.error(e.message));
      }
      const staff = await db.getStaffById(req.shopId, booking.staffId);
      if (staff && staff.email) {
        const [cfg, emailCfg] = await Promise.all([req.getConfigCached(), db.getEmailConfig(req.shopId)]);
        const staffBooking = { ...booking, userName: staff.name, userEmail: staff.email, notes: `[Cancelled by staff] Customer: ${booking.userName}` };
        email.sendBookingCancellation(staffBooking, cfg.businessName + ' (Staff)', emailCfg).catch(e => console.error(e.message));
      }
      triggerWaitlistForSlot(req.shopId, booking.staffId, booking.date, booking.time, booking, req.hostname).catch(e => console.error(e.message));
    }
    res.json({ ok: true });
  } catch (e) {
    console.error('Update booking error:', e);
    res.status(500).json({ error: 'Update failed.' });
  }
});

router.post('/bookings', requireStaff, async (req, res) => {
  try {
    const { serviceId, staffId, date, time, customerName, customerEmail, notes, sendEmail, customerPhone, source } = req.body;
    if (!serviceId || !staffId || !date || !time || !customerName)
      return res.status(400).json({ error: 'serviceId, staffId, date, time, customerName required' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'Invalid date.' });
    if (!/^\d{2}:\d{2}$/.test(time))       return res.status(400).json({ error: 'Invalid time.' });

    // Email = identity. findOrCreateWalkInUser returns the canonical users
    // row for the supplied email (or dedups by phone/name when no email is
    // present). No EMAIL_OWNED_BY_REAL_USER prompt anymore — the same email
    // always resolves to the same user_id, so waitlist cleanup below is
    // reliable.
    const user = await db.findOrCreateWalkInUser({
      name: customerName.trim().slice(0, 100),
      email: customerEmail ? customerEmail.toLowerCase().trim() : null,
      phone: (customerPhone || '').trim().slice(0, 30) || null,
    });

    const [svcList, staffList] = await Promise.all([db.getServices(req.shopId), db.getStaffList(req.shopId)]);
    const svc = svcList.find(s => s.id === serviceId);
    const stf = staffList.find(s => s.id === staffId);
    if (!svc || !stf) return res.status(404).json({ error: 'Service or staff not found' });

    const existing = await db.getBookingsByDate(req.shopId, date);
    const [nh, nm] = time.split(':').map(Number);
    const newStart = nh * 60 + nm;
    const newEnd = newStart + (svc.duration || 30);
    const conflict = existing.some(b => {
      if (b.staffId !== staffId || b.status === 'cancelled') return false;
      const [bh, bm] = b.time.split(':').map(Number);
      const bStart = bh * 60 + bm;
      const bEnd = bStart + (b.serviceDuration || 30);
      return newStart < bEnd && newEnd > bStart;
    });
    if (conflict) return res.status(409).json({ error: 'Slot already taken' });

    const finalSource = (source && ['walkin','phone','staff'].includes(source)) ? source : (customerEmail ? 'phone' : 'walkin');
    const booking = {
      id: uuidv4(), shopId: req.shopId,
      userId: user.id, userName: user.name, userEmail: user.email, userPhone: user.phone || null,
      serviceId: svc.id, serviceName: svc.name_en, serviceDuration: svc.duration, servicePrice: svc.price,
      staffId: stf.id, staffName: stf.name,
      date, time, notes: (notes || '').slice(0, 500), status: 'confirmed', staffNote: '',
      source: finalSource,
      bookedByStaffId: req.currentStaff.id, bookedByStaffName: req.currentStaff.name,
      createdAt: new Date().toISOString(),
    };
    await db.saveBooking(booking);

    // Waitlist cleanup. Email = identity means the booking's user_id matches
    // the waitlist row's user_id whenever the same email was used to join the
    // waitlist. We remove every row for (user, stylist, day) — booking a 14:30
    // satisfies a 14:00 wait with the same stylist on the same day. Sibling
    // entries for other stylists or other days are left alone.
    db.removeWaitlistByUserSlot(req.shopId, booking.userId, booking.staffId, booking.date, booking.time)
      .catch(e => console.error('[waitlist] cleanup on staff-book failed:', e.message));

    // Notify the assigned staff member (even if they're the one who booked it,
    // they may have done so from a different shop session — and the bell
    // doubles as an audit trail).
    db.createNotification(req.shopId, booking.staffId, 'new_booking', {
      bookingId: booking.id, customerName: booking.userName,
      service: booking.serviceName, date: booking.date, time: booking.time,
      bookedByStaffName: req.currentStaff.name,
    }).catch(e => console.error('[notification] new_booking (manual) failed:', e.message));

    // Use the email on the booking row (which equals user.email — either the
    // real address the staff supplied, or the placeholder for walk-ins). The
    // old check looked at raw `customerEmail` for truthiness while the
    // placeholder check used user.email — those two could disagree.
    if (sendEmail && booking.userEmail && !db.isPlaceholderEmail(booking.userEmail)) {
      const [cfg, emailCfg, location] = await Promise.all([
        req.getConfigCached(),
        db.getEmailConfig(req.shopId),
        db.getStaffLocation(req.shopId, booking.staffId).catch(() => null),
      ]);
      email.sendBookingConfirmation(booking, cfg.businessName, emailCfg, location).catch(e => console.error(e.message));
    }
    res.json({ ok: true, bookingId: booking.id });
  } catch (e) {
    if (e.code === 'SLOT_TAKEN') return res.status(409).json({ error: e.message });
    console.error('Staff manual booking error:', e);
    res.status(500).json({ error: 'Booking failed.' });
  }
});

// ──────────────────────────────────────────────────────────────
// Waitlist (staff view & actions)
// ──────────────────────────────────────────────────────────────
router.get('/waitlist', requireStaff, async (req, res) => {
  try {
    let waitlist = await db.getWaitlistByShop(req.shopId);
    if (req.currentStaff.role !== 'admin') {
      waitlist = waitlist.filter(w => w.staffId === req.currentStaff.id);
    }
    const userIds = [...new Set(waitlist.map(w => w.userId).filter(Boolean))];
    const phoneLookup = {};
    if (userIds.length) {
      try {
        const { data } = await db.getClient()
          .from('bookings')
          .select('user_id, user_phone')
          .eq('shop_id', req.shopId)
          .in('user_id', userIds)
          .not('user_phone', 'is', null)
          .order('created_at', { ascending: false });
        for (const row of (data || [])) {
          if (row.user_phone && !phoneLookup[row.user_id]) phoneLookup[row.user_id] = row.user_phone;
        }
      } catch (_e) {}
    }
    waitlist = waitlist.map(w => ({ ...w, userPhone: phoneLookup[w.userId] || null }));
    res.json(waitlist);
  } catch (e) {
    console.error('Waitlist fetch error:', e);
    res.status(500).json({ error: 'Could not load waitlist' });
  }
});

router.delete('/waitlist/:id', requireStaff, async (req, res) => {
  try {
    await db.getClient().from('waitlist').delete().eq('shop_id', req.shopId).eq('id', req.params.id);
    res.json({ ok: true });
  } catch (e) {
    console.error('Waitlist delete error:', e);
    res.status(500).json({ error: 'Could not remove entry' });
  }
});

router.put('/waitlist/order', requireStaff, async (req, res) => {
  try {
    const items = req.body;
    if (!Array.isArray(items)) return res.status(400).json({ error: 'Array expected' });
    // Store positions in a settings blob keyed by waitlist entry id. We no
    // longer touch created_at — that destroyed real timestamps and broke
    // sorting once entries were added/removed.
    const order = {};
    for (const item of items) {
      if (item && item.id) order[item.id] = Number(item.position) || 0;
    }
    await db.saveWaitlistOrder(req.shopId, order);
    res.json({ ok: true });
  } catch (e) {
    console.error('Waitlist reorder error:', e);
    res.status(500).json({ error: 'Could not save order' });
  }
});

// ──────────────────────────────────────────────────────────────
// Customers
// ──────────────────────────────────────────────────────────────
router.get('/customers', requireStaff, async (req, res) => {
  try {
    if (req.currentStaff.role === 'admin') {
      res.json(await db.getCustomers(req.shopId));
    } else {
      res.json(await db.getCustomersByStaff(req.shopId, req.currentStaff.id));
    }
  } catch (e) {
    console.error('Customers error:', e);
    res.status(500).json({ error: 'Could not load customers' });
  }
});

router.get('/customers/search', requireStaff, async (req, res) => {
  try {
    const all = await db.getCustomers(req.shopId);
    const q = (req.query.q || '').trim().toLowerCase();
    let results = all;
    if (q.length >= 3) {
      results = all.filter(c => (c.name && c.name.toLowerCase().includes(q)) ||
        (c.email && c.email.toLowerCase().includes(q)) || (c.phone && c.phone.includes(q)));
    }
    res.json(results.slice(0, 20).map(c => ({ id: c.id, name: c.name, email: c.email, phone: c.phone })));
  } catch (e) {
    console.error('Customer search error:', e);
    res.status(500).json({ error: 'Could not search customers' });
  }
});

// ──────────────────────────────────────────────────────────────
// Staff list (all staff can view)
// ──────────────────────────────────────────────────────────────
router.get('/staff-list', requireStaff, async (req, res) => {
  try {
    const list = await db.getStaffWithLocations(req.shopId);
    res.json(list.map(s => ({ id: s.id, name: s.name, role: s.role, photo: s.photo, email: s.email, locationId: s.locationId, location: s.location })));
  } catch (e) {
    console.error('Staff list error:', e);
    res.status(500).json({ error: 'Error' });
  }
});

// ──────────────────────────────────────────────────────────────
// Staff schedules (staff can view own, update own)
// ──────────────────────────────────────────────────────────────
router.get('/staff-schedules', requireStaff, async (req, res) => {
  try {
    const allSchedules = await db.getStaffSchedules(req.shopId);
    if (req.currentStaff.role === 'admin') {
      res.json(allSchedules);
    } else {
      res.json({ [req.currentStaff.id]: allSchedules[req.currentStaff.id] || {} });
    }
  } catch (e) { res.status(500).json({ error: 'Error' }); }
});

router.put('/staff-schedules', requireStaff, async (req, res) => {
  try {
    if (req.currentStaff.role === 'admin') {
      // Admin can post the full map or just some staff ids — saveStaffSchedules
      // upserts each id individually, so other rows aren't touched.
      await db.saveStaffSchedules(req.shopId, req.body || {});
    } else {
      const staffId = req.currentStaff.id;
      const newSchedule = req.body && req.body[staffId];
      if (!newSchedule) return res.status(400).json({ error: 'Invalid schedule data' });
      // Only the caller's own row is touched — no chance of overwriting
      // another staff member's concurrent edit.
      await db.saveStaffSchedules(req.shopId, { [staffId]: newSchedule });
    }
    res.json({ ok: true });
  } catch (e) {
    console.error('Save schedule error:', e);
    res.status(500).json({ error: 'Save failed.' });
  }
});

// ──────────────────────────────────────────────────────────────
// Staff profile update (staff can update own)
// ──────────────────────────────────────────────────────────────
router.put('/staff/:staffId/profile', requireStaff, async (req, res) => {
  try {
    const { staffId } = req.params;
    const { photo, email, locationId } = req.body;
    if (req.currentStaff.role !== 'admin' && staffId !== req.currentStaff.id) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    await db.updateStaffProfile(req.shopId, staffId, { photo, email, locationId });
    res.json({ success: true });
  } catch (err) {
    console.error('[profile update]', err);
    res.status(500).json({ error: err.message });
  }
});

// ──────────────────────────────────────────────────────────────
// Notifications
// ──────────────────────────────────────────────────────────────
router.get('/notifications', requireStaff, async (req, res) => {
  try {
    res.json(await db.getNotifications(req.shopId, req.currentStaff.id));
  } catch (err) {
    console.error('[notifications GET]', err);
    res.status(500).json({ error: err.message });
  }
});

router.post('/notifications/read', requireStaff, async (req, res) => {
  try {
    await db.markNotificationsRead(req.shopId, req.currentStaff.id);
    res.json({ success: true });
  } catch (err) {
    console.error('[notifications read]', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/notifications/unread-count', requireStaff, async (req, res) => {
  try {
    const count = await db.getUnreadNotificationCount(req.shopId, req.currentStaff.id);
    res.json({ count });
  } catch (err) {
    console.error('[notifications count]', err);
    res.status(500).json({ error: err.message });
  }
});

// ──────────────────────────────────────────────────────────────
// Staff key rotation (any staff member can rotate their own key).
// Required to limit blast radius of leaked staff keys — without rotation,
// once a key is exposed it's exposed forever.
// ──────────────────────────────────────────────────────────────
const bcrypt = require('bcryptjs');
router.post('/rotate-key', requireStaff, async (req, res) => {
  try {
    const { currentKey, newKey } = req.body || {};
    if (!currentKey || !newKey) return res.status(400).json({ error: 'currentKey and newKey are required.' });
    if (typeof newKey !== 'string' || newKey.length < 12 || newKey.length > 200) {
      return res.status(400).json({ error: 'New key must be 12–200 characters.' });
    }
    if (newKey === currentKey) return res.status(400).json({ error: 'New key must differ from the current key.' });

    // Verify current key against the staff row we already know belongs to the caller.
    const allStaff = await db.getAllStaffForAuth(req.shopId);
    const me = allStaff.find(s => s.id === req.currentStaff.id);
    if (!me) return res.status(401).json({ error: 'Unauthorised.' });
    let ok = false;
    if (me.auth_key_hash) ok = await bcrypt.compare(currentKey, me.auth_key_hash);
    else if (me.auth_key) ok = (me.auth_key === currentKey);
    if (!ok) return res.status(401).json({ error: 'Current key is incorrect.' });

    const hash = await bcrypt.hash(newKey, 12);
    await db.updateStaffAuthHash(req.currentStaff.id, hash);
    // Optionally clear the plaintext column if your schema still has one.
    try { await db.getClient().from('staff').update({ auth_key: null }).eq('id', req.currentStaff.id); } catch (_e) {}
    res.json({ ok: true });
  } catch (e) {
    console.error('Rotate key error:', e);
    res.status(500).json({ error: 'Rotation failed.' });
  }
});

module.exports = router;
