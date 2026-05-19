require('dotenv').config();

const express        = require('express');
const session        = require('express-session');
const helmet         = require('helmet');
const cors           = require('cors');
const bcrypt         = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const path           = require('path');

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

if (IS_PROD) app.set('trust proxy', 1);

function todayInTz(timezone) {
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || 'UTC',
      year: 'numeric', month: '2-digit', day: '2-digit',
    });
    return fmt.format(new Date());
  } catch (e) {
    return new Date().toISOString().split('T')[0];
  }
}

function addDaysInTz(isoDate, days, timezone) {
  const [y, m, d] = isoDate.split('-').map(Number);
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

// Fire-and-forget: notify a staff member by email about a booking event,
// if their staff record has an email address set. Never throws.
async function notifyStaffByEmail(shopId, staffId, eventType, booking) {
  try {
    const staff = await db.getStaffById(shopId, staffId);
    if (!staff || !staff.email) return;
    const [cfg, emailCfg] = await Promise.all([db.getConfig(shopId), db.getEmailConfig(shopId)]);
    const subjPrefix = ({
      new_booking:    'New Booking',
      cancelled:      'Booking Cancelled',
      status_changed: 'Booking Updated',
      waitlist_joined:'New Waitlist Entry',
    })[eventType] || 'Booking Update';
    // Reuse the existing customer email layout, but addressed to staff.
    // We piggy-back on sendBookingConfirmation's template structure by passing
    // a synthetic booking with userName=staff name + a notes preface.
    const staffBooking = {
      ...booking,
      userName:  staff.name,
      userEmail: staff.email,
      notes:     `[${subjPrefix}] Customer: ${booking.userName || '—'}${booking.userPhone ? ' · ' + booking.userPhone : ''}${booking.notes ? '\nNote: ' + booking.notes : ''}`,
    };
    if (eventType === 'cancelled') {
      await email.sendBookingCancellation(staffBooking, cfg.businessName + ' (Staff)', emailCfg);
    } else {
      await email.sendBookingConfirmation(staffBooking, cfg.businessName + ' (Staff)', emailCfg);
    }
  } catch (e) {
    console.error('[email] staff notify failed:', e.message);
  }
}

app.use(async (req, res, next) => {
  req.shopId =
    req.headers['x-shop-id'] ||
    req.query.shopId          ||
    process.env.SHOP_ID       ||
    'demo-shop';
  next();
});
app.use(attachReqCache);

app.use(helmet({ contentSecurityPolicy: false }));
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

// ── CSRF (double-submit cookie pattern) ───────────────────────────────────
// On each request: parse cookies, ensure the session has a CSRF token,
// mirror it to a readable cookie so the client JS can echo it back in
// `x-csrf-token`. On state-changing requests: require header to match.
// Exempt: auth endpoints (no session yet) and Google OAuth callback.
const crypto = require('crypto');
const CSRF_COOKIE = 'csrf_token';
const CSRF_EXEMPT = new Set([
  '/auth/login',
  '/auth/register',
  '/auth/logout',
  '/staff/login',
  '/auth/google',
  '/auth/google/callback',
  '/api/reviews/submit',   // token-gated already (one-time URL)
]);
// 1. Lightweight cookie parser — runs before CSRF middleware reads req.cookies.
//    Avoids pulling in cookie-parser just for one cookie.
app.use((req, _res, next) => {
  if (!req.cookies) {
    req.cookies = {};
    const raw = req.headers.cookie || '';
    raw.split(';').forEach(p => {
      const i = p.indexOf('=');
      if (i > 0) req.cookies[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
    });
  }
  next();
});
// 2. Issue / refresh the CSRF token (paired with the session).
app.use((req, res, next) => {
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(24).toString('hex');
  }
  // Mirror to a JS-readable cookie. NOT httpOnly — the whole point is the
  // browser's JS reads it and echoes it in a header.
  if (req.cookies[CSRF_COOKIE] !== req.session.csrfToken) {
    res.cookie(CSRF_COOKIE, req.session.csrfToken, {
      httpOnly: false,
      secure:   IS_PROD,
      sameSite: 'lax',
      maxAge:   7 * 24 * 60 * 60 * 1000,
    });
  }
  next();
});
// 3. Enforce on state-changing requests.
app.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  if (CSRF_EXEMPT.has(req.path)) return next();
  const header = req.headers['x-csrf-token'];
  if (!header || header !== req.session.csrfToken) {
    return res.status(403).json({ error: 'CSRF token invalid or missing.' });
  }
  next();
});

app.use(express.static(path.join(__dirname, 'public')));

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
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of rlBuckets) if (v.resetAt < now) rlBuckets.delete(k);
}, 60 * 60 * 1000).unref();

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
          // Don't propagate marketingConsent here — leave it as DB has it.
          // (saveUser only writes the column if marketingConsent is explicitly defined.)
          const consentBackup = user.marketingConsent;
          delete user.marketingConsent;
          await db.saveUser(user);
          user.marketingConsent = consentBackup;
        } else {
          user = {
            id:        uuidv4(),
            name:      profile.displayName,
            email:     profile.emails[0].value.toLowerCase(),
            password:  null,
            googleId:  profile.id,
            avatar:    profile.photos?.[0]?.value || null,
            provider:  'google',
            marketingConsent: false,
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
      if (!req.user.phone) {
        return res.redirect('/complete-profile?next=' + encodeURIComponent(redirect));
      }
      res.redirect(redirect);
    });
}

function requireUser(req, res, next) {
  const u = req.session.user || req.user;
  if (!u) return res.status(401).json({ error: 'Unauthorized' });
  req.currentUser = u;
  next();
}
function requireStaff(req, res, next) {
  if (!req.session.staff) return res.status(401).json({ error: 'Staff auth required' });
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

const authLimiter = rateLimit({ bucket: 'auth', max: 10, windowMs: 15 * 60 * 1000 });

app.post('/auth/register', authLimiter, async (req, res) => {
  try {
    const { name, email: rawEmail, password, phone, marketingConsent } = req.body;
    if (!name || !rawEmail || !password) return res.status(400).json({ error: 'All fields required.' });
    if (password.length < 8) return res.status(400).json({ error: 'Password must be 8+ characters.' });
    if (password.length > 200) return res.status(400).json({ error: 'Password too long.' });

    const email_lc = rawEmail.toLowerCase().trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email_lc))
      return res.status(400).json({ error: 'Invalid email.' });

    const existing = await db.getUserByEmail(email_lc);
    if (existing) return res.status(409).json({ error: 'Email already registered.' });

    const phone_clean = (phone || '').trim().slice(0, 30) || null;
    const user = {
      id:        uuidv4(),
      name:      name.trim().slice(0, 100),
      email:     email_lc,
      phone:     phone_clean,
      password:  await bcrypt.hash(password, 12),
      googleId:  null,
      avatar:    null,
      provider:  'local',
      marketingConsent: !!marketingConsent,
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
  try {
    const fresh = await db.getUserById(u.id);
    if (fresh) {
      req.session.user = fresh;
      return res.json({
        id: fresh.id, name: fresh.name, email: fresh.email,
        phone: fresh.phone, avatar: fresh.avatar, provider: fresh.provider,
        marketingConsent: fresh.marketingConsent || false,
      });
    }
  } catch (e) { console.error('/api/me fetch error:', e); }
  res.json({ id: u.id, name: u.name, email: u.email,
             phone: u.phone || null, avatar: u.avatar, provider: u.provider });
});

app.put('/api/me', requireUser, async (req, res) => {
  try {
    const { name, phone, marketingConsent } = req.body;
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
    if (typeof marketingConsent === 'boolean') {
      update.marketingConsent = marketingConsent;
    }
    await db.updateUserFields(req.currentUser.id, update);
    const fresh = await db.getUserById(req.currentUser.id);
    if (fresh) req.session.user = fresh;
    res.json({ ok: true });
  } catch (e) {
    console.error('Profile update error:', e);
    res.status(500).json({ error: 'Update failed.' });
  }
});

app.get('/api/health', async (req, res) => {
  try {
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
        const ok = await bcrypt.compare(key, s.auth_key_hash);
        if (ok) { matched = s; break; }
      } else if (s.auth_key && s.auth_key === key) {
        const hash = await bcrypt.hash(key, 12);
        await db.updateStaffAuthHash(s.id, hash);
        matched = s; break;
      }
    }

    if (!matched) {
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

app.get('/api/bookings/services', async (req, res) => {
  try { res.json(await db.getServices(req.shopId)); }
  catch (e) {
    console.error('Services error:', e);
    res.status(500).json({ error: 'Could not load services' });
  }
});

app.get('/api/bookings/staff', async (req, res) => {
  try {
    const { serviceId } = req.query;
    let staffList = await db.getStaffWithLocations(req.shopId);

    if (serviceId) {
      const assignments = await db.getStaffServices(req.shopId);
      staffList = staffList.filter(s => (assignments[s.id] || []).includes(serviceId));
    }

    let nextAvailMap = {};
    let reviewStatsMap = {};
    let staffSchedules = {};
    if (serviceId && staffList.length) {
      const [cfg, services, _schedules] = await Promise.all([
        req.getConfigCached(), req.getServicesCached(), db.getStaffSchedules(req.shopId),
      ]);
      staffSchedules = _schedules || {};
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

    const safe = staffList.map(s => {
      // Per-stylist schedule (workingDays, workingHours) so the booking
      // calendar can cross out dates where this stylist doesn't work.
      const sched = staffSchedules ? (staffSchedules[s.id] || {}) : {};
      return {
        id:          s.id,
        name:        s.name,
        role:        s.role || 'staff',
        title_en:    s.title_en || s.title || null,
        title_el:    s.title_el || null,
        photo:       s.photo    || null,
        specialties: s.specialties || [],
        email:       s.email    || null,
        locationId:  s.locationId || null,
        location:    s.location || null,
        nextAvailable: nextAvailMap[s.id] || null,
        rating:        reviewStatsMap[s.id] ? reviewStatsMap[s.id].avg : null,
        reviewCount:   reviewStatsMap[s.id] ? reviewStatsMap[s.id].count : 0,
        // Schedule data consumed by the booking calendar to grey-out dates:
        workingDays:   sched.workingDays || null,
        timeOff:       sched.timeOff     || null,
      };
    });
    res.json(safe);
  } catch (e) {
    console.error('Staff list error:', e);
    res.status(500).json({ error: 'Could not load staff' });
  }
});

async function computeSlots(shopId, date, staffId, serviceId, includePast = false, opts = {}) {
  const cfg         = opts.cfg      || await db.getConfig(shopId);
  const bookings    = await db.getBookingsByDate(shopId, date);
  const slotMinutes = cfg.slotDuration || 30;

  let requestedSvc = null;
  if (serviceId) {
    const svcs = opts.services || await db.getServices(shopId);
    requestedSvc = svcs.find(s => s.id === serviceId) || null;
  }

  const staffSchedules = opts.staffSchedules || await db.getStaffSchedules(shopId);
  const staffSched = staffSchedules[staffId] || {};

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
  const todayIso = todayInTz(tz);
  const isToday = date === todayIso;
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

  // Email the staff member if they have an address configured (fire-and-forget)
  notifyStaffByEmail(shopId, booking.staffId, 'new_booking', booking)
    .catch(e => console.error('[email] staff new-booking notify failed:', e.message));
  
  return { booking, svc, stf };
}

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

app.post('/staff/api/bookings', requireStaff, async (req, res) => {
  try {
    const { serviceId, staffId, date, time, customerName, customerEmail, notes, sendEmail } = req.body;
    if (!serviceId || !staffId || !date || !time || !customerName)
      return res.status(400).json({ error: 'serviceId, staffId, date, time, customerName required' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'Invalid date.' });
    if (!/^\d{2}:\d{2}$/.test(time))       return res.status(400).json({ error: 'Invalid time.' });

    let user;
    try {
      user = await db.findOrCreateWalkInUser({
        name:  customerName.trim().slice(0, 100),
        email: customerEmail ? customerEmail.toLowerCase().trim() : null,
        phone: (req.body.customerPhone || '').trim().slice(0, 30) || null,
      }, !!req.body.matchRealCustomer);
    } catch (e) {
      if (e.code === 'EMAIL_OWNED_BY_REAL_USER') {
        return res.status(409).json({
          error: e.message,
          code: 'EMAIL_OWNED_BY_REAL_USER',
        });
      }
      throw e;
    }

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

app.get('/api/bookings/mine', requireUser, async (req, res) => {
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

async function triggerWaitlistForSlot(shopId, staffId, date, time, baseSlot, hostname) {
  try {
    const [cfg, emailCfg] = await Promise.all([db.getConfig(shopId), db.getEmailConfig(shopId)]);
    const waiters = await db.claimWaitersForSlot(shopId, staffId, date, time);
    const appUrl  = process.env.APP_URL || 'https://' + hostname;
    const bookUrl = appUrl + '/book';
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

    // Notify the assigned staff by email + in-app
    notifyStaffByEmail(req.shopId, booking.staffId, 'cancelled', booking)
      .catch(e => console.error('[email] staff cancel notify failed:', e.message));
    db.createNotification(req.shopId, booking.staffId, 'booking_cancelled', {
      bookingId: booking.id, customerName: booking.userName,
      service: booking.serviceName, date: booking.date, time: booking.time,
    }).catch(e => console.error('[notification] cancel failed:', e.message));

    triggerWaitlistForSlot(req.shopId, booking.staffId, booking.date, booking.time, booking, req.hostname)
      .catch(e => console.error('[waitlist] trigger (user cancel) failed:', e.message));

    res.json({ ok: true });
  } catch (e) {
    console.error('Cancel booking error:', e);
    res.status(500).json({ error: 'Cancel failed.' });
  }
});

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

app.get('/staff/api/waitlist', requireStaff, async (req, res) => {
  try {
    let waitlist = await db.getWaitlistByShop(req.shopId);
    if (req.currentStaff.role !== 'admin') {
      waitlist = waitlist.filter(w => w.staffId === req.currentStaff.id);
    }
    // Enrich with phone numbers: the waitlist table doesn't store phone,
    // but we can look it up from the user's most recent booking or from
    // their user record. We batch-fetch once to stay efficient.
    if (waitlist.length) {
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
            if (row.user_phone && !phoneLookup[row.user_id]) {
              phoneLookup[row.user_id] = row.user_phone;
            }
          }
        } catch (_e) { /* phone lookup is best-effort */ }
      }
      waitlist = waitlist.map(w => ({
        ...w,
        userPhone: phoneLookup[w.userId] || null,
      }));
    }
    res.json(waitlist);
  } catch (e) {
    console.error('Waitlist fetch error:', e);
    res.status(500).json({ error: 'Could not load waitlist' });
  }
});

// Staff: delete a waitlist entry (admin or the assigned stylist).
app.delete('/staff/api/waitlist/:id', requireStaff, async (req, res) => {
  try {
    const { error } = await db.getClient().from('waitlist').delete()
      .eq('shop_id', req.shopId).eq('id', req.params.id);
    if (error) throw error;
    res.json({ ok: true });
  } catch (e) {
    console.error('Waitlist delete error:', e);
    res.status(500).json({ error: 'Could not remove entry' });
  }
});

// Staff: persist a new ordering for the waitlist. The client sends
// [{ id, position }, …] and we update a `position` column. If the column
// doesn't exist yet we use `created_at` as a proxy by writing timestamps
// that match the desired order (seconds apart) — this works because the
// getWaitlistByShop query orders by date+time+created_at.
app.put('/staff/api/waitlist/order', requireStaff, async (req, res) => {
  try {
    const items = req.body;
    if (!Array.isArray(items)) return res.status(400).json({ error: 'Array expected' });
    // Try direct position update first (if column exists)
    for (const item of items) {
      // Fallback: update created_at so default ordering reflects the new order.
      // We space items 1 second apart starting from a fixed epoch.
      const epoch = new Date('2020-01-01T00:00:00Z');
      epoch.setSeconds(epoch.getSeconds() + (item.position || 0));
      await db.getClient().from('waitlist')
        .update({ created_at: epoch.toISOString() })
        .eq('shop_id', req.shopId).eq('id', item.id);
    }
    res.json({ ok: true });
  } catch (e) {
    console.error('Waitlist reorder error:', e);
    res.status(500).json({ error: 'Could not save order' });
  }
});

app.patch('/staff/api/bookings/:id', requireStaff, async (req, res) => {
  try {
    const booking = await db.getBookingById(req.shopId, req.params.id);
    if (!booking) return res.status(404).json({ error: 'Not found.' });

    if (req.currentStaff.role !== 'admin' && booking.staffId !== req.currentStaff.id)
      return res.status(403).json({ error: 'Forbidden.' });

    const allowedStatuses = ['confirmed', 'completed', 'cancelled', 'no-show'];
    const newStatus = req.body.status && allowedStatuses.includes(req.body.status)
      ? req.body.status
      : booking.status;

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

    // Create notification for status change
    if (newStatus !== booking.status) {
      try {
        await db.createNotification(req.shopId, booking.staffId, 'booking_updated', {
          bookingId: booking.id,
          customerName: booking.userName,
          service: booking.serviceName,
          date: booking.date,
          time: booking.time,
          oldStatus: booking.status,
          newStatus: newStatus,
        });
      } catch (e) { console.error('[notification] status change failed:', e.message); }
    }

    if (newStatus === 'cancelled' && booking.status !== 'cancelled') {
      if (hasRealEmail) {
        const [cfg, emailCfg] = await Promise.all([req.getConfigCached(), db.getEmailConfig(req.shopId)]);
        email.sendBookingCancellation(booking, cfg.businessName, emailCfg)
          .catch(e => console.error('[email] staff-cancel notification failed:', e.message));
      }
      // Email assigned staff that THEIR booking got cancelled
      notifyStaffByEmail(req.shopId, booking.staffId, 'cancelled', booking)
        .catch(e => console.error('[email] staff cancel-by-staff notify failed:', e.message));

      triggerWaitlistForSlot(req.shopId, booking.staffId, booking.date, booking.time, booking, req.hostname)
        .catch(e => console.error('[waitlist] trigger (staff cancel) failed:', e.message));
    }

    res.json({ ok: true });
  } catch (e) {
    console.error('Update booking error:', e);
    res.status(500).json({ error: 'Update failed.' });
  }
});

app.get('/staff/api/customers', requireStaff, async (req, res) => {
  try {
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
    const list = await db.getStaffWithLocations(req.shopId);
    res.json(list.map(s => ({ 
      id: s.id, name: s.name, role: s.role, photo: s.photo,
      email: s.email, locationId: s.locationId, location: s.location 
    })));
  } catch (e) { 
    console.error('Staff list error:', e);
    res.status(500).json({ error: 'Error' }); 
  }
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

app.delete('/staff/api/staff/:id', requireAdmin, async (req, res) => {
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

app.get('/staff/api/staff-stats', requireAdmin, async (req, res) => {
  try {
    res.json(await db.getStaffStats(req.shopId));
  } catch (e) {
    console.error('Staff stats error:', e);
    res.status(500).json({ error: 'Could not load stats.' });
  }
});

app.get('/staff/api/staff-schedules', requireStaff, async (req, res) => {
  try {
    const allSchedules = await db.getStaffSchedules(req.shopId);
    if (req.currentStaff.role === 'admin') {
      res.json(allSchedules);
    } else {
      const ownSchedule = allSchedules[req.currentStaff.id] || {};
      res.json({ [req.currentStaff.id]: ownSchedule });
    }
  }
  catch (e) { res.status(500).json({ error: 'Error' }); }
});

app.put('/staff/api/staff-schedules', requireStaff, async (req, res) => {
  try {
    const allSchedules = await db.getStaffSchedules(req.shopId);
    if (req.currentStaff.role === 'admin') {
      await db.saveStaffSchedules(req.shopId, req.body);
    } else {
      const staffId = req.currentStaff.id;
      const newSchedule = req.body[staffId];
      if (!newSchedule) {
        return res.status(400).json({ error: 'Invalid schedule data' });
      }
      const updated = { ...allSchedules, [staffId]: newSchedule };
      await db.saveStaffSchedules(req.shopId, updated);
    }
    res.json({ ok: true });
  } catch (e) { 
    console.error('Save schedule error:', e);
    res.status(500).json({ error: 'Save failed.' }); 
  }
});

app.get('/staff/api/config', requireStaff, async (req, res) => {
  try { res.json(await db.getConfig(req.shopId)); }
  catch (e) { res.status(500).json({ error: 'Error' }); }
});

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
      else        { lat = null;       lng = null;       }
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

app.get('/staff/api/email-config', requireAdmin, async (req, res) => {
  try {
    const cfg = await db.getEmailConfig(req.shopId);
    if (!cfg) return res.json(null);
    const { pass, resendKey, ...safe } = cfg;
    res.json({ ...safe, hasPass: !!pass, hasResendKey: !!resendKey });
  } catch (e) { res.status(500).json({ error: 'Error' }); }
});
app.put('/staff/api/email-config', requireAdmin, async (req, res) => {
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

app.get('/staff/api/locations', requireStaff, async (req, res) => {
  try {
    const locations = await db.getLocations(req.shopId);
    res.json(locations);
  } catch (err) {
    if (err.message?.includes('relation "locations" does not exist')) {
      return res.status(501).json({ error: 'Locations feature not available' });
    }
    console.error('[locations GET]', err);
    res.status(500).json({ error: err.message });
  }
});

// Public read-only — booking page lists staff locations to customers.
// Returns only display-safe fields (no admin fields like maps_url manual).
app.get('/api/locations', async (req, res) => {
  try {
    const locations = await db.getLocations(req.shopId);
    res.json(locations.map(l => ({
      id: l.id, name: l.name, address: l.address || '', phone: l.phone || null,
    })));
  } catch (err) {
    // Graceful: missing table → empty list, customer just sees no location chip
    res.json([]);
  }
});

app.put('/staff/api/locations', requireAdmin, async (req, res) => {
  try {
    await db.saveLocations(req.shopId, req.body);
    res.json({ success: true });
  } catch (err) {
    console.error('[locations PUT]', err);
    res.status(500).json({ error: err.message });
  }
});

app.put('/staff/api/staff/:staffId/profile', requireStaff, async (req, res) => {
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

app.get('/staff/api/notifications', requireStaff, async (req, res) => {
  try {
    const notifications = await db.getNotifications(req.shopId, req.currentStaff.id);
    res.json(notifications);
  } catch (err) {
    console.error('[notifications GET]', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/staff/api/notifications/read', requireStaff, async (req, res) => {
  try {
    await db.markNotificationsRead(req.shopId, req.currentStaff.id);
    res.json({ success: true });
  } catch (err) {
    console.error('[notifications read]', err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/staff/api/notifications/unread-count', requireStaff, async (req, res) => {
  try {
    const count = await db.getUnreadNotificationCount(req.shopId, req.currentStaff.id);
    res.json({ count });
  } catch (err) {
    console.error('[notifications count]', err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/staff/api/analytics', requireAdmin, async (req, res) => {
  try {
    const { from, to } = req.query;
    if (!from || !to) return res.status(400).json({ error: 'from and to dates required' });
    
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
    const byDow = [0,0,0,0,0,0,0];
    const byHour = {};
    const uniqueCustomers = new Set();
    const weeklyData = {};
    
    bookings.forEach(b => {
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
        byStaff[b.staffId] = { name: staff?.name || b.staffName, bookings: 0, revenue: 0, completed: 0, cancelled: 0 };
      }
      byStaff[b.staffId].bookings++;
      if (b.status !== 'cancelled') byStaff[b.staffId].revenue += Number(b.servicePrice) || 0;
      if (b.status === 'completed') byStaff[b.staffId].completed++;
      if (b.status === 'cancelled') byStaff[b.staffId].cancelled++;
      
      if (!byService[b.serviceId]) {
        const svc = services.find(s => s.id === b.serviceId);
        byService[b.serviceId] = { name: svc?.name_en || b.serviceName, count: 0, revenue: 0 };
      }
      byService[b.serviceId].count++;
      byService[b.serviceId].revenue += Number(b.servicePrice) || 0;
      
      const dow = new Date(b.date + 'T12:00').getDay();
      const dowIndex = dow === 0 ? 6 : dow - 1;
      byDow[dowIndex]++;
      
      const hour = b.time.split(':')[0];
      byHour[hour] = (byHour[hour] || 0) + 1;
      
      // Group by ISO week (Mon-start) so the weekly chart actually shows
      // one bar per week instead of one bar per day.
      const dt = new Date(b.date + 'T12:00');
      const dayNum = dt.getDay() || 7; // Mon=1 … Sun=7
      const monday = new Date(dt);
      monday.setDate(dt.getDate() - (dayNum - 1));
      const weekKey = monday.toISOString().split('T')[0];
      if (!weeklyData[weekKey]) {
        weeklyData[weekKey] = { date: weekKey, rev: 0, count: 0, completedRev: 0, confirmedRev: 0 };
      }
      const price = Number(b.servicePrice) || 0;
      if (b.status !== 'cancelled') weeklyData[weekKey].rev += price;
      weeklyData[weekKey].count++;
      if (b.status === 'completed')  weeklyData[weekKey].completedRev += price;
      if (b.status === 'confirmed')  weeklyData[weekKey].confirmedRev += price;
    });
    
    const weeks = Object.values(weeklyData)
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-12)
      .map(w => ({
        label: w.date.slice(5), // "MM-DD" of week start (Monday)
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
      weeks
    });
  } catch (e) {
    console.error('Analytics error:', e);
    res.status(500).json({ error: 'Could not load analytics' });
  }
});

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

const reviewSubmitLimiter = rateLimit({ bucket: 'review-submit', max: 30, windowMs: 10 * 60 * 1000 });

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

    const existingReview = await db.getReviewByBookingId(req.shopId, booking.id);
    if (existingReview && existingReview.submittedAt) {
      return res.status(409).json({ error: 'Review already submitted.' });
    }

    const review = await db.getOrCreateReviewForBooking(booking);
    await db.submitReview(review.token, r, c);
    res.json({ ok: true });
  } catch (e) {
    if (e.code === 'BAD_RATING') return res.status(400).json({ error: e.message });
    console.error('In-app review submit error:', e);
    res.status(500).json({ error: 'Submit failed' });
  }
});

const REVIEW_EMAIL_DELAY_MINUTES = parseInt(process.env.REVIEW_EMAIL_DELAY_MINUTES) || 60;
const REVIEW_EMAIL_POLL_MINUTES  = parseInt(process.env.REVIEW_EMAIL_POLL_MINUTES)  || 5;
const REVIEW_EMAIL_MAX_ATTEMPTS  = parseInt(process.env.REVIEW_EMAIL_MAX_ATTEMPTS)  || 5;

async function runReviewEmailJob() {
  try {
    const due = await db.getBookingsPendingReviewEmail(REVIEW_EMAIL_DELAY_MINUTES, REVIEW_EMAIL_MAX_ATTEMPTS);
    if (!due.length) return;
    console.log('[review-job] Processing', due.length, 'pending review email(s)');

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
          const reviewRow = await db.getClient()
            .from('reviews').select('token, submitted_at')
            .eq('shop_id', shopId).eq('booking_id', booking.id).maybeSingle();
          const token = reviewRow.data ? reviewRow.data.token : null;
          if (!token) {
            await db.updateBooking(shopId, { ...booking, reviewEmailSentAt: new Date().toISOString() });
            continue;
          }
          if (reviewRow.data && reviewRow.data.submitted_at) {
            await db.updateBooking(shopId, { ...booking, reviewEmailSentAt: new Date().toISOString() });
            continue;
          }
          const reviewUrl = (appUrl || '').replace(/\/$/, '') + '/review?token=' + encodeURIComponent(token);
          await email.sendReviewRequest(booking, reviewUrl, cfg.businessName, emailCfg);
          await db.updateBooking(shopId, { ...booking, reviewEmailSentAt: new Date().toISOString() });
          console.log('[review-job] Sent review email for booking', booking.id);
        } catch (e) {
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

// ── 24-hour booking reminder job ────────────────────────────────────────
const REMINDER_POLL_MINUTES = parseInt(process.env.REMINDER_POLL_MINUTES) || 15;

async function runReminderJob() {
  try {
    const due = await db.getBookingsPendingReminder();
    if (!due.length) return;
    console.log('[reminder-job] Sending', due.length, 'reminder(s)');

    // Group by shop so we fetch each shop's config + email config once.
    const byShop = new Map();
    for (const b of due) {
      if (!byShop.has(b.shopId)) byShop.set(b.shopId, []);
      byShop.get(b.shopId).push(b);
    }
    for (const [shopId, bookings] of byShop) {
      let cfg, emailCfg;
      try {
        [cfg, emailCfg] = await Promise.all([db.getConfig(shopId), db.getEmailConfig(shopId)]);
      } catch (e) {
        console.error('[reminder-job] config load failed for', shopId, e.message);
        continue;
      }
      for (const booking of bookings) {
        if (!booking.userEmail || db.isPlaceholderEmail(booking.userEmail)) {
          // Walk-in / no real email — still mark sent so we don't keep retrying
          await db.markReminderSent(shopId, booking.id).catch(() => {});
          continue;
        }
        try {
          await email.sendBookingReminder(booking, cfg.businessName, emailCfg);
          await db.markReminderSent(shopId, booking.id);
        } catch (e) {
          console.error('[reminder-job] Send failed for', booking.id, ':', e.message);
          // No retry counter for reminders — they're tiny + the next poll
          // will pick the booking up again anyway, until the appointment passes.
        }
      }
    }
  } catch (e) {
    console.error('[reminder-job] Top-level error:', e.message);
  }
}

if (process.env.NODE_ENV !== 'test') {
  setInterval(runReviewEmailJob, REVIEW_EMAIL_POLL_MINUTES * 60 * 1000).unref();
  setTimeout(runReviewEmailJob, 30 * 1000).unref();
  setInterval(runReminderJob, REMINDER_POLL_MINUTES * 60 * 1000).unref();
  setTimeout(runReminderJob, 45 * 1000).unref();
}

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
