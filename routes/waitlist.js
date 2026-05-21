// routes/waitlist.js
const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const db = require('../lib/db');
const email = require('../lib/email');
const { requireUser } = require('../middleware/auth');
const { rateLimit } = require('../middleware/rateLimit');
const { isValidDate, isValidTime } = require('../lib/validators');

const waitlistLimiter = rateLimit({ bucket: 'waitlist', max: 30, windowMs: 10 * 60 * 1000 });

// Batch add to waitlist
router.post('/batch', requireUser, waitlistLimiter, async (req, res) => {
  try {
    const { items } = req.body || {};
    if (!Array.isArray(items) || items.length === 0)
      return res.status(400).json({ error: 'items array required' });
    if (items.length > 20) return res.status(400).json({ error: 'Max 20 items per request' });

    const [svcList, staffList] = await Promise.all([db.getServices(req.shopId), db.getStaffList(req.shopId)]);
    const svcMap = new Map(svcList.map(s => [s.id, s]));
    const stfMap = new Map(staffList.map(s => [s.id, s]));

    const u = req.currentUser;
    const created = [];
    const skipped = [];

    for (const it of items) {
      if (!it.serviceId || !it.staffId || !it.date || !it.time) { skipped.push({ ...it, reason: 'missing-fields' }); continue; }
      if (!isValidDate(it.date) || !isValidTime(it.time)) { skipped.push({ ...it, reason: 'invalid-format' }); continue; }
      const svc = svcMap.get(it.serviceId);
      const stf = stfMap.get(it.staffId);
      if (!svc || !stf) { skipped.push({ ...it, reason: 'not-found' }); continue; }

      const entry = {
        id: uuidv4(), userId: u.id, userName: u.name, userEmail: u.email,
        serviceId: svc.id, serviceName: svc.name_en,
        staffId: stf.id, staffName: stf.name,
        date: it.date, time: it.time,
      };
      try {
        await db.addToWaitlist(req.shopId, entry);
        created.push(entry);
      } catch (e) {
        if (e.code === 'ALREADY_WAITLISTED') skipped.push({ ...it, reason: 'duplicate' });
        else { console.error('[waitlist] insert err:', e); skipped.push({ ...it, reason: 'error' }); }
      }
    }

    if (created.length) {
      const [cfg, emailCfg] = await Promise.all([req.getConfigCached(), db.getEmailConfig(req.shopId)]);
      email.sendWaitlistBatchConfirmation(u, created, cfg.businessName, emailCfg).catch(e => console.error('[email] waitlist batch confirm failed:', e.message));
    }
    res.json({ ok: true, created: created.length, skipped });
  } catch(e) {
    console.error('Waitlist batch error:', e);
    res.status(500).json({ error: 'Could not join waitlist.' });
  }
});

// Single waitlist entry
router.post('/', requireUser, waitlistLimiter, async (req, res) => {
  try {
    const { serviceId, staffId, date, time } = req.body || {};
    if (!serviceId || !staffId || !date || !time) return res.status(400).json({ error: 'Missing fields.' });
    if (!isValidDate(date)) return res.status(400).json({ error: 'Invalid date.' });
    if (!isValidTime(time)) return res.status(400).json({ error: 'Invalid time.' });

    const [svcList, staffList] = await Promise.all([db.getServices(req.shopId), db.getStaffList(req.shopId)]);
    const svc = svcList.find(s => s.id === serviceId);
    const stf = staffList.find(s => s.id === staffId);
    if (!svc) return res.status(404).json({ error: 'Service not found.' });
    if (!stf) return res.status(404).json({ error: 'Staff not found.' });

    const u = req.currentUser;
    const entry = {
      id: uuidv4(), userId: u.id, userName: u.name, userEmail: u.email,
      serviceId: svc.id, serviceName: svc.name_en,
      staffId: stf.id, staffName: stf.name, date, time,
    };
    try { await db.addToWaitlist(req.shopId, entry); }
    catch (e) {
      if (e.code === 'ALREADY_WAITLISTED') return res.status(409).json({ error: 'Already on waitlist.' });
      throw e;
    }

    const [cfg, emailCfg] = await Promise.all([req.getConfigCached(), db.getEmailConfig(req.shopId)]);
    email.sendWaitlistConfirmation(entry, entry, cfg.businessName, emailCfg).catch(e => console.error('[email] waitlist confirmation failed:', e.message));
    res.json({ ok: true });
  } catch(e) {
    console.error('Waitlist join error:', e);
    res.status(500).json({ error: 'Could not join waitlist.' });
  }
});

// Get user's waitlist
router.get('/mine', requireUser, async (req, res) => {
  try { res.json(await db.getWaitlistByUser(req.shopId, req.currentUser.id)); }
  catch(e) { res.status(500).json({ error: 'Could not load waitlist.' }); }
});

// Remove from waitlist
router.delete('/:id', requireUser, async (req, res) => {
  try {
    await db.removeFromWaitlist(req.shopId, req.params.id, req.currentUser.id);
    res.json({ ok: true });
  } catch(e) {
    res.status(500).json({ error: 'Could not remove from waitlist.' });
  }
});

module.exports = router;