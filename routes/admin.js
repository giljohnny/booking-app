// routes/admin.js - admin-only endpoints (both GET and write)
const express = require('express');
const router = express.Router();
const db = require('../lib/db');
const email = require('../lib/email');
const { requireAdmin } = require('../middleware/auth');

// Strip HTML except a tiny safelist of bare tags (em, strong, br) — no
// attributes allowed. Prevents stored XSS via either disallowed tags
// (<script>) or event handlers on safelisted tags (<em onclick=...>).
function stripUnsafeHtml(v) {
  if (!v || typeof v !== 'string') return v;
  return v
    .replace(/<\s*(\/?)\s*(em|strong|br)\s*\/?\s*>/gi, '<$1$2>')
    .replace(/<(?!\/?(?:em|strong|br)>)[^>]*>/gi, '')
    .slice(0, 500);
}
// Every bilingual branding field gets HTML-stripped on the way in. heroHeadline
// is intentionally rendered as innerHTML (allows <em>/<strong>/<br>); the
// others are rendered as textContent today, but we sanitise them anyway so
// switching renderers later can never introduce stored XSS.
const HTML_CONFIG_FIELDS = new Set([
  'eyebrow','heroHeadline','tagline','ctaLabel','ctaButton','ctaMeta','ogDescription',
  'heroSubline','heroNote','brandOgEn','brandOgDe',
]);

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
    const ALLOWED_CONFIG_KEYS = [
      'businessName','phone','email','address','lat','lng','timezone','slotDuration',
      'workingHours','workingDays',
      'slotPadding','maxAdvanceDays','minAdvanceHours','cancellationHours',
      'brandPrimary','brandAccent','brandFont',
      // Layer-1 multi-tenant branding text fields (all bilingual `{ en, el }`).
      // The settings.js admin form posts these names exactly; if any are
      // missing here they silently drop and the admin sees "Saved" while the
      // values never persist. See HTML_CONFIG_FIELDS below for which get
      // HTML-stripped vs stored as-is.
      'eyebrow','heroHeadline','tagline','ctaLabel','ctaButton','ctaMeta','ogDescription',
      // Layer-2 visual branding. brandColor drives the primary palette
      // (buttons, links, hover, focus rings); accentColor drives the
      // secondary "highlight" palette (--goldHi, --gold) used for callouts
      // and gradient stops. Both validated as 6-char hex below.
      'logoUrl','brandColor','accentColor',
      // Legacy keys kept for back-compat with older admin forms / migrations.
      'heroSubline','heroNote','brandOgEn','brandOgDe',
      'smtpHost','smtpPort','smtpUser','resendFrom','bookingNotifyEmail',
      'loyaltyEnabled','loyaltyPointsPerBooking','loyaltyTiers',
      'requiresDeposit','depositAmount','currency','openingHours','closingHours',
      'workDays','aboutText','instagramUrl','facebookUrl','googleMapsUrl',
      // Public URL of this shop's deployment (e.g. https://tmaris.onrender.com).
      // Used by background jobs to build per-shop links in review / reminder
      // emails — without this, whichever Render service wins the cross-shop
      // job lock would put its own APP_URL into every other shop's emails.
      'appUrl',
    ];
    const sanitized = {};
    for (const key of ALLOWED_CONFIG_KEYS) {
      if (!(key in incoming)) continue;
      if (HTML_CONFIG_FIELDS.has(key) && incoming[key] && typeof incoming[key] === 'object') {
        // Bilingual HTML field — strip unsafe tags from both language values
        sanitized[key] = {
          en: stripUnsafeHtml(incoming[key].en),
          el: stripUnsafeHtml(incoming[key].el),
        };
      } else if (HTML_CONFIG_FIELDS.has(key) && typeof incoming[key] === 'string') {
        sanitized[key] = stripUnsafeHtml(incoming[key]);
      } else if (key === 'appUrl') {
        // Validate as http(s) URL; reject anything else so emails can't ship
        // `javascript:` links or relative paths that resolve on the wrong host.
        const raw = (incoming.appUrl == null) ? '' : String(incoming.appUrl).trim();
        if (raw === '') {
          sanitized.appUrl = null;
        } else {
          try {
            const u = new URL(raw);
            if (u.protocol !== 'http:' && u.protocol !== 'https:') {
              return res.status(400).json({ error: 'appUrl must use http or https.' });
            }
            // Store without trailing slash so callers can append paths cleanly.
            sanitized.appUrl = raw.replace(/\/+$/, '');
          } catch (_e) {
            return res.status(400).json({ error: 'appUrl is not a valid URL.' });
          }
        }
      } else if (key === 'brandColor' || key === 'accentColor') {
        // Reject anything that isn't a 6-char hex (`#aabbcc`) — `/api/brand.css`
        // re-validates on read, but rejecting on write means the bad value
        // never even reaches the DB and bad input gets a clear 400.
        const raw = (incoming[key] == null) ? '' : String(incoming[key]).trim();
        if (raw === '') {
          sanitized[key] = null;
        } else if (/^#[0-9a-fA-F]{6}$/.test(raw)) {
          sanitized[key] = raw.toLowerCase();
        } else {
          return res.status(400).json({ error: `${key} must be a 6-char hex like #3a1bb1.` });
        }
      } else if (key === 'logoUrl') {
        // Logo is loaded into <img src=…> on every page — reject anything that
        // isn't http(s) so a malicious admin can't ship `javascript:` URLs.
        const raw = (incoming.logoUrl == null) ? '' : String(incoming.logoUrl).trim();
        if (raw === '') {
          sanitized.logoUrl = null;
        } else if (/^https?:\/\//i.test(raw)) {
          sanitized.logoUrl = raw.slice(0, 500);
        } else {
          return res.status(400).json({ error: 'logoUrl must start with http:// or https://.' });
        }
      } else {
        sanitized[key] = incoming[key];
      }
    }
    await db.saveConfig(req.shopId, { ...sanitized, lat, lng });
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
    // Empty provider = admin cleared the form → delete per-shop config entirely
    // so the server falls back to env-var email settings (RESEND_API_KEY / EMAIL_USER+EMAIL_PASS).
    if (!incoming.provider) {
      await db.saveEmailConfig(req.shopId, null);
      return res.json({ ok: true });
    }
    const existing = (await db.getEmailConfig(req.shopId)) || {};
    const merged = {
      provider: incoming.provider,
      // For SMTP fields: use the incoming value as-is (null = admin left the field empty).
      // The UI always pre-fills from existing, so null means intentionally cleared.
      host:      incoming.host      !== undefined ? incoming.host      : existing.host,
      port:      incoming.port      !== undefined ? incoming.port      : existing.port,
      secure:    incoming.secure    !== undefined ? incoming.secure    : existing.secure,
      user:      incoming.user      !== undefined ? incoming.user      : existing.user,
      from:      incoming.from      !== undefined ? incoming.from      : existing.from,
      // pass / resendKey: if the field is present in the request body (even as "")
      // treat it as intentional — "" clears the stored credential. If the field is
      // absent (undefined) the admin didn't touch it, so keep the stored value.
      pass:      'pass'      in incoming ? (incoming.pass      || null) : (existing.pass      || null),
      resendKey: 'resendKey' in incoming ? (incoming.resendKey || null) : (existing.resendKey || null),
    };
    await db.saveEmailConfig(req.shopId, merged);
    res.json({ ok: true });
  } catch (e) {
    console.error('Save email config error:', e);
    res.status(500).json({ error: 'Save failed.' });
  }
});

router.post('/email-test', requireAdmin, async (req, res) => {
  const { to } = req.body || {};
  if (!to || typeof to !== 'string' || !to.includes('@') || to.length > 254) {
    return res.status(400).json({ error: 'Valid recipient email required' });
  }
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
// Geocode proxy — keeps the strict CSP (connect-src 'self') intact by
// routing the address lookup through the server instead of letting the
// browser hit nominatim.openstreetmap.org directly. Also enforces
// Nominatim's TOS (1 req/sec, identifying User-Agent) and short-circuits
// missing / overly-long input before going out to the network.
// ──────────────────────────────────────────────────────────────
const _geoCache = new Map(); // q (lowercased) → { at, hit }
let   _geoLast  = 0;          // ms timestamp of last outbound request
const GEO_TTL   = 24 * 60 * 60 * 1000; // 1 day
const GEO_GAP   = 1100;       // 1.1s between outbound requests (Nominatim TOS)

router.get('/geocode', requireAdmin, async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q)              return res.status(400).json({ error: 'Address required' });
  if (q.length > 200)  return res.status(400).json({ error: 'Address too long' });
  const key = q.toLowerCase();
  const cached = _geoCache.get(key);
  if (cached && Date.now() - cached.at < GEO_TTL) {
    return res.json(cached.hit);
  }
  // Polite throttle: Nominatim asks for ≤1 req/sec from a given client.
  const sinceLast = Date.now() - _geoLast;
  if (sinceLast < GEO_GAP) await new Promise(r => setTimeout(r, GEO_GAP - sinceLast));
  _geoLast = Date.now();

  const url = 'https://nominatim.openstreetmap.org/search?format=json&limit=1&q=' + encodeURIComponent(q);
  const ua  = (process.env.APP_URL || 'booking-app') + ' (server-side geocoder)';
  try {
    const ctl = new AbortController();
    const t   = setTimeout(() => ctl.abort(), 8000);
    const r   = await fetch(url, { headers: { 'Accept': 'application/json', 'User-Agent': ua }, signal: ctl.signal });
    clearTimeout(t);
    if (!r.ok) return res.status(502).json({ error: 'Geocoder error', status: r.status });
    const arr = await r.json();
    const first = Array.isArray(arr) && arr[0] ? arr[0] : null;
    if (!first || !Number.isFinite(parseFloat(first.lat)) || !Number.isFinite(parseFloat(first.lon))) {
      const empty = { found: false };
      _geoCache.set(key, { at: Date.now(), hit: empty });
      return res.json(empty);
    }
    const hit = { found: true, lat: parseFloat(first.lat), lng: parseFloat(first.lon), label: first.display_name || '' };
    _geoCache.set(key, { at: Date.now(), hit });
    res.json(hit);
  } catch (e) {
    if (e && e.name === 'AbortError') return res.status(504).json({ error: 'Geocoder timeout' });
    console.error('[geocode]', e);
    res.status(500).json({ error: 'Geocoder failed' });
  }
});

// ──────────────────────────────────────────────────────────────
// (Removed: PUT /staff/:staffId/profile — duplicate of the same route in
// routes/staff.js, which is mounted first in server.js and handles both
// admin and self-edit cases via its own permission check. Keeping a second
// definition here was dead code and a maintenance hazard.)
// ──────────────────────────────────────────────────────────────

// ──────────────────────────────────────────────────────────────
// Loyalty admin endpoints
// ──────────────────────────────────────────────────────────────

router.get('/loyalty/config', requireAdmin, async (req, res) => {
  try { res.json(await db.getLoyaltyConfig(req.shopId)); }
  catch (e) { console.error('Loyalty config GET error:', e); res.status(500).json({ error: 'Failed' }); }
});

router.put('/loyalty/config', requireAdmin, async (req, res) => {
  try {
    await db.saveLoyaltyConfig(req.shopId, req.body || {});
    res.json({ ok: true });
  } catch (e) { console.error('Loyalty config PUT error:', e); res.status(500).json({ error: 'Failed' }); }
});

router.get('/loyalty/rewards', requireAdmin, async (req, res) => {
  try { res.json(await db.getLoyaltyRewards(req.shopId, false)); }
  catch (e) {
    console.error('Loyalty rewards GET error:', e);
    res.status(500).json({ error: e.message || 'Failed' });
  }
});

router.put('/loyalty/rewards', requireAdmin, async (req, res) => {
  try {
    if (!Array.isArray(req.body)) return res.status(400).json({ error: 'Array expected' });
    await db.saveLoyaltyRewards(req.shopId, req.body);
    res.json({ ok: true });
  } catch (e) {
    if (e.code === 'BAD_REQUEST') return res.status(400).json({ error: e.message });
    console.error('Loyalty rewards PUT error:', e);
    res.status(500).json({ error: 'Failed to save rewards.' });
  }
});

router.get('/loyalty/customers', requireAdmin, async (req, res) => {
  try { res.json(await db.getCustomerLoyaltyBalances(req.shopId)); }
  catch (e) { console.error('Loyalty customers error:', e); res.status(500).json({ error: 'Failed' }); }
});

const MAX_GRANT_PER_OPERATION = 10000;

router.post('/loyalty/grant', requireAdmin, async (req, res) => {
  try {
    const { userId, points, note } = req.body || {};
    if (!userId) return res.status(400).json({ error: 'userId required' });
    const p = Number(points);
    if (!Number.isFinite(p) || p <= 0 || p > MAX_GRANT_PER_OPERATION)
      return res.status(400).json({ error: `points must be between 1 and ${MAX_GRANT_PER_OPERATION}` });

    const result = await db.adminGrantPoints(req.shopId, userId, {
      points: p, note: String(note || '').slice(0, 200), staffId: req.currentStaff.id,
    });
    // Notify customer by email — fire and forget
    ;(async () => {
      try {
        const [user, cfg, emailCfg, shopCfg] = await Promise.all([
          db.getUserById(userId),
          db.getLoyaltyConfig(req.shopId),
          db.getEmailConfig(req.shopId),
          req.getConfigCached(),
        ]);
        if (user && user.email && !db.isPlaceholderEmail(user.email)) {
          await email.sendLoyaltyPointsGranted(
            user,
            { points: p, pointsName: cfg.pointsName, newBalance: result.points, note },
            shopCfg.businessName, emailCfg,
          );
        }
      } catch (e) { console.error('[loyalty] grant email failed:', e.message); }
    })();

    res.json({ ok: true, newBalance: result.points });
  } catch (e) {
    console.error('Loyalty grant error:', e);
    res.status(500).json({ error: 'Failed' });
  }
});

router.post('/loyalty/push-reward', requireAdmin, async (req, res) => {
  try {
    const { userId, rewardId } = req.body || {};
    if (!userId || !rewardId) return res.status(400).json({ error: 'userId and rewardId required' });

    const result = await db.adminPushReward(req.shopId, userId, rewardId, req.currentStaff.id);
    // Notify customer — fire and forget
    ;(async () => {
      try {
        const [user, cfg, emailCfg, shopCfg] = await Promise.all([
          db.getUserById(userId),
          db.getLoyaltyConfig(req.shopId),
          db.getEmailConfig(req.shopId),
          req.getConfigCached(),
        ]);
        if (user && user.email && !db.isPlaceholderEmail(user.email)) {
          await email.sendLoyaltyRewardPushed(
            user, { reward: result.reward, couponCode: result.couponCode, expiresAt: null },
            shopCfg.businessName, emailCfg,
          );
        }
      } catch (e) { console.error('[loyalty] push-reward email failed:', e.message); }
    })();

    res.json({ ok: true, couponCode: result.couponCode });
  } catch (e) {
    if (e.code === 'NOT_FOUND') return res.status(404).json({ error: 'Reward not found.' });
    console.error('Loyalty push-reward error:', e);
    res.status(500).json({ error: 'Failed' });
  }
});

router.post('/loyalty/consume-coupon', requireAdmin, async (req, res) => {
  try {
    const { couponCode } = req.body || {};
    const redeemed = await db.consumeLoyaltyRedemption(req.shopId, couponCode);
    const [reward, user] = await Promise.all([
      db.getLoyaltyRewards(req.shopId, false).then(list => list.find(r => r.id === redeemed.reward_id)),
      redeemed.user_id ? db.getUserById(redeemed.user_id).catch(() => null) : Promise.resolve(null),
    ]);
    res.json({
      ok: true,
      couponCode: redeemed.coupon_code,
      userId: redeemed.user_id,
      customerName: user?.name || null,
      customerEmail: user?.email || null,
      rewardId: redeemed.reward_id,
      rewardName: reward?.name || null,
      reward: reward ? { id: reward.id, name: reward.name, type: reward.type, value: reward.value } : null,
      source: redeemed.source,
      pointsSpent: redeemed.points_spent,
      usedAt: redeemed.used_at,
    });
  } catch (e) {
    if (e.code === 'BAD_REQUEST') return res.status(400).json({ error: e.message });
    if (e.code === 'NOT_FOUND') return res.status(404).json({ error: 'Coupon not found.' });
    if (e.code === 'ALREADY_USED') return res.status(409).json({ error: 'Coupon has already been used.' });
    if (e.code === 'EXPIRED') return res.status(410).json({ error: 'Coupon has expired.' });
    console.error('Loyalty consume-coupon error:', e);
    res.status(500).json({ error: 'Failed' });
  }
});

// Admin: void / hard-delete a coupon. Reason is required and gets logged.
router.delete('/loyalty/coupon/:code', requireAdmin, async (req, res) => {
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    const reason = String((req.body && req.body.reason) || '').trim().slice(0, 200);
    if (!code) return res.status(400).json({ error: 'Coupon code required' });
    if (!reason) return res.status(400).json({ error: 'A reason is required to void a coupon.' });
    const out = await db.voidLoyaltyCoupon(req.shopId, code, { reason, staffId: req.session.staff && req.session.staff.id });
    res.json({ ok: true, couponCode: out.couponCode });
  } catch (e) {
    if (e.code === 'NOT_FOUND') return res.status(404).json({ error: 'Coupon not found.' });
    if (e.code === 'ALREADY_USED') return res.status(409).json({ error: 'Coupon already redeemed — cannot void.' });
    console.error('Loyalty void-coupon error:', e);
    res.status(500).json({ error: 'Failed' });
  }
});

// Admin: list a single customer's coupons (for the customers sub-tab).
router.get('/loyalty/customer-coupons/:userId', requireAdmin, async (req, res) => {
  try {
    const list = await db.getLoyaltyRedemptions(req.shopId, req.params.userId);
    res.json({ coupons: list });
  } catch (e) {
    console.error('Loyalty customer-coupons error:', e);
    res.status(500).json({ error: 'Failed' });
  }
});

router.get('/loyalty/transactions', requireAdmin, async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit) || 100, 500);
    res.json(await db.getLoyaltyShopTransactions(req.shopId, limit));
  } catch (e) {
    console.error('Loyalty transactions error:', e && e.message ? e.message : e, e && e.stack ? '\n' + e.stack : '');
    res.status(500).json({ error: 'Failed' });
  }
});

module.exports = router;
