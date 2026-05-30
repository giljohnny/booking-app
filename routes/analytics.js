// routes/analytics.js - analytics. Admins see shop-wide; staff see own only.
const express = require('express');
const router = express.Router();
const db = require('../lib/db');
const { requireStaff } = require('../middleware/auth');

// Compute day-of-week (0=Sun..6=Sat) for a YYYY-MM-DD date string as
// interpreted in the given IANA timezone. Falls back to local time if Intl
// data is unavailable.
function dayOfWeekInTz(isoDate, tz) {
  try {
    const wd = new Intl.DateTimeFormat('en-US', {
      timeZone: tz || 'UTC', weekday: 'short',
    }).format(new Date(isoDate + 'T12:00:00Z'));
    const map = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    return map[wd] != null ? map[wd] : new Date(isoDate + 'T12:00:00Z').getUTCDay();
  } catch (_e) {
    return new Date(isoDate + 'T12:00:00Z').getUTCDay();
  }
}

router.get('/analytics', requireStaff, async (req, res) => {
  try {
    const { from, to } = req.query;
    if (!from || !to) {
      return res.status(400).json({ error: 'from and to dates required' });
    }

    const fromDate = new Date(from);
    const toDate = new Date(to);
    if (isNaN(fromDate) || isNaN(toDate)) {
      return res.status(400).json({ error: 'Invalid date format' });
    }
    const diffDays = (toDate - fromDate) / (1000 * 60 * 60 * 24);
    if (diffDays > 366 || diffDays < 0) {
      return res.status(400).json({ error: 'Date range must be between 1 and 366 days' });
    }

    const isAdmin = req.currentStaff.role === 'admin';
    const meId    = req.currentStaff.id;

    const [allBookings, staffList, services, cfg] = await Promise.all([
      db.getAllBookingsInRange(req.shopId, from, to),
      db.getStaffList(req.shopId),
      db.getServices(req.shopId),
      db.getConfig(req.shopId),
    ]);
    // Non-admins see ONLY their own bookings. Server-side filter — never
    // rely on the client to scope this.
    const bookings = isAdmin ? allBookings : allBookings.filter(b => b.staffId === meId);
    const tz = cfg.timezone || 'UTC';

    let totalRevenue = 0;
    let totalBookings = 0;
    let confirmed = 0;
    let completed = 0;
    let cancelled = 0;
    let noShow = 0;
    const bySource = {};
    const byStaff = {};
    const byService = {};
    const byDow = [0, 0, 0, 0, 0, 0, 0];
    const byHour = {};
    const uniqueCustomers = new Set();
    const weeklyData = {};

    for (const b of bookings) {
      if (b.status !== 'cancelled') {
        totalRevenue += Number(b.servicePrice) || 0;
      }
      totalBookings++;
      uniqueCustomers.add(b.userId);

      if (b.status === 'confirmed') confirmed++;
      if (b.status === 'completed') completed++;
      if (b.status === 'cancelled') cancelled++;
      if (b.status === 'no-show') noShow++;

      const source = b.source || 'online';
      bySource[source] = (bySource[source] || 0) + 1;

      // Staff breakdown — only meaningful for admins (multiple stylists);
      // for self-scoped view we still populate it (with just the one entry)
      // so the client can label "Your performance" if it wants. For the
      // sidebar "Revenue by Stylist" comparison we let the client hide the
      // block when scope === 'self' anyway.
      if (!byStaff[b.staffId]) {
        const staff = staffList.find(s => s.id === b.staffId);
        byStaff[b.staffId] = {
          name: staff?.name || b.staffName,
          bookings: 0,
          revenue: 0,
          completed: 0,
          cancelled: 0,
        };
      }
      byStaff[b.staffId].bookings++;
      if (b.status !== 'cancelled') byStaff[b.staffId].revenue += Number(b.servicePrice) || 0;
      if (b.status === 'completed') byStaff[b.staffId].completed++;
      if (b.status === 'cancelled') byStaff[b.staffId].cancelled++;

      if (!byService[b.serviceId]) {
        const svc = services.find(s => s.id === b.serviceId);
        byService[b.serviceId] = {
          name: svc?.name_en || b.serviceName,
          count: 0,
          revenue: 0,
        };
      }
      byService[b.serviceId].count++;
      byService[b.serviceId].revenue += Number(b.servicePrice) || 0;

      const dow = dayOfWeekInTz(b.date, tz);
      const dowIndex = dow === 0 ? 6 : dow - 1;
      byDow[dowIndex]++;

      const hour = b.time.split(':')[0];
      byHour[hour] = (byHour[hour] || 0) + 1;

      // Weekly grouping (Monday as start), computed in the shop's timezone.
      const dayNum = dow === 0 ? 7 : dow; // Mon=1 ... Sun=7
      const [yy, mm, dd] = b.date.split('-').map(Number);
      const dt = new Date(Date.UTC(yy, mm - 1, dd, 12, 0, 0));
      dt.setUTCDate(dt.getUTCDate() - (dayNum - 1));
      const weekKey = dt.toISOString().split('T')[0];
      if (!weeklyData[weekKey]) {
        weeklyData[weekKey] = {
          date: weekKey,
          rev: 0,
          count: 0,
          completedRev: 0,
          confirmedRev: 0,
        };
      }
      const price = Number(b.servicePrice) || 0;
      if (b.status !== 'cancelled') weeklyData[weekKey].rev += price;
      weeklyData[weekKey].count++;
      if (b.status === 'completed') weeklyData[weekKey].completedRev += price;
      if (b.status === 'confirmed') weeklyData[weekKey].confirmedRev += price;
    }

    // Compute customer list (top customers by visit count) — for non-admins
    // this is essentially "my regulars". Capped at 20. We deliberately do NOT
    // expose userId to the client (it'd allow enumeration / leak the global
    // user identity that's shared across shops); the name is sufficient for
    // the "top customers" UI.
    const custMap = new Map();
    for (const b of bookings) {
      if (b.status === 'cancelled') continue;
      const k = b.userId;
      const cur = custMap.get(k) || { name: b.userName, visits: 0, revenue: 0 };
      cur.visits++;
      cur.revenue += Number(b.servicePrice) || 0;
      custMap.set(k, cur);
    }
    const topCustomers = Array.from(custMap.values())
      .sort((a, b) => b.visits - a.visits || b.revenue - a.revenue)
      .slice(0, 20);

    const weeks = Object.values(weeklyData)
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-12)
      .map(w => ({
        label: w.date.slice(5), // MM-DD of Monday
        rev: w.rev,
        count: w.count,
        completedRev: w.completedRev,
        confirmedRev: w.confirmedRev,
      }));

    res.json({
      scope: isAdmin ? 'shop' : 'self',
      revenue: totalRevenue,
      total: totalBookings,
      confirmed,
      completed,
      cancelled,
      noShow,
      newCustomers: uniqueCustomers.size,
      bySource,
      byStaff,
      byService,
      byDow,
      byHour,
      weeks,
      topCustomers,
    });
  } catch (e) {
    console.error('Analytics error:', e);
    res.status(500).json({ error: 'Could not load analytics' });
  }
});

module.exports = router;
