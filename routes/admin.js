// routes/admin.js - admin-only endpoints (both GET and write)
const express = require('express');
const router = express.Router();
const db = require('../lib/db');
const email = require('../lib/email');
const { requireAdmin } = require('../middleware/auth');

// ──────────────────────────────────────────────────────────────
// Staff stats (admin only)
// ──────────────────────────────────────────────────────────────
router.get('/staff-stats', requireAdmin, async (req, res) => {
  try {
    res.json(await db.getStaffStats(req.shopId));
  } catch (e) {
    console.error('Staff stats error:', e);
    res.status(500).json({ error: 'Could not load stats.' });
  }
});

// ──────────────────────────────────────────────────────────────
// Services (write)
// ──────────────────────────────────────────────────────────────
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

// ──────────────────────────────────────────────────────────────
// Staff‑services mapping (write)
// ──────────────────────────────────────────────────────────────
router.put('/staff-services', requireAdmin, async (req, res) => {
  try {
    await db.saveStaffServices(req.shopId, req.body);
    res.json({ ok: true });
  } catch (e) {
    console.error('Save staff services error:', e);
    res.status(500).json({ error: 'Save failed.' });
  }
});

// ──────────────────────────────────────────────────────────────
// Delete staff member
// ──────────────────────────────────────────────────────────────
router.delete('/staff/:id', requireAdmin, async (req, res) => {
  try {
    if (req.params.id === req.currentStaff.id) {
      return res.status(400).json({ error: 'Cannot delete yourself.' });
    }
    const staff = await db.getStaffById(req.shopId, req.params.id);
    if (!staff) return res.status(404).json({ error: 'Staff member not found.' });
    await db.deleteStaff(req.shopId, req.params.id);
    res.json({ ok: true });
  } catch (e) {
    console.error('Delete staff error:', e);
    res.status(500).json({ error: 'Delete failed.' });
  }
});

// ──────────────────────────────────────────────────────────────
// Shop config (write)
// ──────────────────────────────────────────────────────────────
router.put('/config', requireAdmin, async (req, res) => {
  try {
    const incoming = req.body || {};
    const existing = await db.getConfig(req.shopId);
    const newAddr = (incoming.address || '').trim();
    const oldAddr = (existing.address || '').trim();
    let lat = existing.lat || null, lng = existing.lng || null;
    const manualLat = parseFloat(incoming.lat), manualLng = parseFloat(incoming.lng);
    const hasManual = Number.isFinite(manualLat) && Number.isFinite(manualLng);
    if (hasManual) {
      lat = manualLat; lng = manualLng;
    } else if (newAddr && newAddr !== oldAddr) {
      // If you have a geocoding function, call it here; otherwise keep null
      lat = null; lng = null;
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

// ──────────────────────────────────────────────────────────────
// Email configuration (admin only)
// ──────────────────────────────────────────────────────────────
router.get('/email-config', requireAdmin, async (req, res) => {
  try {
    const cfg = await db.getEmailConfig(req.shopId);
    if (!cfg) return res.json(null);
    const { pass, resendKey, ...safe } = cfg;
    res.json({ ...safe, hasPass: !!pass, hasResendKey: !!resendKey });
  } catch (e) {
    console.error('Get email config error:', e);
    res.status(500).json({ error: 'Error' });
  }
});

router.put('/email-config', requireAdmin, async (req, res) => {
  try {
    const incoming = req.body || {};
    const existing = (await db.getEmailConfig(req.shopId)) || {};
    const merged = {
      provider: incoming.provider || existing.provider,
      host: incoming.host || existing.host,
      port: incoming.port || existing.port,
      secure: incoming.secure !== undefined ? incoming.secure : existing.secure,
      user: incoming.user || existing.user,
      pass: incoming.pass || existing.pass,
      resendKey: incoming.resendKey || existing.resendKey,
      from: incoming.from || existing.from,
    };
    await db.saveEmailConfig(req.shopId, merged);
    res.json({ ok: true });
  } catch (e) {
    console.error('Save email config error:', e);
    res.status(500).json({ error: 'Save failed.' });
  }
});

router.post('/email-test', requireAdmin, async (req, res) => {
  const { to } = req.body;
  if (!to) return res.status(400).json({ error: '"to" email address is required.' });
  try {
    const [cfg, emailCfg] = await Promise.all([req.getConfigCached(), db.getEmailConfig(req.shopId)]);
    await email.sendBookingConfirmation(
      {
        userName: 'Test User',
        userEmail: to,
        serviceName: 'Test Service',
        date: new Date().toISOString().split('T')[0],
        time: '10:00',
        staffName: 'Test Staff',
        serviceDuration: 30,
        servicePrice: 0,
        notes: 'This is a test email.',
      },
      cfg.businessName,
      emailCfg
    );
    res.json({ ok: true, to });
  } catch (e) {
    console.error('[email-test] Error:', e.message);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ──────────────────────────────────────────────────────────────
// Locations (write)
// ──────────────────────────────────────────────────────────────
router.put('/locations', requireAdmin, async (req, res) => {
  try {
    await db.saveLocations(req.shopId, req.body);
    res.json({ success: true });
  } catch (err) {
    console.error('[locations PUT]', err);
    res.status(500).json({ error: err.message });
  }
});

// ──────────────────────────────────────────────────────────────
// Update any staff profile (admin only)
// ──────────────────────────────────────────────────────────────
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
