require('dotenv').config();

const express     = require('express');
const session     = require('express-session');
const helmet      = require('helmet');
const cors        = require('cors');
const rateLimit   = require('express-rate-limit');
const passport    = require('passport');
const { Strategy: GoogleStrategy } = require('passport-google-oauth20');
const { Strategy: LocalStrategy }  = require('passport-local');
const bcrypt      = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const moment      = require('moment-timezone');
const path        = require('path');

const db    = require('./lib/db');
const staff = require('./lib/staff');
const email = require('./lib/email');

const app  = express();
const PORT = process.env.PORT || 3000;
const TZ   = process.env.BUSINESS_TIMEZONE || 'Europe/Athens';

app.set('trust proxy', 1);

// ── Security ──────────────────────────────────────────────────────────────────
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc:  ["'self'", "'unsafe-inline'", "https://accounts.google.com", "https://apis.google.com", "https://cdnjs.cloudflare.com"],
      styleSrc:   ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc:    ["'self'", "https://fonts.gstatic.com"],
      imgSrc:     ["'self'", "data:", "https:", "blob:"],
      connectSrc: ["'self'"],
      frameSrc:   ["https://www.google.com"],
    },
  },
}));

app.use(cors({ origin: process.env.APP_URL, credentials: true }));
app.use(express.json({ limit: '5mb' })); // allow base64 image uploads
app.use(express.urlencoded({ extended: true, limit: '5mb' }));
app.use('/auth',  rateLimit({ windowMs: 15 * 60 * 1000, max: 30 }));
app.use('/api',   rateLimit({ windowMs: 1  * 60 * 1000, max: 200 }));
app.use('/staff', rateLimit({ windowMs: 1  * 60 * 1000, max: 200 }));

// ── Session (in-memory) ───────────────────────────────────────────────────────
app.use(session({
  secret:            process.env.SESSION_SECRET || 'change-me-in-production',
  resave:            false,
  saveUninitialized: false,
  cookie: {
    secure:   process.env.NODE_ENV === 'production',
    httpOnly: true,
    sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
    maxAge:   7 * 24 * 60 * 60 * 1000,
  },
}));

// ── Passport ──────────────────────────────────────────────────────────────────
passport.serializeUser((user, done) => done(null, user.id));
passport.deserializeUser(async (id, done) => {
  try { done(null, await db.getUserById(id)); }
  catch(e) { done(e); }
});

if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
  passport.use(new GoogleStrategy({
    clientID:     process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    callbackURL:  process.env.GOOGLE_CALLBACK_URL,
  }, async (at, rt, profile, done) => {
    try {
      let user = await db.getUserByGoogleId(profile.id);
      if (!user) {
        const em = profile.emails[0].value;
        user = await db.getUserByEmail(em);
        if (user) {
          user.googleId = profile.id;
          await db.saveUser(user);
        } else {
          user = {
            id: uuidv4(), googleId: profile.id, email: em,
            name: profile.displayName,
            avatar: profile.photos?.[0]?.value || null,
            provider: 'google', createdAt: new Date().toISOString()
          };
          await db.saveUser(user);
        }
      }
      done(null, user);
    } catch(e) { done(e); }
  }));
}

passport.use(new LocalStrategy({ usernameField: 'email' }, async (em, password, done) => {
  try {
    const user = await db.getUserByEmail(em);
    if (!user || !user.password) return done(null, false, { message: 'Invalid email or password' });
    const ok = await bcrypt.compare(password, user.password);
    if (!ok) return done(null, false, { message: 'Invalid email or password' });
    done(null, user);
  } catch(e) { done(e); }
}));

app.use(passport.initialize());
app.use(passport.session());

// ── Static ────────────────────────────────────────────────────────────────────
app.use(express.static(path.join(__dirname, 'public')));

// ── Middleware helpers ────────────────────────────────────────────────────────
function requireCustomer(req, res, next) {
  if (req.isAuthenticated()) return next();
  return res.status(401).json({ error: 'Please log in to continue' });
}

function requireStaff(req, res, next) {
  const key = req.headers['x-staff-key'] || (req.session && req.session.staffKey);
  const s   = key ? staff.getStaffByKey(key) : null;
  if (!s) {
    if (req.path.includes('/api/')) return res.status(401).json({ error: 'Staff authentication required' });
    return res.redirect('/staff/login');
  }
  req.staff = s;
  next();
}

function requireAdmin(req, res, next) {
  if (req.staff && req.staff.id === 'staff1') return next();
  return res.status(403).json({ error: 'Admin only' });
}

// ══════════════════════════════════════════════════════════════════════════════
//  AUTH
// ══════════════════════════════════════════════════════════════════════════════
app.get('/auth/google', (req, res, next) => {
  if (!process.env.GOOGLE_CLIENT_ID) return res.redirect('/login?error=google-not-configured');
  passport.authenticate('google', { scope: ['profile', 'email'] })(req, res, next);
});

app.get('/auth/google/callback',
  passport.authenticate('google', { failureRedirect: '/login?error=google' }),
  (req, res) => { req.session.save(() => res.redirect('/book')); }
);

app.post('/auth/register', async (req, res) => {
  try {
    const { name, email: em, password } = req.body;
    if (!name || !em || !password) return res.status(400).json({ error: 'All fields required' });
    if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
    const existing = await db.getUserByEmail(em);
    if (existing) return res.status(409).json({ error: 'Email already registered' });
    const user = {
      id: uuidv4(), name, email: em.toLowerCase(),
      password: await bcrypt.hash(password, 12),
      provider: 'local', createdAt: new Date().toISOString()
    };
    await db.saveUser(user);
    req.login(user, err => {
      if (err) return res.status(500).json({ error: 'Login error' });
      req.session.save(() => res.json({ ok: true, redirect: '/book' }));
    });
  } catch(e) { console.error(e); res.status(500).json({ error: 'Server error' }); }
});

app.post('/auth/login', (req, res, next) => {
  passport.authenticate('local', (err, user, info) => {
    if (err) return res.status(500).json({ error: 'Server error' });
    if (!user) return res.status(401).json({ error: (info && info.message) || 'Invalid credentials' });
    req.login(user, err2 => {
      if (err2) return res.status(500).json({ error: 'Login error' });
      req.session.save(() => res.json({ ok: true, redirect: '/book' }));
    });
  })(req, res, next);
});

app.get('/auth/logout', (req, res) => {
  req.logout(() => req.session.destroy(() => res.redirect('/')));
});

// ══════════════════════════════════════════════════════════════════════════════
//  PUBLIC CONFIG (for HTML pages to fetch business name etc)
// ══════════════════════════════════════════════════════════════════════════════
app.get('/api/config/public', async (req, res) => {
  try {
    const cfg = await db.getConfig();
    res.json({
      businessName: cfg.businessName || 'Your Business',
      address:      cfg.address || '',
      phone:        cfg.phone || '',
    });
  } catch(e) {
    res.json({ businessName: process.env.BUSINESS_NAME || 'Your Business' });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
//  CUSTOMER API
// ══════════════════════════════════════════════════════════════════════════════
app.get('/api/me', (req, res) => {
  if (!req.isAuthenticated()) return res.status(401).json(null);
  const { id, name, email: em, avatar } = req.user;
  res.json({ id, name, email: em, avatar });
});

app.get('/api/bookings/services', async (req, res) => {
  try { res.json(await db.getServices()); }
  catch(e) { res.status(500).json({ error: 'Server error' }); }
});

app.get('/api/bookings/staff', async (req, res) => {
  try {
    const list = staff.getStaffList();
    const profiles = await db.getStaffProfiles();
    res.json(list.map(s => ({
      id: s.id,
      name: s.name,
      photo:    profiles[s.id]?.photo    || null,
      bio_en:   profiles[s.id]?.bio_en   || '',
      bio_el:   profiles[s.id]?.bio_el   || '',
      title_en: profiles[s.id]?.title_en || 'Stylist',
      title_el: profiles[s.id]?.title_el || 'Κομμωτής',
      specialties: profiles[s.id]?.specialties || [],
    })));
  } catch(e) {
    res.json(staff.getStaffList().map(s => ({ id: s.id, name: s.name })));
  }
});

app.get('/api/bookings/slots', async (req, res) => {
  try {
    const { date, staffId } = req.query;
    if (!date || !staffId) return res.status(400).json({ error: 'date and staffId required' });
    const config   = await db.getConfig();
    const bookings = await db.getBookingsByDate(date);
    const busy     = bookings.filter(b => b.staffId === staffId && b.status !== 'cancelled');
    const slots    = [];
    const [sh, sm] = config.workingHours.start.split(':').map(Number);
    const [eh, em] = config.workingHours.end.split(':').map(Number);
    let cur = moment.tz(date, TZ).set({ hour: sh, minute: sm, second: 0 });
    const end = moment.tz(date, TZ).set({ hour: eh, minute: em, second: 0 });
    while (cur.isBefore(end)) {
      const t = cur.format('HH:mm');
      slots.push({ time: t, available: !busy.some(b => b.time === t) });
      cur.add(config.slotDuration, 'minutes');
    }
    res.json(slots);
  } catch(e) { console.error(e); res.status(500).json({ error: 'Server error' }); }
});

app.post('/api/bookings', requireCustomer, async (req, res) => {
  try {
    const { serviceId, staffId, date, time, notes } = req.body;
    if (!serviceId || !staffId || !date || !time)
      return res.status(400).json({ error: 'serviceId, staffId, date, time required' });
    const services = await db.getServices();
    const svc      = services.find(s => s.id === serviceId);
    const stf      = staff.getStaffById(staffId);
    if (!svc) return res.status(400).json({ error: 'Unknown service' });
    if (!stf) return res.status(400).json({ error: 'Unknown staff' });
    const dayBookings = await db.getBookingsByDate(date);
    const conflict = dayBookings.find(b => b.staffId === staffId && b.time === time && b.status !== 'cancelled');
    if (conflict) return res.status(409).json({ error: 'Slot no longer available' });
    const booking = {
      id: uuidv4(),
      userId: req.user.id, userName: req.user.name, userEmail: req.user.email,
      serviceId, serviceName: svc.name_en || svc.name,
      serviceDuration: svc.duration, servicePrice: svc.price,
      staffId, staffName: stf.name,
      date, time, notes: notes || '',
      status: 'confirmed', createdAt: new Date().toISOString(),
    };
    await db.saveBooking(booking);
    const cfg = await db.getConfig();
    email.sendBookingConfirmation(booking, cfg.businessName).catch(console.error);
    res.json({ ok: true, booking });
  } catch(e) { console.error(e); res.status(500).json({ error: 'Server error' }); }
});

app.get('/api/bookings/mine', requireCustomer, async (req, res) => {
  try { res.json(await db.getBookingsByUser(req.user.id)); }
  catch(e) { res.status(500).json({ error: 'Server error' }); }
});

app.delete('/api/bookings/:id', requireCustomer, async (req, res) => {
  try {
    const booking = await db.getBookingById(req.params.id);
    if (!booking) return res.status(404).json({ error: 'Not found' });
    if (booking.userId !== req.user.id) return res.status(403).json({ error: 'Forbidden' });
    booking.status = 'cancelled';
    await db.updateBooking(booking);
    const cfg = await db.getConfig();
    email.sendBookingCancellation(booking, cfg.businessName).catch(console.error);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: 'Server error' }); }
});

// ══════════════════════════════════════════════════════════════════════════════
//  STAFF PAGES
// ══════════════════════════════════════════════════════════════════════════════
app.get('/staff/login', (req, res) =>
  res.sendFile('staff-login.html', { root: path.join(__dirname, 'public') })
);

app.post('/staff/login', (req, res) => {
  try {
    const key = req.body && req.body.key ? String(req.body.key).trim() : '';
    if (!key) return res.status(400).json({ error: 'Key required' });
    const s = staff.getStaffByKey(key);
    if (!s) return res.status(401).json({ error: 'Invalid staff key' });
    req.session.staffKey = key;
    req.session.save(err => {
      if (err) console.error('Session save error:', err);
      res.json({ ok: true, redirect: '/staff' });
    });
  } catch(e) { console.error(e); res.status(500).json({ error: 'Server error' }); }
});

app.get('/staff/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/staff/login'));
});

app.get('/staff', requireStaff, (req, res) =>
  res.sendFile('staff.html', { root: path.join(__dirname, 'public') })
);

// ══════════════════════════════════════════════════════════════════════════════
//  STAFF API
// ══════════════════════════════════════════════════════════════════════════════
app.get('/staff/api/me', requireStaff, (req, res) =>
  res.json({ id: req.staff.id, name: req.staff.name, isAdmin: req.staff.id === 'staff1' })
);

app.get('/staff/api/staff-list', requireStaff, async (req, res) => {
  try {
    const profiles = await db.getStaffProfiles();
    res.json(staff.getStaffList().map(s => ({
      id: s.id, name: s.name,
      photo: profiles[s.id]?.photo || null,
    })));
  } catch(e) {
    res.json(staff.getStaffList().map(s => ({ id: s.id, name: s.name })));
  }
});

app.get('/staff/api/bookings', requireStaff, async (req, res) => {
  try {
    const date = req.query.date || moment.tz(TZ).format('YYYY-MM-DD');
    const all  = await db.getBookingsByDate(date);
    const out  = req.staff.id === 'staff1' ? all : all.filter(b => b.staffId === req.staff.id);
    out.sort((a, b) => a.time > b.time ? 1 : -1);
    res.json(out);
  } catch(e) { res.status(500).json({ error: 'Server error' }); }
});

app.get('/staff/api/customers', requireStaff, requireAdmin, async (req, res) => {
  try {
    const from  = '2020-01-01';
    const to    = moment.tz(TZ).add(1, 'year').format('YYYY-MM-DD');
    const books = await db.getAllBookingsInRange(from, to);
    const map   = {};
    books.forEach(b => {
      if (!map[b.userId]) map[b.userId] = { id: b.userId, name: b.userName, email: b.userEmail, count: 0, last: b.date };
      map[b.userId].count++;
      if (b.date > map[b.userId].last) map[b.userId].last = b.date;
    });
    res.json(Object.values(map));
  } catch(e) { res.status(500).json({ error: 'Server error' }); }
});

app.patch('/staff/api/bookings/:id', requireStaff, async (req, res) => {
  try {
    const booking = await db.getBookingById(req.params.id);
    if (!booking) return res.status(404).json({ error: 'Not found' });
    const allowed = ['confirmed','cancelled','completed','no-show'];
    if (!allowed.includes(req.body.status)) return res.status(400).json({ error: 'Invalid status' });
    booking.status    = req.body.status;
    booking.staffNote = req.body.note || booking.staffNote || '';
    await db.updateBooking(booking);
    res.json({ ok: true, booking });
  } catch(e) { res.status(500).json({ error: 'Server error' }); }
});

app.get('/staff/api/services', requireStaff, async (req, res) => {
  try { res.json(await db.getServices()); } catch(e) { res.status(500).json({ error: 'Server error' }); }
});
app.put('/staff/api/services', requireStaff, requireAdmin, async (req, res) => {
  try { await db.saveServices(req.body); res.json({ ok: true }); }
  catch(e) { console.error(e); res.status(500).json({ error: 'Server error' }); }
});

app.get('/staff/api/config', requireStaff, requireAdmin, async (req, res) => {
  try { res.json(await db.getConfig()); }
  catch(e) { res.status(500).json({ error: 'Server error' }); }
});
app.put('/staff/api/config', requireStaff, requireAdmin, async (req, res) => {
  try { await db.saveConfig(req.body); res.json({ ok: true }); }
  catch(e) { console.error(e); res.status(500).json({ error: 'Server error' }); }
});

app.get('/staff/api/staff-services', requireStaff, async (req, res) => {
  try { res.json(await db.getStaffServices()); } catch(e) { res.json({}); }
});
app.put('/staff/api/staff-services', requireStaff, requireAdmin, async (req, res) => {
  try { await db.saveStaffServices(req.body); res.json({ ok: true }); }
  catch(e) { res.status(500).json({ error: 'Server error' }); }
});

// Staff profile (photo, bio, title, specialties) - any staff can edit their own
app.get('/staff/api/profile/:id', requireStaff, async (req, res) => {
  try {
    const profiles = await db.getStaffProfiles();
    res.json(profiles[req.params.id] || {});
  } catch(e) { res.json({}); }
});
app.get('/staff/api/profiles', requireStaff, async (req, res) => {
  try { res.json(await db.getStaffProfiles()); }
  catch(e) { res.json({}); }
});
app.put('/staff/api/profile/:id', requireStaff, async (req, res) => {
  try {
    // Allow staff to edit only their own profile, admin can edit any
    if (req.staff.id !== req.params.id && req.staff.id !== 'staff1') {
      return res.status(403).json({ error: 'You can only edit your own profile' });
    }
    await db.saveStaffProfile(req.params.id, req.body || {});
    res.json({ ok: true });
  } catch(e) { console.error(e); res.status(500).json({ error: 'Server error' }); }
});

// ── Pages ─────────────────────────────────────────────────────────────────────
app.get('/',            (req, res) => res.sendFile('index.html',        { root: path.join(__dirname, 'public') }));
app.get('/login',       (req, res) => res.sendFile('login.html',        { root: path.join(__dirname, 'public') }));
app.get('/book',        (req, res) => res.sendFile('book.html',         { root: path.join(__dirname, 'public') }));
app.get('/my-bookings', (req, res) => res.sendFile('my-bookings.html',  { root: path.join(__dirname, 'public') }));

app.listen(PORT, () => {
  console.log(`Booking App running on port ${PORT}`);
  console.log(`NODE_ENV: ${process.env.NODE_ENV}`);
  console.log(`SHOP_ID: ${process.env.SHOP_ID || 'default'}`);
  console.log(`Google OAuth: ${process.env.GOOGLE_CLIENT_ID ? 'enabled' : 'NOT CONFIGURED'}`);
});
