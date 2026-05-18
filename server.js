require('dotenv').config();

const express        = require('express');
const session        = require('express-session');
const helmet         = require('helmet');
const cors           = require('cors');
const bcrypt         = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const path           = require('path');

// passport is optional — only loaded when GOOGLE_CLIENT_ID is set
let passport, GoogleStrategy;
try {
  passport       = require('passport');
  GoogleStrategy = require('passport-google-oauth20').Strategy;
} catch(e) { /* OAuth disabled */ }

const db    = require('./lib/db');
const email = require('./lib/email');

const app  = express();
const PORT = process.env.PORT || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

// Trust proxy for secure cookies behind Render/Heroku/etc
if (IS_PROD) app.set('trust proxy', 1);

// ─────────────────────────────────────────────────────────────────────────────
// SMALL UTILITIES
// ─────────────────────────────────────────────────────────────────────────────
// Return YYYY-MM-DD for "today" in the given IANA timezone. Falls back to
// UTC-based split if Intl.DateTimeFormat misfires (shouldn't on Node ≥18).
function todayInTz(timezone) {
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || 'UTC',
      year: 'numeric', month: '2-digit', day: '2-digit',
    });
    return fmt.format(new Date()); // 'YYYY-MM-DD'
  } catch (e) {
    return new Date().toISOString().split('T')[0];
  }
}

// Add N days (YYYY-MM-DD arithmetic in the given timezone, NOT in UTC).
// We do this by stepping through real Date objects relative to UTC noon — that
// avoids the 23:30-local-vs-tomorrow-UTC bug for all reasonable TZ offsets.
function addDaysInTz(isoDate, days, timezone) {
  const [y, m, d] = isoDate.split('-').map(Number);
  // Anchor at noon UTC to avoid DST edges flipping the date.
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

// Per-request memo to avoid repeated DB hits for the same shop config/services.
// `req.cache.config` and `req.cache.services` are populated lazily.
function attachReqCache(req, _res, next) {
  req.cache = {};
  req.getConfigCached = async () => {
    if (!req.cache.config) req.cache.config = await db.getConfig(req.shopId);
    return req.cache.config;
  };
  req.getServicesCached = async () => {
    if (!req.cache.services) req.cache.services = await db.getServices(req.shopId);
    return req.cache.services;
  };
  next();
}


// ─────────────────────────────────────────────────────────────────────────────
// SHOP RESOLVER
// ─────────────────────────────────────────────────────────────────────────────
app.use(async (req, res, next) => {
  req.shopId =
    req.headers['x-shop-id'] ||
    req.query.shopId          ||
    process.env.SHOP_ID       ||
    'demo-shop';
  next();
});
app.use(attachReqCache);

// ─────────────────────────────────────────────────────────────────────────────
// CORE MIDDLEWARE
// ─────────────────────────────────────────────────────────────────────────────
app.use(helmet({ contentSecurityPolicy: false }));
// CORS: in production, restrict to APP_URL only
app.use(cors({
  origin: IS_PROD ? (process.env.APP_URL || true) : true,
  credentials: true,
}));
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: true, limit: '100kb' }));

if (!process.env.SESSION_SECRET && IS_PROD) {
  console.error('FATAL: SESSION_SECRET must be set in production.');
  process.exit(1);
}
app.use(session({
  secret:            process.env.SESSION_SECRET || 'dev-secret-change-in-prod',
  resave:            false,
  saveUninitialized: false,
  cookie: {
    maxAge:   7 * 24 * 60 * 60 * 1000,
    httpOnly: true,
    secure:   IS_PROD,
    sameSite: 'lax',
  },
}));
if (passport) { app.use(passport.initialize()); app.use(passport.session()); }
app.use(express.static(path.join(__dirname, 'public')));

// ─────────────────────────────────────────────────────────────────────────────
// IN-MEMORY RATE LIMITER (per IP per route bucket)
// For multi-instance production, swap for Redis. Single-instance is fine.
// ─────────────────────────────────────────────────────────────────────────────
const rlBuckets = new Map();
function rateLimit({ bucket, max, windowMs }) {
  return (req, res, next) => {
    const key  = bucket + ':' + (req.ip || req.headers['x-forwarded-for'] || 'unknown');
    const now  = Date.now();
    const rec  = rlBuckets.get(key) || { count: 0, resetAt: now + windowMs };
    if (now > rec.resetAt) { rec.count = 0; rec.resetAt = now + windowMs; }
    rec.count++;
    rlBuckets.set(key, rec);
    if (rec.count > max) {
      return res.status(429).json({ error: 'Too many requests. Try again later.' });
    }
    next();
  };
}
// Cleanup once an hour
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of rlBuckets) if (v.resetAt < now) rlBuckets.delete(k);
}, 60 * 60 * 1000).unref();

// ─────────────────────────────────────────────────────────────────────────────
// PASSPORT – Google OAuth
// ─────────────────────────────────────────────────────────────────────────────
if (passport) {
  passport.serializeUser((user, done) => done(null, user.id));
  passport.deserializeUser(async (id, done) => {
    try { done(null, await db.getUserById(id)); }
    catch (e) { done(e); }
  });
}

if (passport && process.env.GOOGLE_CLIENT_ID && GoogleStrategy) {
  passport.use(new GoogleStrategy({
    clientID:     process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    callbackURL:  process.env.GOOGLE_CALLBACK_URL || '/auth/google/callback',
  }, async (accessToken, refreshToken, profile, done) => {
    try {
      let user = await db.getUserByGoogleId(profile.id);
      if (!user) {
        user = await db.getUserByEmail(profile.emails[0].value);
        if (user) {
          user.googleId = profile.id;
          user.avatar   = profile.photos?.[0]?.value || user.avatar;
          user.provider = 'google';
          await db.saveUser(user);
        } else {
          user = {
            id:        uuidv4(),
            name:      profile.displayName,
            email:     profile.emails[0].value.toLowerCase(),
            password:  null,
            googleId:  profile.id,
            avatar:    profile.photos?.[0]?.value || null,
            provider:  'google',
            createdAt: new Date().toISOString(),
          };
          await db.saveUser(user);
        }
      }
      done(null, user);
    } catch (e) { done(e); }
  }));

  app.get('/auth/google',
    (req, res, next) => {
      if (req.query.redirect) req.session.authRedirect = req.query.redirect;
      next();
    },
    passport.authenticate('google', { scope: ['profile', 'email'] }));

  app.get('/auth/google/callback',
    passport.authenticate('google', { failureRedirect: '/login?error=google' }),
    (req, res) => {
      req.session.user = req.user;
      const redirect = req.session.authRedirect || '/book';
      delete req.session.authRedirect;
      // If Google user is missing phone, force them through profile completion first
      if (!req.user.phone) {
        return res.redirect('/complete-profile?next=' + encodeURIComponent(redirect));
      }
      res.redirect(redirect);
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// AUTH HELPERS
// ─────────────────────────────────────────────────────────────────────────────
function requireUser(req, res, next) {
  const u = req.session.user || req.user;
  if (!u) return res.status(401).json({ error: 'Unauthorized' });
  req.currentUser = u;
  next();
}
function requireStaff(req, res, next) {
  if (!req.session.staff) return res.status(401).json({ error: 'Staff auth required' });
  // Verify staff still belongs to this shop (defense against shop-id manipulation)
  if (req.session.staff.shopId !== req.shopId) return res.status(403).json({ error: 'Wrong shop' });
  req.currentStaff = req.session.staff;
  next();
}
function requireAdmin(req, res, next) {
  if (!req.session.staff) return res.status(401).json({ error: 'Staff auth required' });
  if (req.session.staff.shopId !== req.shopId) return res.status(403).json({ error: 'Wrong shop' });
  if (req.session.staff.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  req.currentStaff = req.session.staff;
  next();
}

// ─────────────────────────────────────────────────────────────────────────────
// USER AUTH ROUTES
// ─────────────────────────────────────────────────────────────────────────────
const authLimiter = rateLimit({ bucket: 'auth', max: 10, windowMs: 15 * 60 * 1000 });

app.post('/auth/register', authLimiter, async (req, res) => {
  try {
    const { name, email: rawEmail, password } = req.body;
    if (!name || !rawEmail || !password) return res.status(400).json({ error: 'All fields required.' });
    if (password.length < 8) return res.status(400).json({ error: 'Password must be 8+ characters.' });
    if (password.length > 200) return res.status(400).json({ error: 'Password too long.' });

    const email_lc = rawEmail.toLowerCase().trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email_lc))
      return res.status(400).json({ error: 'Invalid email.' });

    const existing = await db.getUserByEmail(email_lc);
    if (existing) return res.status(409).json({ error: 'Email already registered.' });

    const phone_clean = (req.body.phone || '').trim().slice(0, 30) || null;
    const user = {
      id:        uuidv4(),
      name:      name.trim().slice(0, 100),
      email:     email_lc,
      phone:     phone_clean,
      password:  await bcrypt.hash(password, 12),
      googleId:  null,
      avatar:    null,
      provider:  'local',
      createdAt: new Date().toISOString(),
    };
    await db.saveUser(user);
    req.session.user = user;
    res.json({ ok: true, redirect: '/book' });
  } catch (e) {
    console.error('Register error:', e);
    res.status(500).json({ error: 'Registration failed. Please try again.' });
  }
});

app.post('/auth/login', authLimiter, async (req, res) => {
  try {
    const { email: rawEmail, password } = req.body;
    if (!rawEmail || !password) return res.status(400).json({ error: 'All fields required.' });

    const email_lc = rawEmail.toLowerCase().trim();
    if (await db.isUserLocked(email_lc))
      return res.status(429).json({ error: 'Account temporarily locked. Try again in 15 minutes.' });

    const user = await db.getUserByEmail(email_lc);
    if (!user) {
      // Don't reveal whether email exists
      return res.status(401).json({ error: 'Invalid email or password.' });
    }
    if (!user.password) return res.status(401).json({ error: 'This account uses Google Sign-In.' });

    const ok = await bcrypt.compare(password, user.password);
    if (!ok) {
      await db.bumpUserFailedLogin(email_lc);
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    await db.resetUserFailedLogin(email_lc);
    req.session.user = user;
    const redirect = req.session.authRedirect || '/book';
    delete req.session.authRedirect;
    res.json({ ok: true, redirect });
  } catch (e) {
    console.error('Login error:', e);
    res.status(500).json({ error: 'Login failed. Please try again.' });
  }
});

app.post('/auth/logout', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});
app.get('/auth/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/'));
});

app.get('/api/me', async (req, res) => {
  const u = req.session.user || req.user;
  if (!u) return res.status(401).json({ error: 'Not logged in' });
  // Re-fetch from DB so we always have current phone (session can be stale)
  try {
    const fresh = await db.getUserById(u.id);
    if (fresh) {
      // Update session for next time
      req.session.user = fresh;
      return res.json({
        id: fresh.id, name: fresh.name, email: fresh.email,
        phone: fresh.phone, avatar: fresh.avatar, provider: fresh.provider,
      });
    }
  } catch (e) { console.error('/api/me fetch error:', e); }
  res.json({ id: u.id, name: u.name, email: u.email,
             phone: u.phone || null, avatar: u.avatar, provider: u.provider });
});

// Update profile (name + phone)
app.put('/api/me', requireUser, async (req, res) => {
  try {
    const { name, phone } = req.body;
    const update = {};
    if (typeof name === 'string') {
      const trimmed = name.trim();
      if (trimmed.length < 1 || trimmed.length > 100)
        return res.status(400).json({ error: 'Name must be 1-100 characters.' });
      update.name = trimmed;
    }
    if (typeof phone === 'string') {
      const trimmed = phone.trim();
      if (trimmed.length > 30)
        return res.status(400).json({ error: 'Phone too long.' });
      update.phone = trimmed || null;
    }
    await db.updateUserFields(req.currentUser.id, update);
    // Refresh session
    const fresh = await db.getUserById(req.currentUser.id);
    if (fresh) req.session.user = fresh;
    res.json({ ok: true });
  } catch (e) {
    console.error('Profile update error:', e);
    res.status(500).json({ error: 'Update failed.' });
  }
});

// Health check — useful for debugging from browser
app.get('/api/health', async (req, res) => {
  try {
    // Try a simple query to verify DB connection + schema
    await db.getConfig(req.shopId);
    res.json({
      ok: true,
      shopId: req.shopId,
      env: {
        SHOP_ID:           !!process.env.SHOP_ID,
        SUPABASE_URL:      !!process.env.SUPABASE_URL,
        SUPABASE_SERVICE_KEY: !!process.env.SUPABASE_SERVICE_KEY,
        SESSION_SECRET:    !!process.env.SESSION_SECRET,
        GOOGLE_CLIENT_ID:  !!process.env.GOOGLE_CLIENT_ID,
        APP_URL:           process.env.APP_URL || null,
      },
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e) });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// STAFF AUTH ROUTES
// ─────────────────────────────────────────────────────────────────────────────
const staffLoginLimiter = rateLimit({ bucket: 'staff-login', max: 6, windowMs: 15 * 60 * 1000 });

app.post('/staff/login', staffLoginLimiter, async (req, res) => {
  try {
    const { key } = req.body;
    if (!key || key.length > 200) return res.status(400).json({ error: 'Key required.' });

    // Load all staff for this shop; bcrypt.compare against each.
    // NOTE: This is O(N) bcrypt operations per login attempt. With 12 rounds
    // and many staff, the worst-case latency adds up and increases DoS
    // amplification. Future improvement: store a short lookup prefix or KDF
    // hash on each staff row so we can short-circuit to a single candidate
    // before running bcrypt.compare.
    const allStaff = await db.getAllStaffForAuth(req.shopId);

    let matched = null;
    for (const s of allStaff) {
      if (s.locked_until && new Date(s.locked_until) > new Date()) continue;
      // Prefer bcrypt hash; fall back to plaintext during migration window
      if (s.auth_key_hash) {
        const ok = await bcrypt.compare(key, s.auth_key_hash);
        if (ok) { matched = s; break; }
      } else if (s.auth_key && s.auth_key === key) {
        // Auto-migrate: hash and save
        const hash = await bcrypt.hash(key, 12);
        await db.updateStaffAuthHash(s.id, hash);
        matched = s; break;
      }
    }

    if (!matched) {
      // Bump fail counter on all matching (best-effort — we can't know which)
      // In practice this means we can't selectively bump; rate-limit middleware covers this.
      return res.status(401).json({ error: 'Invalid staff key.' });
    }

    await db.resetStaffFailedLogin(matched.id);
    req.session.staff = {
      id:     matched.id,
      shopId: matched.shop_id,
      name:   matched.name,
      role:   matched.role,
    };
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

app.get('/staff/api/me', requireStaff, (req, res) => {
  const s = req.session.staff;
  res.json({ id: s.id, name: s.name, role: s.role });
});

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC CONFIG
// ─────────────────────────────────────────────────────────────────────────────
app.get('/api/config/public', async (req, res) => {
  try {
    const cfg = await req.getConfigCached();
    res.json({
      businessName: cfg.businessName,
      address:      cfg.address,
      phone:        cfg.phone,
      workingHours: cfg.workingHours,
      workingDays:  cfg.workingDays,
      slotDuration: cfg.slotDuration,
      timezone:     cfg.timezone || null,
      lat:          cfg.lat || null,
      lng:          cfg.lng || null,
    });
  } catch (e) {
    console.error('Public config error:', e);
    res.status(500).json({ error: 'Config error' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// BOOKING – SERVICES (public)
// ─────────────────────────────────────────────────────────────────────────────
app.get('/api/bookings/services', async (req, res) => {
  try { res.json(await db.getServices(req.shopId)); }
  catch (e) {
    console.error('Services error:', e);
    res.status(500).json({ error: 'Could not load services' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// BOOKING – STAFF (public)
// ─────────────────────────────────────────────────────────────────────────────
app.get('/api/bookings/staff', async (req, res) => {
  try {
    const { serviceId } = req.query;
    let staffList = await db.getStaffList(req.shopId);

    if (serviceId) {
      const assignments = await db.getStaffServices(req.shopId);
      staffList = staffList.filter(s => (assignments[s.id] || []).includes(serviceId));
    }

    // When a service is selected, compute next-available + review stats per
    // staff in parallel so the client can offer "Fastest Available" and show
    // star ratings during selection.
    let nextAvailMap = {};
    let reviewStatsMap = {};
    if (serviceId && staffList.length) {
      // Pre-fetch shared cfg+services+schedules once; pass into the per-staff scan to
      // avoid 14×N redundant DB hits inside findNextAvailable.
      const [cfg, services, staffSchedules] = await Promise.all([
        req.getConfigCached(), req.getServicesCached(), db.getStaffSchedules(req.shopId),
      ]);
      const [nextResults, statsResults] = await Promise.all([
        Promise.all(staffList.map(s =>
          findNextAvailable(req.shopId, s.id, serviceId, 14, { cfg, services, staffSchedules }).catch(e => {
            console.error('[staff] next-avail err for', s.id, e.message);
            return null;
          })
        )),
        Promise.all(staffList.map(s =>
          db.getStaffReviewStats(req.shopId, s.id).catch(() => ({ avg: null, count: 0 }))
        )),
      ]);
      staffList.forEach((s, i) => {
        nextAvailMap[s.id] = nextResults[i];
        reviewStatsMap[s.id] = statsResults[i];
      });
    }

    const safe = staffList.map(s => ({
      id:          s.id,
      name:        s.name,
      role:        s.role || 'staff',
      title_en:    s.title_en || s.title || null,
      title_el:    s.title_el || null,
      photo:       s.photo    || null,
      specialties: s.specialties || [],
      nextAvailable: nextAvailMap[s.id] || null,
      rating:        reviewStatsMap[s.id] ? reviewStatsMap[s.id].avg : null,
      reviewCount:   reviewStatsMap[s.id] ? reviewStatsMap[s.id].count : 0,
    }));
    res.json(safe);
  } catch (e) {
    console.error('Staff list error:', e);
    res.status(500).json({ error: 'Could not load staff' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// BOOKING – SLOTS (shared helper used by public + staff)
// Optionally pass a pre-loaded `opts.cfg` and `opts.services` to skip
// redundant DB reads inside loops (findNextAvailable scans 14 days).
// ─────────────────────────────────────────────────────────────────────────────
async function computeSlots(shopId, date, staffId, serviceId, includePast = false, opts = {}) {
  const cfg         = opts.cfg      || await db.getConfig(shopId);
  const bookings    = await db.getBookingsByDate(shopId, date);
  const slotMinutes = cfg.slotDuration || 30;

  let requestedSvc = null;
  if (serviceId) {
    const svcs = opts.services || await db.getServices(shopId);
    requestedSvc = svcs.find(s => s.id === serviceId) || null;
  }

  // Per-staff schedule overrides (if any). Falls back to shop defaults.
  const staffSchedules = opts.staffSchedules || await db.getStaffSchedules(shopId);
  const staffSched = staffSchedules[staffId] || {};

  // Determine the day-of-week in the SHOP's timezone, not the server's local
  // time. Otherwise a server in UTC asked about a date "2025-05-18" might
  // return a different weekday than the shop in Europe/Athens would see at
  // the same instant (especially near midnight).
  const tz = cfg.timezone || 'UTC';
  let dayOfWeek;
  try {
    const wd = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      weekday: 'short',
    }).format(new Date(date + 'T12:00:00Z'));
    const map = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    dayOfWeek = map[wd] != null ? map[wd] : new Date(date + 'T12:00').getDay();
  } catch (e) {
    dayOfWeek = new Date(date + 'T12:00').getDay();
  }
  const isoDay    = dayOfWeek === 0 ? 7 : dayOfWeek;
  const workDays  = staffSched.workingDays || cfg.workingDays || [1,2,3,4,5,6];
  if (!workDays.includes(isoDay)) return [];

  const staffHours = staffSched.workingHours || cfg.workingHours || {};
  const [startH, startM] = (staffHours.start || '09:00').split(':').map(Number);
  const [endH,   endM]   = (staffHours.end   || '19:00').split(':').map(Number);
  const startTotal = startH * 60 + startM;
  const endTotal   = endH   * 60 + endM;

  const staffBookings = bookings.filter(b => b.staffId === staffId && b.status !== 'cancelled');

  const slots = [];
  // Use shop timezone for "is today" rather than UTC, otherwise late-evening
  // requests near midnight can mis-mark the day.
  const todayIso = todayInTz(tz);
  const isToday = date === todayIso;
  // For "is this slot in the past?" we also need the current local time-of-day.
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

app.get('/api/bookings/slots', async (req, res) => {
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

// Find the earliest future available slot for a staff member, scanning forward
// up to `daysAhead` days. Returns { date, time } or null. Used by the
// "Fastest Available" feature on the booking page.
// Accepts pre-fetched cfg/services so a parallel scan across many staff does
// not re-hammer the DB.
async function findNextAvailable(shopId, staffId, serviceId, daysAhead = 14, opts = {}) {
  const cfg = opts.cfg || await db.getConfig(shopId);
  const services = opts.services || await db.getServices(shopId);
  const tz = cfg.timezone || 'UTC';
  let iso = todayInTz(tz);
  for (let i = 0; i < daysAhead; i++) {
    const slots = await computeSlots(shopId, iso, staffId, serviceId, false, { cfg, services });
    const first = slots.find(s => s.available);
    if (first) return { date: iso, time: first.time };
    iso = addDaysInTz(iso, 1, tz);
  }
  return null;
}

// Staff version — includes past times so they can log late walk-ins
app.get('/staff/api/slots', requireStaff, async (req, res) => {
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

// ─────────────────────────────────────────────────────────────────────────────
// BOOKING CREATE — shared helper (used by user + staff manual)
// ─────────────────────────────────────────────────────────────────────────────
const bookingLimiter = rateLimit({ bucket: 'booking', max: 20, windowMs: 5 * 60 * 1000 });

async function createBookingForUser({ shopId, user, serviceId, staffId, date, time, notes, source, bookedBy }) {
  const [svcList, staffList] = await Promise.all([
    db.getServices(shopId),
    db.getStaffList(shopId),
  ]);
  const svc = svcList.find(s => s.id === serviceId);
  const stf = staffList.find(s => s.id === staffId);
  if (!svc) { const e = new Error('Service not found.'); e.code = 'NOT_FOUND'; throw e; }
  if (!stf) { const e = new Error('Staff not found.');   e.code = 'NOT_FOUND'; throw e; }

  // Application-level overlap check (better error message than the DB unique violation)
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
  await db.saveBooking(booking); // DB unique index is the final guarantee
  return { booking, svc, stf };
}

// ─────────────────────────────────────────────────────────────────────────────
// BOOKING – CREATE (user)
// ─────────────────────────────────────────────────────────────────────────────
app.post('/api/bookings', requireUser, bookingLimiter, async (req, res) => {
  try {
    const { serviceId, staffId, date, time, notes } = req.body;
    if (!serviceId || !staffId || !date || !time)
      return res.status(400).json({ error: 'Missing required fields.' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'Invalid date.' });
    if (!/^\d{2}:\d{2}$/.test(time))       return res.status(400).json({ error: 'Invalid time.' });

    const { booking } = await createBookingForUser({
      shopId: req.shopId, user: req.currentUser,
      serviceId, staffId, date, time, notes, source: 'online',
    });

    const [cfg, emailCfg] = await Promise.all([req.getConfigCached(), db.getEmailConfig(req.shopId)]);
    email.sendBookingConfirmation(booking, cfg.businessName, emailCfg)
      .catch(e => console.error('[email] booking confirmation failed:', e.message));

    res.json({ ok: true, bookingId: booking.id });
  } catch (e) {
    if (e.code === 'SLOT_TAKEN') return res.status(409).json({ error: e.message });
    if (e.code === 'NOT_FOUND')  return res.status(404).json({ error: e.message });
    console.error('Create booking error:', e);
    res.status(500).json({ error: 'Booking failed. Please try again.' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// STAFF API — MANUAL BOOKING (phone-in / walk-in / staff booking on behalf)
// Body: {
//   serviceId, staffId, date, time,
//   customerName, customerEmail?, customerPhone?,
//   notes?, sendEmail?,
//   source?            : 'walkin' | 'phone' | 'staff'  (optional explicit source;
//                                                       falls back to inference)
//   matchRealCustomer? : boolean — when the email matches an existing
//                                  registered customer, set this to confirm
//                                  the booking should be attached to them.
// }
// ─────────────────────────────────────────────────────────────────────────────
app.post('/staff/api/bookings', requireStaff, async (req, res) => {
  try {
    const { serviceId, staffId, date, time, customerName, customerEmail, notes, sendEmail } = req.body;
    if (!serviceId || !staffId || !date || !time || !customerName)
      return res.status(400).json({ error: 'serviceId, staffId, date, time, customerName required' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'Invalid date.' });
    if (!/^\d{2}:\d{2}$/.test(time))       return res.status(400).json({ error: 'Invalid time.' });

    // Any staff can book for any other staff in the same shop.
    // The audit trail is preserved via booked_by_staff_id/name.

    let user;
    try {
      user = await db.findOrCreateWalkInUser({
        name:  customerName.trim().slice(0, 100),
        email: customerEmail ? customerEmail.toLowerCase().trim() : null,
        phone: (req.body.customerPhone || '').trim().slice(0, 30) || null,
      }, !!req.body.matchRealCustomer);
    } catch (e) {
      if (e.code === 'EMAIL_OWNED_BY_REAL_USER') {
        // UI can re-submit with matchRealCustomer:true to confirm.
        return res.status(409).json({
          error: e.message,
          code: 'EMAIL_OWNED_BY_REAL_USER',
        });
      }
      throw e;
    }

    // Source: explicit > inferred. Whitelist what we accept from the client.
    const allowedSources = ['walkin', 'phone', 'staff'];
    const explicitSource = allowedSources.includes(req.body.source) ? req.body.source : null;
    const inferredSource = customerEmail ? 'phone' : 'walkin';
    const source = explicitSource || inferredSource;

    const { booking } = await createBookingForUser({
      shopId: req.shopId, user,
      serviceId, staffId, date, time, notes,
      source,
      bookedBy: { id: req.currentStaff.id, name: req.currentStaff.name },
    });

    // Only email if explicitly requested AND we have a real (non-placeholder) email
    if (sendEmail && customerEmail && !db.isPlaceholderEmail(user.email)) {
      const [cfg, emailCfg] = await Promise.all([req.getConfigCached(), db.getEmailConfig(req.shopId)]);
      email.sendBookingConfirmation(booking, cfg.businessName, emailCfg)
        .catch(e => console.error('[email] manual booking confirmation failed:', e.message));
    }

    res.json({ ok: true, bookingId: booking.id });
  } catch (e) {
    if (e.code === 'SLOT_TAKEN') return res.status(409).json({ error: e.message });
    if (e.code === 'NOT_FOUND')  return res.status(404).json({ error: e.message });
    console.error('Staff manual booking error:', e);
    res.status(500).json({ error: 'Booking failed.' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// BOOKING – MY BOOKINGS / CANCEL
// ─────────────────────────────────────────────────────────────────────────────
app.get('/api/bookings/mine', requireUser, async (req, res) => {
  try {
    const [bookings, reviews] = await Promise.all([
      db.getBookingsByUser(req.shopId, req.currentUser.id),
      db.getReviewsByUser(req.shopId, req.currentUser.id),
    ]);
    // Build a lookup: booking_id → review state.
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

async function triggerWaitlistForSlot(shopId, staffId, date, time, baseSlot, hostname) {
  try {
    const [cfg, emailCfg] = await Promise.all([db.getConfig(shopId), db.getEmailConfig(shopId)]);
    // ATOMIC: claim returns rows that are now marked notified=true
    const waiters = await db.claimWaitersForSlot(shopId, staffId, date, time);
    const appUrl  = process.env.APP_URL || 'https://' + hostname;
    const bookUrl = appUrl + '/book';
    // Throttle: send in batches of WAITLIST_EMAIL_CONCURRENCY so we don't
    // open 50 simultaneous SMTP connections when a popular slot frees up.
    const concurrency = Math.max(1, parseInt(process.env.WAITLIST_EMAIL_CONCURRENCY, 10) || 5);
    for (let i = 0; i < waiters.length; i += concurrency) {
      const batch = waiters.slice(i, i + concurrency);
      await Promise.all(batch.map(waiter =>
        email.sendWaitlistAvailable(waiter, baseSlot, bookUrl, cfg.businessName, emailCfg)
          .catch(e => console.error('[email] waitlist available failed for', waiter.userEmail || waiter.id, ':', e.message))
      ));
    }
    if (waiters.length) console.log('[waitlist] Notified', waiters.length, 'waiter(s) for', date, time);
  } catch (e) {
    console.error('[waitlist] Notification error:', e.message);
  }
}

app.delete('/api/bookings/:id', requireUser, async (req, res) => {
  try {
    const booking = await db.getBookingById(req.shopId, req.params.id);
    if (!booking) return res.status(404).json({ error: 'Not found.' });
    if (booking.userId !== req.currentUser.id) return res.status(403).json({ error: 'Forbidden.' });
    if (booking.status === 'cancelled') return res.status(400).json({ error: 'Already cancelled.' });

    await db.updateBooking(req.shopId, { ...booking, status: 'cancelled' });

    const [cfg, emailCfg] = await Promise.all([req.getConfigCached(), db.getEmailConfig(req.shopId)]);
    if (booking.userEmail && !db.isPlaceholderEmail(booking.userEmail)) {
      email.sendBookingCancellation(booking, cfg.businessName, emailCfg)
        .catch(e => console.error('[email] cancellation failed:', e.message));
    }

    // Fire waitlist notifications (atomic claim). Fire-and-forget on purpose,
    // but always attach a .catch so an unhandled rejection can't escape if
    // anything inside throws outside its internal try/catch.
    triggerWaitlistForSlot(req.shopId, booking.staffId, booking.date, booking.time, booking, req.hostname)
      .catch(e => console.error('[waitlist] trigger (user cancel) failed:', e.message));

    res.json({ ok: true });
  } catch (e) {
    console.error('Cancel booking error:', e);
    res.status(500).json({ error: 'Cancel failed.' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// STAFF API – BOOKINGS
// ─────────────────────────────────────────────────────────────────────────────
app.get('/staff/api/bookings', requireStaff, async (req, res) => {
  try {
    const { date, from, to } = req.query;
    let bookings;
    if (from && to)      bookings = await db.getAllBookingsInRange(req.shopId, from, to);
    else if (date)       bookings = await db.getBookingsByDate(req.shopId, date);
    else                 return res.status(400).json({ error: 'date OR (from + to) is required' });

    if (req.currentStaff.role !== 'admin') {
      bookings = bookings.filter(b => b.staffId === req.currentStaff.id);
    }
    res.json(bookings);
  } catch (e) {
    console.error('Staff bookings error:', e);
    res.status(500).json({ error: 'Could not load bookings' });
  }
});

app.patch('/staff/api/bookings/:id', requireStaff, async (req, res) => {
  try {
    const booking = await db.getBookingById(req.shopId, req.params.id);
    if (!booking) return res.status(404).json({ error: 'Not found.' });

    if (req.currentStaff.role !== 'admin' && booking.staffId !== req.currentStaff.id)
      return res.status(403).json({ error: 'Forbidden.' });

    // Whitelist allowed status values
    const allowedStatuses = ['confirmed', 'completed', 'cancelled', 'no-show'];
    const newStatus = req.body.status && allowedStatuses.includes(req.body.status)
      ? req.body.status
      : booking.status;

    // Review-request workflow: when a booking transitions to "completed" AND
    // the staff explicitly opted in via the confirmation popup, mark it so
    // the background scheduler will send the review email ~1h later.
    // Skipped silently for walk-ins with no real email address.
    const transitioningToCompleted = newStatus === 'completed' && booking.status !== 'completed';
    const wantsReview = !!req.body.requestReview;
    const hasRealEmail = booking.userEmail && !db.isPlaceholderEmail(booking.userEmail);
    const patch = {
      ...booking,
      status:    newStatus,
      staffNote: (req.body.staffNote || booking.staffNote || '').slice(0, 500),
    };
    if (transitioningToCompleted && wantsReview && hasRealEmail) {
      patch.reviewRequested = true;
      patch.reviewRequestedAt = new Date().toISOString();
      // Create the pending review row up front so the token exists; if the
      // unique constraint trips (re-mark), we just log and continue.
      try {
        await db.createPendingReview({
          id:         uuidv4(),
          shopId:     req.shopId,
          bookingId:  booking.id,
          staffId:    booking.staffId,
          userId:     booking.userId,
          userName:   booking.userName,
          token:      uuidv4().replace(/-/g, '') + uuidv4().replace(/-/g, ''),
        });
      } catch (e) {
        if (e.code !== 'REVIEW_EXISTS') console.error('[review] create pending err:', e.message);
      }
    }

    await db.updateBooking(req.shopId, patch);

    if (newStatus === 'cancelled' && booking.status !== 'cancelled') {
      // Notify the customer their booking was cancelled by the shop.
      if (hasRealEmail) {
        const [cfg, emailCfg] = await Promise.all([req.getConfigCached(), db.getEmailConfig(req.shopId)]);
        email.sendBookingCancellation(booking, cfg.businessName, emailCfg)
          .catch(e => console.error('[email] staff-cancel notification failed:', e.message));
      }
      triggerWaitlistForSlot(req.shopId, booking.staffId, booking.date, booking.time, booking, req.hostname)
        .catch(e => console.error('[waitlist] trigger (staff cancel) failed:', e.message));
    }

    res.json({ ok: true });
  } catch (e) {
    console.error('Update booking error:', e);
    res.status(500).json({ error: 'Update failed.' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// STAFF API – CUSTOMERS, SERVICES, CONFIG, EMAIL
// ─────────────────────────────────────────────────────────────────────────────
app.get('/staff/api/customers', requireStaff, async (req, res) => {
  try {
    // Admin sees all customers; regular staff sees only their own bookings' customers
    if (req.currentStaff.role === 'admin') {
      res.json(await db.getCustomers(req.shopId));
    } else {
      res.json(await db.getCustomersByStaff(req.shopId, req.currentStaff.id));
    }
  }
  catch (e) {
    console.error('Customers error:', e);
    res.status(500).json({ error: 'Could not load customers' });
  }
});

// Lightweight customer lookup for autocomplete — any staff can search all
// shop customers but only gets name/email/phone (no visit stats).
// Without ?q returns the full contact list; with ?q filters server-side.
app.get('/staff/api/customers/search', requireStaff, async (req, res) => {
  try {
    const all = await db.getCustomers(req.shopId);
    const q = (req.query.q || '').trim().toLowerCase();
    let results = all;
    if (q.length >= 3) {
      results = all.filter(c =>
        (c.name && c.name.toLowerCase().includes(q)) ||
        (c.email && c.email.toLowerCase().includes(q)) ||
        (c.phone && c.phone.includes(q))
      );
    }
    res.json(results.slice(0, 20).map(c => ({ id: c.id, name: c.name, email: c.email, phone: c.phone })));
  } catch (e) {
    console.error('Customer search error:', e);
    res.status(500).json({ error: 'Could not search customers' });
  }
});

app.get('/staff/api/services', requireStaff, async (req, res) => {
  try { res.json(await db.getServices(req.shopId)); }
  catch (e) { res.status(500).json({ error: 'Error' }); }
});
app.put('/staff/api/services', requireAdmin, async (req, res) => {
  try {
    if (!Array.isArray(req.body)) return res.status(400).json({ error: 'Array expected' });
    await db.saveServices(req.shopId, req.body);
    res.json({ ok: true });
  } catch (e) {
    console.error('Save services error:', e);
    res.status(500).json({ error: 'Save failed.' });
  }
});

app.get('/staff/api/staff-list', requireStaff, async (req, res) => {
  try {
    const list = await db.getStaffList(req.shopId);
    res.json(list.map(s => ({ id: s.id, name: s.name, role: s.role })));
  } catch (e) { res.status(500).json({ error: 'Error' }); }
});

app.get('/staff/api/staff-services', requireStaff, async (req, res) => {
  try { res.json(await db.getStaffServices(req.shopId)); }
  catch (e) { res.status(500).json({ error: 'Error' }); }
});
app.put('/staff/api/staff-services', requireAdmin, async (req, res) => {
  try {
    await db.saveStaffServices(req.shopId, req.body);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: 'Save failed.' }); }
});

// ── Delete staff member (admin only) ─────────────────────────────────────
app.delete('/staff/api/staff/:id', requireAdmin, async (req, res) => {
  try {
    const staffId = req.params.id;
    // Prevent admin from deleting themselves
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

// ── Staff stats (admin only) ─────────────────────────────────────────────
app.get('/staff/api/staff-stats', requireAdmin, async (req, res) => {
  try {
    res.json(await db.getStaffStats(req.shopId));
  } catch (e) {
    console.error('Staff stats error:', e);
    res.status(500).json({ error: 'Could not load stats.' });
  }
});

// ── Per-staff schedules (admin only) ─────────────────────────────────────
app.get('/staff/api/staff-schedules', requireStaff, async (req, res) => {
  try { res.json(await db.getStaffSchedules(req.shopId)); }
  catch (e) { res.status(500).json({ error: 'Error' }); }
});
app.put('/staff/api/staff-schedules', requireAdmin, async (req, res) => {
  try {
    await db.saveStaffSchedules(req.shopId, req.body);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: 'Save failed.' }); }
});

app.get('/staff/api/config', requireStaff, async (req, res) => {
  try { res.json(await db.getConfig(req.shopId)); }
  catch (e) { res.status(500).json({ error: 'Error' }); }
});

// Geocode a free-text address via OpenStreetMap Nominatim. Returns
// {lat, lng} or null. Nominatim's usage policy requires a descriptive
// User-Agent; the 1-req-per-second rate limit is irrelevant here since this
// runs once per admin save, not per visitor.
async function geocodeAddress(address) {
  if (!address || !address.trim()) return null;
  try {
    const url = 'https://nominatim.openstreetmap.org/search?format=json&limit=1&q='
      + encodeURIComponent(address.trim());
    const res = await fetch(url, {
      headers: { 'User-Agent': 'BookingSaaS/1.0 (contact: ' + (process.env.APP_URL || 'admin') + ')' },
    });
    if (!res.ok) { console.warn('[geocode] HTTP', res.status, 'for', address); return null; }
    const data = await res.json();
    if (!Array.isArray(data) || !data.length) return null;
    const lat = parseFloat(data[0].lat), lng = parseFloat(data[0].lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return { lat, lng };
  } catch (e) {
    console.error('[geocode] error:', e.message);
    return null;
  }
}

app.put('/staff/api/config', requireAdmin, async (req, res) => {
  try {
    const incoming = req.body || {};
    const existing = await db.getConfig(req.shopId);
    const newAddr = (incoming.address || '').trim();
    const oldAddr = (existing.address || '').trim();

    // Resolve lat/lng with explicit precedence:
    //   1. Admin sent manual coords this save (override; persist as-is)
    //   2. Address unchanged → keep prior lat/lng (no geocoder call)
    //   3. Address changed → re-geocode; null on failure (map hides itself)
    let lat = existing.lat || null;
    let lng = existing.lng || null;
    const manualLat = parseFloat(incoming.lat);
    const manualLng = parseFloat(incoming.lng);
    const hasManual = Number.isFinite(manualLat) && Number.isFinite(manualLng);
    if (hasManual) {
      lat = manualLat; lng = manualLng;
    } else if (newAddr && newAddr !== oldAddr) {
      const coords = await geocodeAddress(newAddr);
      if (coords) { lat = coords.lat; lng = coords.lng; }
      else        { lat = null;       lng = null;       } // failed geocode → clear stale
    } else if (!newAddr) {
      lat = null; lng = null;
    }

    await db.saveConfig(req.shopId, { ...incoming, lat, lng });
    // Echo coords back so the staff UI can show whether geocoding succeeded.
    res.json({ ok: true, lat, lng });
  } catch (e) {
    console.error('Save config error:', e);
    res.status(500).json({ error: 'Save failed.' });
  }
});

// Per-shop email config (Gmail / SMTP per tenant)
app.get('/staff/api/email-config', requireAdmin, async (req, res) => {
  try {
    const cfg = await db.getEmailConfig(req.shopId);
    if (!cfg) return res.json(null);
    // Don't leak the password back
    const { pass, resendKey, ...safe } = cfg;
    res.json({ ...safe, hasPass: !!pass, hasResendKey: !!resendKey });
  } catch (e) { res.status(500).json({ error: 'Error' }); }
});
app.put('/staff/api/email-config', requireAdmin, async (req, res) => {
  try {
    const incoming = req.body || {};
    const existing = (await db.getEmailConfig(req.shopId)) || {};
    // Preserve existing secrets if not re-supplied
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
  } catch (e) {
    console.error('Save email config error:', e);
    res.status(500).json({ error: 'Save failed.' });
  }
});

app.post('/staff/api/email-test', requireAdmin, async (req, res) => {
  const { to } = req.body;
  if (!to) return res.status(400).json({ error: '"to" email address is required.' });
  try {
    const [cfg, emailCfg] = await Promise.all([req.getConfigCached(), db.getEmailConfig(req.shopId)]);
    await email.sendBookingConfirmation({
      userName:        'Test User',
      userEmail:       to,
      serviceName:     'Test Service',
      date:            new Date().toISOString().split('T')[0],
      time:            '10:00',
      staffName:       'Test Staff',
      serviceDuration: 30,
      servicePrice:    0,
      notes:           'This is a test email.',
    }, cfg.businessName, emailCfg);
    res.json({ ok: true, to });
  } catch (e) {
    console.error('[email-test] Error:', e.message);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// WAITLIST – CART-STYLE BATCH JOIN
// Body: { items: [{ serviceId, staffId, date, time }, ...] }
// ─────────────────────────────────────────────────────────────────────────────
const waitlistLimiter = rateLimit({ bucket: 'waitlist', max: 30, windowMs: 10 * 60 * 1000 });

app.post('/api/waitlist/batch', requireUser, waitlistLimiter, async (req, res) => {
  try {
    const { items } = req.body;
    if (!Array.isArray(items) || items.length === 0)
      return res.status(400).json({ error: 'items array required' });
    if (items.length > 20) return res.status(400).json({ error: 'Max 20 items per request' });

    const [svcList, staffList] = await Promise.all([
      db.getServices(req.shopId),
      db.getStaffList(req.shopId),
    ]);
    const svcMap = new Map(svcList.map(s => [s.id, s]));
    const stfMap = new Map(staffList.map(s => [s.id, s]));

    const u = req.currentUser;
    const created = [];
    const skipped = [];

    for (const it of items) {
      if (!it.serviceId || !it.staffId || !it.date || !it.time) {
        skipped.push({ ...it, reason: 'missing-fields' }); continue;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(it.date) || !/^\d{2}:\d{2}$/.test(it.time)) {
        skipped.push({ ...it, reason: 'invalid-format' }); continue;
      }
      const svc = svcMap.get(it.serviceId);
      const stf = stfMap.get(it.staffId);
      if (!svc || !stf) { skipped.push({ ...it, reason: 'not-found' }); continue; }

      const entry = {
        id:          uuidv4(),
        userId:      u.id,
        userName:    u.name,
        userEmail:   u.email,
        serviceId:   svc.id,
        serviceName: svc.name_en,
        staffId:     stf.id,
        staffName:   stf.name,
        date:        it.date,
        time:        it.time,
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
      email.sendWaitlistBatchConfirmation(u, created, cfg.businessName, emailCfg)
        .catch(e => console.error('[email] waitlist batch confirm failed:', e.message));
    }

    res.json({ ok: true, created: created.length, skipped });
  } catch(e) {
    console.error('Waitlist batch error:', e);
    res.status(500).json({ error: 'Could not join waitlist.' });
  }
});

// Legacy single-add endpoint (kept for back-compat)
app.post('/api/waitlist', requireUser, waitlistLimiter, async (req, res) => {
  try {
    const { serviceId, staffId, date, time } = req.body;
    if (!serviceId || !staffId || !date || !time)
      return res.status(400).json({ error: 'Missing fields.' });

    const [svcList, staffList] = await Promise.all([
      db.getServices(req.shopId), db.getStaffList(req.shopId),
    ]);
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
    email.sendWaitlistConfirmation(entry, entry, cfg.businessName, emailCfg)
      .catch(e => console.error('[email] waitlist confirmation failed:', e.message));

    res.json({ ok: true });
  } catch(e) {
    console.error('Waitlist join error:', e);
    res.status(500).json({ error: 'Could not join waitlist.' });
  }
});

app.get('/api/waitlist/mine', requireUser, async (req, res) => {
  try { res.json(await db.getWaitlistByUser(req.shopId, req.currentUser.id)); }
  catch(e) { res.status(500).json({ error: 'Could not load waitlist.' }); }
});

app.delete('/api/waitlist/:id', requireUser, async (req, res) => {
  try {
    await db.removeFromWaitlist(req.shopId, req.params.id, req.currentUser.id);
    res.json({ ok: true });
  } catch(e) {
    res.status(500).json({ error: 'Could not remove from waitlist.' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// REVIEWS — public submission (token-based, no auth) + staff-side listing
// ─────────────────────────────────────────────────────────────────────────────
const reviewSubmitLimiter = rateLimit({ bucket: 'review-submit', max: 30, windowMs: 10 * 60 * 1000 });

// Fetch the pending review by token so the form can prefill (staff + service).
// Returns minimal info so the token doesn't leak booking details.
app.get('/api/reviews/by-token/:token', async (req, res) => {
  try {
    const token = String(req.params.token || '').slice(0, 100);
    if (!token) return res.status(400).json({ error: 'Token required' });
    const review = await db.getReviewByToken(token);
    if (!review) return res.status(404).json({ error: 'Invalid or expired link.' });
    if (review.submittedAt) return res.status(410).json({ error: 'Review already submitted.' });

    const booking = await db.getBookingById(review.shopId, review.bookingId);
    res.json({
      staffName:   booking ? booking.staffName  : null,
      serviceName: booking ? booking.serviceName: null,
      date:        booking ? booking.date       : null,
      userName:    review.userName,
    });
  } catch (e) {
    console.error('Review fetch error:', e);
    res.status(500).json({ error: 'Could not load review' });
  }
});

app.post('/api/reviews/submit', reviewSubmitLimiter, async (req, res) => {
  try {
    const { token, rating, comment } = req.body || {};
    if (!token) return res.status(400).json({ error: 'Token required' });
    const r = Number(rating);
    if (!Number.isFinite(r) || r < 1 || r > 5) return res.status(400).json({ error: 'Rating must be 1-5' });
    const c = String(comment || '').slice(0, 300);

    const existing = await db.getReviewByToken(String(token));
    if (!existing) return res.status(404).json({ error: 'Invalid or expired link.' });
    if (existing.submittedAt) return res.status(410).json({ error: 'Review already submitted.' });

    await db.submitReview(String(token), r, c);
    res.json({ ok: true });
  } catch (e) {
    console.error('Review submit error:', e);
    res.status(500).json({ error: 'Submit failed' });
  }
});

// Public listing of submitted reviews for a staff member (used by booking flow + staff profile)
app.get('/api/staff/:staffId/reviews', async (req, res) => {
  try {
    const [reviews, stats] = await Promise.all([
      db.getStaffReviews(req.shopId, req.params.staffId, 20),
      db.getStaffReviewStats(req.shopId, req.params.staffId),
    ]);
    res.json({ stats, reviews });
  } catch (e) {
    console.error('Staff reviews error:', e);
    res.status(500).json({ error: 'Could not load reviews' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// IN-APP REVIEW FLOW (logged-in customer reviewing their own past booking)
// Differs from the token-based public flow: no email link needed.
// ─────────────────────────────────────────────────────────────────────────────

// GET /api/bookings/mine/:id/review-status
// Returns: { canReview: bool, alreadySubmitted: bool, review?: {rating, comment} }
app.get('/api/bookings/mine/:id/review-status', requireUser, async (req, res) => {
  try {
    const booking = await db.getBookingById(req.shopId, req.params.id);
    if (!booking) return res.status(404).json({ error: 'Not found.' });
    if (booking.userId !== req.currentUser.id) return res.status(403).json({ error: 'Forbidden.' });
    const canReview = booking.status === 'completed';
    const existing = await db.getReviewByBookingId(req.shopId, booking.id);
    res.json({
      canReview,
      alreadySubmitted: !!(existing && existing.submittedAt),
      review: existing && existing.submittedAt
        ? { rating: existing.rating, comment: existing.comment }
        : null,
    });
  } catch (e) {
    console.error('Review status error:', e);
    res.status(500).json({ error: 'Could not load review status' });
  }
});

// POST /api/bookings/mine/:id/review  Body: { rating: 1-5, comment? }
// Get-or-creates the review row for the user's own completed booking, then
// submits it. Uses the existing submitReview() pipeline (same validation,
// same uniqueness guarantees).
app.post('/api/bookings/mine/:id/review', requireUser, reviewSubmitLimiter, async (req, res) => {
  try {
    const { rating, comment } = req.body || {};
    const r = Number(rating);
    if (!Number.isFinite(r) || r < 1 || r > 5) return res.status(400).json({ error: 'Rating must be 1-5' });
    const c = String(comment || '').slice(0, 300);

    const booking = await db.getBookingById(req.shopId, req.params.id);
    if (!booking) return res.status(404).json({ error: 'Not found.' });
    if (booking.userId !== req.currentUser.id) return res.status(403).json({ error: 'Forbidden.' });
    if (booking.status !== 'completed') return res.status(400).json({ error: 'You can only review completed bookings.' });

    // Guard against re-submission.
    const existingReview = await db.getReviewByBookingId(req.shopId, booking.id);
    if (existingReview && existingReview.submittedAt) {
      return res.status(409).json({ error: 'Review already submitted.' });
    }

    // Get-or-create the row, then submit via the same path used by the email link.
    const review = await db.getOrCreateReviewForBooking(booking);
    await db.submitReview(review.token, r, c);
    res.json({ ok: true });
  } catch (e) {
    if (e.code === 'BAD_RATING') return res.status(400).json({ error: e.message });
    console.error('In-app review submit error:', e);
    res.status(500).json({ error: 'Submit failed' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// REVIEW EMAIL SCHEDULER
// Polls every REVIEW_EMAIL_POLL_MINUTES (default 5) for bookings flagged
// review_requested where the request landed ≥ REVIEW_EMAIL_DELAY_MINUTES
// (default 60) ago and no review email has been sent yet. Sends one email per
// distinct shop+booking. Idempotent: marks review_email_sent_at after send.
// Per-shop email config is honoured (multi-tenant).
// ─────────────────────────────────────────────────────────────────────────────
const REVIEW_EMAIL_DELAY_MINUTES = parseInt(process.env.REVIEW_EMAIL_DELAY_MINUTES) || 60;
const REVIEW_EMAIL_POLL_MINUTES  = parseInt(process.env.REVIEW_EMAIL_POLL_MINUTES)  || 5;
const REVIEW_EMAIL_MAX_ATTEMPTS  = parseInt(process.env.REVIEW_EMAIL_MAX_ATTEMPTS)  || 5;

async function runReviewEmailJob() {
  try {
    const due = await db.getBookingsPendingReviewEmail(REVIEW_EMAIL_DELAY_MINUTES, REVIEW_EMAIL_MAX_ATTEMPTS);
    if (!due.length) return;
    console.log('[review-job] Processing', due.length, 'pending review email(s)');

    // Group by shop so we resolve config once per shop.
    const byShop = new Map();
    for (const b of due) {
      if (!byShop.has(b.shopId)) byShop.set(b.shopId, []);
      byShop.get(b.shopId).push(b);
    }

    const appUrl = process.env.APP_URL || '';
    for (const [shopId, bookings] of byShop) {
      let cfg, emailCfg;
      try {
        [cfg, emailCfg] = await Promise.all([db.getConfig(shopId), db.getEmailConfig(shopId)]);
      } catch (e) {
        console.error('[review-job] config load failed for', shopId, e.message);
        continue;
      }
      for (const booking of bookings) {
        try {
          // Find the pending review row to get the token.
          const reviewRow = await db.getClient()
            .from('reviews').select('token, submitted_at')
            .eq('shop_id', shopId).eq('booking_id', booking.id).maybeSingle();
          const token = reviewRow.data ? reviewRow.data.token : null;
          if (!token) {
            // No pending review row — mark email-sent so we don't retry forever
            await db.updateBooking(shopId, { ...booking, reviewEmailSentAt: new Date().toISOString() });
            continue;
          }
          if (reviewRow.data && reviewRow.data.submitted_at) {
            // User already submitted (e.g. via in-app review) — skip and mark done
            await db.updateBooking(shopId, { ...booking, reviewEmailSentAt: new Date().toISOString() });
            continue;
          }
          const reviewUrl = (appUrl || '').replace(/\/$/, '') + '/review?token=' + encodeURIComponent(token);
          await email.sendReviewRequest(booking, reviewUrl, cfg.businessName, emailCfg);
          await db.updateBooking(shopId, { ...booking, reviewEmailSentAt: new Date().toISOString() });
          console.log('[review-job] Sent review email for booking', booking.id);
        } catch (e) {
          // Bump attempts. Once it hits REVIEW_EMAIL_MAX_ATTEMPTS the
          // getBookingsPendingReviewEmail filter will exclude it from future runs.
          const nextAttempts = (booking.reviewEmailAttempts || 0) + 1;
          console.error('[review-job] Send failed for booking', booking.id,
            '(attempt', nextAttempts, '/', REVIEW_EMAIL_MAX_ATTEMPTS + '):', e.message);
          try {
            await db.updateBooking(shopId, { ...booking, reviewEmailAttempts: nextAttempts });
          } catch (e2) {
            console.error('[review-job] Could not bump attempts for', booking.id, e2.message);
          }
        }
      }
    }
  } catch (e) {
    console.error('[review-job] Top-level error:', e.message);
  }
}

// Kick off the scheduler. Use unref so it doesn't block process exit during tests.
if (process.env.NODE_ENV !== 'test') {
  setInterval(runReviewEmailJob, REVIEW_EMAIL_POLL_MINUTES * 60 * 1000).unref();
  // Also run once at startup (delayed) so newly-deployed instances catch up.
  setTimeout(runReviewEmailJob, 30 * 1000).unref();
}

// ─────────────────────────────────────────────────────────────────────────────
// PAGE ROUTES
// ─────────────────────────────────────────────────────────────────────────────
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
app.get('/review',      servePublic('review.html')); // public review submission page (token-based)

// ─────────────────────────────────────────────────────────────────────────────
// 404 + ERROR
// ─────────────────────────────────────────────────────────────────────────────
app.use((req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

app.listen(PORT, () => {
  console.log(`🚀 Booking SaaS running on port ${PORT}`);
  console.log(`   Default shop: ${process.env.SHOP_ID || 'demo-shop'}`);
  console.log(`   Mode: ${IS_PROD ? 'PRODUCTION' : 'development'}`);
});
