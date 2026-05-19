// server.js
require('dotenv').config();
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const cors = require('cors');
const path = require('path');
const passport = require('passport'); // may be undefined if OAuth disabled

const db = require('./lib/db');
const { attachReqCache } = require('./middleware/cache');
const { parseCookies, csrfTokenMiddleware, csrfProtection } = require('./middleware/csrf');
const { startJobs } = require('./jobs');

const app = express();
const PORT = process.env.PORT || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

if (IS_PROD) app.set('trust proxy', 1);

// Shop ID middleware
app.use(async (req, res, next) => {
  req.shopId =
    req.headers['x-shop-id'] ||
    req.query.shopId ||
    process.env.SHOP_ID ||
    'demo-shop';
  next();
});
app.use(attachReqCache);

// Security & parsing
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({
  origin: IS_PROD ? (process.env.APP_URL || false) : true,
  credentials: true,
}));
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: true, limit: '100kb' }));

// Session (with memory store – replace with Redis in production)
if (!process.env.SESSION_SECRET && IS_PROD) {
  console.error('FATAL: SESSION_SECRET must be set in production.');
  process.exit(1);
}
app.use(session({
  secret: process.env.SESSION_SECRET || 'dev-secret-change-in-prod',
  resave: false,
  saveUninitialized: false,
  cookie: {
    maxAge:   7 * 24 * 60 * 60 * 1000,
    httpOnly: true,
    secure:   IS_PROD,
    sameSite: 'lax',
  },
}));

// Passport (if available)
if (passport) { 
  app.use(passport.initialize()); 
  app.use(passport.session()); 
}

// CSRF middleware (cookie parser, token issuer, validator)
app.use(parseCookies);
app.use(csrfTokenMiddleware);
app.use(csrfProtection);

// Static files
app.use(express.static(path.join(__dirname, 'public')));

// Routes
app.use('/auth', require('./routes/auth'));
app.use('/api/bookings', require('./routes/bookings'));
app.use('/api/waitlist', require('./routes/waitlist'));
app.use('/api/reviews', require('./routes/reviews'));
// Staff area: all endpoints under /staff/api (admin endpoints are protected by requireAdmin inside the modules)
app.use('/staff/api', require('./routes/staff'));       // staff (non-admin) endpoints
app.use('/staff/api', require('./routes/admin'));       // admin-only endpoints (same path, different methods)
app.use('/staff/api', require('./routes/analytics'));   // admin analytics

// Public config (no auth)
app.get('/api/config/public', async (req, res) => {
  try {
    const cfg = await req.getConfigCached();
    res.json({
      businessName: cfg.businessName, address: cfg.address, phone: cfg.phone,
      workingHours: cfg.workingHours, workingDays: cfg.workingDays,
      slotDuration: cfg.slotDuration, timezone: cfg.timezone || null,
      lat: cfg.lat || null, lng: cfg.lng || null,
    });
  } catch (e) {
    console.error('Public config error:', e);
    res.status(500).json({ error: 'Config error' });
  }
});

// Locations (public, read-only)
app.get('/api/locations', async (req, res) => {
  try {
    const locations = await db.getLocations(req.shopId);
    res.json(locations.map(l => ({ id: l.id, name: l.name, address: l.address || '', phone: l.phone || null })));
  } catch (err) {
    res.json([]);
  }
});

// Health check (public)
app.get('/api/health', async (req, res) => {
  try {
    await db.getConfig(req.shopId);
    res.json({ ok: true, shopId: req.shopId, env: { SHOP_ID: !!process.env.SHOP_ID, SUPABASE_URL: !!process.env.SUPABASE_URL, SUPABASE_SERVICE_KEY: !!process.env.SUPABASE_SERVICE_KEY, SESSION_SECRET: !!process.env.SESSION_SECRET, GOOGLE_CLIENT_ID: !!process.env.GOOGLE_CLIENT_ID, APP_URL: process.env.APP_URL || null } });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e) });
  }
});

// User profile endpoints
app.get('/api/me', async (req, res) => {
  const u = req.session.user || req.user;
  if (!u) return res.status(401).json({ error: 'Not logged in' });
  try {
    const fresh = await db.getUserById(u.id);
    if (fresh) {
      req.session.user = fresh;
      return res.json({ id: fresh.id, name: fresh.name, email: fresh.email, phone: fresh.phone, avatar: fresh.avatar, provider: fresh.provider, marketingConsent: fresh.marketingConsent || false });
    }
  } catch (e) { console.error('/api/me fetch error:', e); }
  res.json({ id: u.id, name: u.name, email: u.email, phone: u.phone || null, avatar: u.avatar, provider: u.provider });
});

app.put('/api/me', require('./middleware/auth').requireUser, async (req, res) => {
  try {
    const { name, phone, marketingConsent } = req.body;
    const update = {};
    if (typeof name === 'string') {
      const trimmed = name.trim();
      if (trimmed.length < 1 || trimmed.length > 100) return res.status(400).json({ error: 'Name must be 1-100 characters.' });
      update.name = trimmed;
    }
    if (typeof phone === 'string') {
      const trimmed = phone.trim();
      if (trimmed.length > 30) return res.status(400).json({ error: 'Phone too long.' });
      update.phone = trimmed || null;
    }
    if (typeof marketingConsent === 'boolean') update.marketingConsent = marketingConsent;
    await db.updateUserFields(req.currentUser.id, update);
    const fresh = await db.getUserById(req.currentUser.id);
    if (fresh) req.session.user = fresh;
    res.json({ ok: true });
  } catch (e) {
    console.error('Profile update error:', e);
    res.status(500).json({ error: 'Update failed.' });
  }
});

// Staff login (public)
const { rateLimit } = require('./middleware/rateLimit');
const staffLoginLimiter = rateLimit({ bucket: 'staff-login', max: 6, windowMs: 15 * 60 * 1000 });
app.post('/staff/login', staffLoginLimiter, async (req, res) => {
  try {
    const { key } = req.body;
    if (!key || key.length > 200) return res.status(400).json({ error: 'Key required.' });
    const allStaff = await db.getAllStaffForAuth(req.shopId);
    let matched = null;
    for (const s of allStaff) {
      if (s.locked_until && new Date(s.locked_until) > new Date()) continue;
      if (s.auth_key_hash) {
        const ok = await require('bcryptjs').compare(key, s.auth_key_hash);
        if (ok) { matched = s; break; }
      } else if (s.auth_key && s.auth_key === key) {
        const hash = await require('bcryptjs').hash(key, 12);
        await db.updateStaffAuthHash(s.id, hash);
        matched = s; break;
      }
    }
    if (!matched) return res.status(401).json({ error: 'Invalid staff key.' });
    await db.resetStaffFailedLogin(matched.id);
    req.session.staff = { id: matched.id, shopId: matched.shop_id, name: matched.name, role: matched.role };
    res.json({ ok: true, redirect: '/staff' });
  } catch (e) {
    console.error('Staff login error:', e);
    res.status(500).json({ error: 'Login failed.' });
  }
});
app.get('/staff/logout', (req, res) => {
  delete req.session.staff;
  res.redirect('/staff/login');
});

// Serve frontend pages
function servePublic(file) {
  return (req, res) => res.sendFile(path.join(__dirname, 'public', file));
}
function serveProtected(file) {
  return (req, res) => {
    if (!req.session.user && !req.user) {
      req.session.authRedirect = req.originalUrl;
      return res.redirect('/login?redirect=' + encodeURIComponent(req.originalUrl));
    }
    res.sendFile(path.join(__dirname, 'public', file));
  };
}
function serveStaff(file) {
  return (req, res) => {
    if (!req.session.staff) return res.redirect('/staff/login');
    res.sendFile(path.join(__dirname, 'public', file));
  };
}

app.get('/',            servePublic('index.html'));
app.get('/login',       servePublic('login.html'));
app.get('/book',        serveProtected('book.html'));
app.get('/my-bookings', serveProtected('my-bookings.html'));
app.get('/account',     serveProtected('account.html'));
app.get('/complete-profile', serveProtected('complete-profile.html'));
app.get('/staff/login', servePublic('staff-login.html'));
app.get('/staff',       serveStaff('staff.html'));
app.get('/review',      servePublic('review.html'));

// 404 and error handler
app.use((req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

// Start server and background jobs
app.listen(PORT, () => {
  console.log(`🚀 Booking SaaS running on port ${PORT}`);
  console.log(`   Default shop: ${process.env.SHOP_ID || 'demo-shop'}`);
  console.log(`   Mode: ${IS_PROD ? 'PRODUCTION' : 'development'}`);
});
startJobs();
