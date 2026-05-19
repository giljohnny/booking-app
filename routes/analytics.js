// routes/analytics.js - admin analytics (GET /staff/api/analytics)
const express = require('express');
const router = express.Router();
const db = require('../lib/db');
const { requireAdmin } = require('../middleware/auth');

router.get('/analytics', requireAdmin, async (req, res) => {
  try {
    const { from, to } = req.query;
    if (!from || !to) {
      return res.status(400).json({ error: 'from and to dates required' });
    }

    const bookings = await db.getAllBookingsInRange(req.shopId, from, to);
    const staffList = await db.getStaffList(req.shopId);
    const services = await db.getServices(req.shopId);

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

      const dow = new Date(b.date + 'T12:00').getDay();
      const dowIndex = dow === 0 ? 6 : dow - 1;
      byDow[dowIndex]++;

      const hour = b.time.split(':')[0];
      byHour[hour] = (byHour[hour] || 0) + 1;

      // Weekly grouping (Monday as start)
      const dt = new Date(b.date + 'T12:00');
      const dayNum = dt.getDay() || 7; // Mon=1 ... Sun=7
      const monday = new Date(dt);
      monday.setDate(dt.getDate() - (dayNum - 1));
      const weekKey = monday.toISOString().split('T')[0];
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
    });
  } catch (e) {
    console.error('Analytics error:', e);
    res.status(500).json({ error: 'Could not load analytics' });
  }
});

module.exports = router;
