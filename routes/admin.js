// routes/admin.js
const express = require('express');
const router = express.Router();
const db = require('../lib/db');
const email = require('../lib/email');
const { requireAdmin } = require('../middleware/auth');

// Services
router.get('/services', requireAdmin, async (req, res) => {
  try { res.json(await db.getServices(req.shopId)); }
  catch (e) { res.status(500).json({ error: 'Error' }); }
});
router.put('/services', requireAdmin, async (req, res) => {
  try {
    if (!Array.isArray(req.body)) return res.status(400).json({ error: 'Array expected' });
    await db.saveServices(req.shopId, req.body);
    res.json({ ok: true });
  } catch (e) {
    console.error('Save services error:', e);
    res.status(500).json({ error: 'Save failed.' });
  }
});

// Staff services mapping
router.get('/staff-services', requireAdmin, async (req, res) => {
  try { res.json(await db.getStaffServices(req.shopId)); }
  catch (e) { res.status(500).json({ error: 'Error' }); }
});
router.put('/staff-services', requireAdmin, async (req, res) => {
  try {
    await db.saveStaffServices(req.shopId, req.body);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: 'Save failed.' }); }
});

// Delete staff member
router.delete('/staff/:id', requireAdmin, async (req, res) => {
  try {
    const staffId = req.params.id;
    if (staffId === req.currentStaff.id) {
      return res.status(400).json({ error: 'Cannot delete yourself.' });
    }
    const staff = await db.getStaffById(req.shopId, staffId);
    if (!staff) return res.status(404).json({ error: 'Staff member not found.' });
    await db.deleteStaff(req.shopId, staffId);
    res.json({ ok: true });
  } catch (e) {
    console.error('Delete staff error:', e);
    res.status(500).json({ error: 'Delete failed.' });
  }
});

// Staff stats (bookings + review avg)
router.get('/staff-stats', requireAdmin, async (req, res) => {
  try {
    res.json(await db.getStaffStats(req.shopId));
  } catch (e) {
    console.error('Staff stats error:', e);
    res.status(500).json({ error: 'Could not load stats.' });
  }
});

// Shop config
router.get('/config', requireAdmin, async (req, res) => {
  try { res.json(await db.getConfig(req.shopId)); }
  catch (e) { res.status(500).json({ error: 'Error' }); }
});
router.put('/config', requireAdmin, async (req, res) => {
  try {
    const incoming = req.body || {};
    const existing = await db.getConfig(req.shopId);
    const newAddr = (incoming.address || '').trim();
    const oldAddr = (existing.address || '').trim();

    let lat = existing.lat || null;
    let lng = existing.lng || null;
    const manualLat = parseFloat(incoming.lat);
    const manualLng = parseFloat(incoming.lng);
    const hasManual = Number.isFinite(manualLat) && Number.isFinite(manualLng);
    if (hasManual) {
      lat = manualLat; lng = manualLng;
    } else if (newAddr && newAddr !== oldAddr) {
      const geocodeAddress = require('../lib/slots').geocodeAddress || (async () => null); // stub, implement if needed
      const coords = await geocodeAddress(newAddr);
      if (coords) { lat = coords.lat; lng = coords.lng; }
      else { lat = null; lng = null; }
    } else if (!newAddr) {
      lat = null; lng = null;
    }
    await db.saveConfig(req.shopId, { ...incoming, lat, lng });
    res.json({ ok: true, lat, lng });
  } catch (e) {
    console.error('Save config error:', e);
    res.status(500).json({ error: 'Save failed.' });
  }
});

// Email config
router.get('/email-config', requireAdmin, async (req, res) => {
  try {
    const cfg = await db.getEmailConfig(req.shopId);
    if (!cfg) return res.json(null);
    const { pass, resendKey, ...safe } = cfg;
    res.json({ ...safe, hasPass: !!pass, hasResendKey: !!resendKey });
  } catch (e) { res.status(500).json({ error: 'Error' }); }
});
router.put('/email-config', requireAdmin, async (req, res) => {
  try {
    const incoming = req.body || {};
    const existing = (await db.getEmailConfig(req.shopId)) || {};
    const merged = {
      provider: incoming.provider || existing.provider,
      host:     incoming.host     || existing.host,
      port:     incoming.port     || existing.port,
      secure:   incoming.secure !== undefined ? incoming.secure : existing.secure,
      user:     incoming.user     || existing.user,
      pass:     incoming.pass     || existing.pass,
      resendKey: incoming.resendKey || existing.resendKey,
      from:     incoming.from     || existing.from,
    };
    await db.saveEmailConfig(req.shopId, merged);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: 'Save failed.' }); }
});
router.post('/email-test', requireAdmin, async (req, res) => {
  const { to } = req.body;
  if (!to) return res.status(400).json({ error: '"to" email address is required.' });
  try {
    const [cfg, emailCfg] = await Promise.all([req.getConfigCached(), db.getEmailConfig(req.shopId)]);
    await email.sendBookingConfirmation({
      userName: 'Test User', userEmail: to,
      serviceName: 'Test Service', date: new Date().toISOString().split('T')[0], time: '10:00',
      staffName: 'Test Staff', serviceDuration: 30, servicePrice: 0, notes: 'This is a test email.',
    }, cfg.businessName, emailCfg);
    res.json({ ok: true, to });
  } catch (e) {
    console.error('[email-test] Error:', e.message);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// Locations
router.get('/locations', requireAdmin, async (req, res) => {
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
router.put('/locations', requireAdmin, async (req, res) => {
  try {
    await db.saveLocations(req.shopId, req.body);
    res.json({ success: true });
  } catch (err) {
    console.error('[locations PUT]', err);
    res.status(500).json({ error: err.message });
  }
});

// Update staff profile (photo, email, locationId) – admin can update any staff
router.put('/staff/:staffId/profile', requireAdmin, async (req, res) => {
  try {
    const { staffId } = req.params;
    const { photo, email, locationId } = req.body;
    await db.updateStaffProfile(req.shopId, staffId, { photo, email, locationId });
    res.json({ success: true });
  } catch (err) {
    console.error('[profile update]', err);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;