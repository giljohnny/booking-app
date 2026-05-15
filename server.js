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
  passport      = require('passport');
  GoogleStrategy = require('passport-google-oauth20').Strategy;
} catch(e) {
  // packages not installed — Google OAuth will be disabled
}

const db    = require('./lib/db');
const staff = require('./lib/staff');
const email = require('./lib/email');

const app  = express();
const PORT = process.env.PORT || 3000;

// ─────────────────────────────────────────────────────────────────────────────
// SHOP RESOLVER  – every request gets req.shopId
// Priority: custom header → query param → HOST subdomain → env fallback
// ─────────────────────────────────────────────────────────────────────────────
app.use(async (req, res, next) => {
  req.shopId =
    req.headers['x-shop-id'] ||
    req.query.shopId          ||
    process.env.SHOP_ID       ||
    'demo-shop';
  next();
});

// ─────────────────────────────────────────────────────────────────────────────
// CORE MIDDLEWARE
// ─────────────────────────────────────────────────────────────────────────────
app.use(helmet({
  contentSecurityPolicy: false,  // allow inline scripts in our HTML pages
}));
app.use(cors({ origin: true, credentials: true }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(session({
  secret:            process.env.SESSION_SECRET || 'dev-secret-change-in-prod',
  resave:            false,
  saveUninitialized: false,
  cookie: { maxAge: 7 * 24 * 60 * 60 * 1000 }, // 1 week
}));
if (passport) { app.use(passport.initialize()); app.use(passport.session()); }
app.use(express.static(path.join(__dirname, 'public')));

// ─────────────────────────────────────────────────────────────────────────────
// PASSPORT – Google OAuth (optional — only active when passport package installed)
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
          // merge google into existing account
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
    passport.authenticate('google', { scope: ['profile', 'email'] }));

  app.get('/auth/google/callback',
    passport.authenticate('google', { failureRedirect: '/login?error=google' }),
    (req, res) => {
      req.session.user = req.user;
      const redirect = req.session.authRedirect || '/book';
      delete req.session.authRedirect;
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
  req.currentStaff = req.session.staff;
  next();
}
function requireAdmin(req, res, next) {
  if (!req.session.staff) return res.status(401).json({ error: 'Staff auth required' });
  if (req.session.staff.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  req.currentStaff = req.session.staff;
  next();
}

// ─────────────────────────────────────────────────────────────────────────────
// USER AUTH ROUTES
// ─────────────────────────────────────────────────────────────────────────────
app.post('/auth/register', async (req, res) => {
  try {
    const { name, email: rawEmail, password } = req.body;
    if (!name || !rawEmail || !password) return res.status(400).json({ error: 'All fields required.' });
    if (password.length < 8) return res.status(400).json({ error: 'Password must be 8+ characters.' });

    const email_lc = rawEmail.toLowerCase().trim();
    const existing = await db.getUserByEmail(email_lc);
    if (existing) return res.status(409).json({ error: 'Email already registered.' });

    const user = {
      id:        uuidv4(),
      name:      name.trim(),
      email:     email_lc,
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

app.post('/auth/login', async (req, res) => {
  try {
    const { email: rawEmail, password } = req.body;
    if (!rawEmail || !password) return res.status(400).json({ error: 'All fields required.' });

    const user = await db.getUserByEmail(rawEmail.toLowerCase().trim());
    if (!user) return res.status(401).json({ error: 'Invalid email or password.' });
    if (!user.password) return res.status(401).json({ error: 'This account uses Google Sign-In.' });

    const ok = await bcrypt.compare(password, user.password);
    if (!ok) return res.status(401).json({ error: 'Invalid email or password.' });

    req.session.user = user;
    const redirect = req.session.authRedirect || '/book';
    delete req.session.authRedirect;
    res.json({ ok: true, redirect });
  } catch (e) {
    console.error('Login error:', e);
    res.status(500).json({ error: 'Login failed. Please try again.' });
  }
});

app.get('/auth/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/'));
});

app.get('/api/me', (req, res) => {
  const u = req.session.user || req.user;
  if (!u) return res.status(401).json({ error: 'Not logged in' });
  res.json({ id: u.id, name: u.name, email: u.email, avatar: u.avatar });
});

// ─────────────────────────────────────────────────────────────────────────────
// STAFF AUTH ROUTES
// ─────────────────────────────────────────────────────────────────────────────
app.post('/staff/login', async (req, res) => {
  try {
    const { key } = req.body;
    if (!key) return res.status(400).json({ error: 'Key required.' });

    const member = await db.getStaffByKey(req.shopId, key);
    if (!member) return res.status(401).json({ error: 'Invalid staff key.' });

    req.session.staff = member;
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
// PUBLIC CONFIG  (business name, address etc – no secrets)
// ─────────────────────────────────────────────────────────────────────────────
app.get('/api/config/public', async (req, res) => {
  try {
    const cfg = await db.getConfig(req.shopId);
    res.json({
      businessName: cfg.businessName,
      address:      cfg.address,
      phone:        cfg.phone,
      workingHours: cfg.workingHours,
      workingDays:  cfg.workingDays,
      slotDuration: cfg.slotDuration,
    });
  } catch (e) {
    console.error('Public config error:', e);
    res.status(500).json({ error: 'Config error' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// BOOKING – SERVICES  (public)
// ─────────────────────────────────────────────────────────────────────────────
app.get('/api/bookings/services', async (req, res) => {
  try {
    const svcs = await db.getServices(req.shopId);
    res.json(svcs);
  } catch (e) {
    console.error('Services error:', e);
    res.status(500).json({ error: 'Could not load services' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// BOOKING – STAFF  (public – filtered by service if ?serviceId given)
// ─────────────────────────────────────────────────────────────────────────────
app.get('/api/bookings/staff', async (req, res) => {
  try {
    const { serviceId } = req.query;
    let staffList = await db.getStaffList(req.shopId);

    if (serviceId) {
      const assignments = await db.getStaffServices(req.shopId);
      staffList = staffList.filter(s => {
        const sids = assignments[s.id] || [];
        return sids.includes(serviceId);
      });
    }

    // Strip auth_key before sending to client
    const safe = staffList.map(s => ({
      id:          s.id,
      name:        s.name,
      title_en:    s.title_en || s.title || null,
      title_el:    s.title_el || null,
      photo:       s.photo    || null,
      specialties: s.specialties || [],
    }));
    res.json(safe);
  } catch (e) {
    console.error('Staff list error:', e);
    res.status(500).json({ error: 'Could not load staff' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// BOOKING – SLOTS
// ─────────────────────────────────────────────────────────────────────────────
app.get('/api/bookings/slots', async (req, res) => {
  try {
    const { date, staffId, serviceId } = req.query;
    if (!date || !staffId) return res.status(400).json({ error: 'date and staffId required' });

    const cfg         = await db.getConfig(req.shopId);
    const bookings    = await db.getBookingsByDate(req.shopId, date);
    const slotMinutes = cfg.slotDuration || 30;

    // Look up the requested service to know its real duration
    let requestedSvc = null;
    if (serviceId) {
      const svcs = await db.getServices(req.shopId);
      requestedSvc = svcs.find(s => s.id === serviceId) || null;
    }

    // Check if date is a working day
    const dayOfWeek = new Date(date + 'T12:00').getDay(); // 0=Sun
    const isoDay    = dayOfWeek === 0 ? 7 : dayOfWeek;    // 1=Mon…7=Sun
    const workDays  = cfg.workingDays || [1,2,3,4,5,6];
    if (!workDays.includes(isoDay)) {
      return res.json([]);
    }

    const [startH, startM] = (cfg.workingHours?.start || '09:00').split(':').map(Number);
    const [endH,   endM]   = (cfg.workingHours?.end   || '19:00').split(':').map(Number);
    const startTotal = startH * 60 + startM;
    const endTotal   = endH   * 60 + endM;

    // Staff bookings on that day
    const staffBookings = bookings.filter(b =>
      b.staffId === staffId && b.status !== 'cancelled'
    );

    // Build slots
    const slots = [];
    const now   = new Date();
    const isToday = date === now.toISOString().split('T')[0];

    for (let t = startTotal; t + slotMinutes <= endTotal; t += slotMinutes) {
      const h   = String(Math.floor(t / 60)).padStart(2, '0');
      const m   = String(t % 60).padStart(2, '0');
      const time = `${h}:${m}`;

      // Past-time check
      if (isToday) {
        const slotDate = new Date();
        slotDate.setHours(Math.floor(t / 60), t % 60, 0, 0);
        if (slotDate <= now) { slots.push({ time, available: false }); continue; }
      }

      // Conflict check – slot overlaps any existing booking
      // Use the requested service's duration if provided (more accurate)
      const requestedDuration = requestedSvc ? requestedSvc.duration : slotMinutes;
      const slotEnd = t + requestedDuration;
      // Slot end must not pass closing time
      if (slotEnd > endTotal) { slots.push({ time, available: false }); continue; }

      const conflict = staffBookings.some(b => {
        const [bh, bm] = b.time.split(':').map(Number);
        const bStart = bh * 60 + bm;
        const bEnd   = bStart + (b.serviceDuration || slotMinutes);
        return t < bEnd && slotEnd > bStart;
      });

      slots.push({ time, available: !conflict });
    }
    res.json(slots);
  } catch (e) {
    console.error('Slots error:', e);
    res.status(500).json({ error: 'Could not load slots' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// BOOKING – CREATE  (requires user login)
// ─────────────────────────────────────────────────────────────────────────────
app.post('/api/bookings', requireUser, async (req, res) => {
  try {
    const { serviceId, staffId, date, time, notes } = req.body;
    if (!serviceId || !staffId || !date || !time)
      return res.status(400).json({ error: 'Missing required fields.' });

    const [svcList, staffList] = await Promise.all([
      db.getServices(req.shopId),
      db.getStaffList(req.shopId),
    ]);

    const svc  = svcList.find(s => s.id === serviceId);
    const stf  = staffList.find(s => s.id === staffId);

    if (!svc)  return res.status(404).json({ error: 'Service not found.' });
    if (!stf)  return res.status(404).json({ error: 'Staff not found.' });

    // Double-book guard — full overlap check
    const existing = await db.getBookingsByDate(req.shopId, date);
    const [nh, nm] = time.split(':').map(Number);
    const newStart = nh * 60 + nm;
    const newEnd   = newStart + (svc.duration || 30);
    const conflict = existing.some(b => {
      if (b.staffId !== staffId || b.status === 'cancelled') return false;
      const [bh, bm] = b.time.split(':').map(Number);
      const bStart = bh * 60 + bm;
      const bEnd   = bStart + (b.serviceDuration || 30);
      return newStart < bEnd && newEnd > bStart;  // overlap
    });
    if (conflict) return res.status(409).json({ error: 'That slot was just taken. Please pick another time.' });

    const u       = req.currentUser;
    const booking = {
      id:              uuidv4(),
      shopId:          req.shopId,
      userId:          u.id,
      userName:        u.name,
      userEmail:       u.email,
      serviceId:       svc.id,
      serviceName:     svc.name_en,
      serviceDuration: svc.duration,
      servicePrice:    svc.price,
      staffId:         stf.id,
      staffName:       stf.name,
      date,
      time,
      notes:           notes || '',
      status:          'confirmed',
      staffNote:       '',
      createdAt:       new Date().toISOString(),
    };

    await db.saveBooking(booking);

    // Fire-and-forget email
    const cfg = await db.getConfig(req.shopId);
    email.sendBookingConfirmation(booking, cfg.businessName).catch(() => {});

    res.json({ ok: true, bookingId: booking.id });
  } catch (e) {
    console.error('Create booking error:', e);
    res.status(500).json({ error: 'Booking failed. Please try again.' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// BOOKING – MY BOOKINGS
// ─────────────────────────────────────────────────────────────────────────────
app.get('/api/bookings/mine', requireUser, async (req, res) => {
  try {
    const bookings = await db.getBookingsByUser(req.shopId, req.currentUser.id);
    res.json(bookings);
  } catch (e) {
    console.error('My bookings error:', e);
    res.status(500).json({ error: 'Could not load bookings' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// BOOKING – CANCEL (user cancels their own)
// ─────────────────────────────────────────────────────────────────────────────
app.delete('/api/bookings/:id', requireUser, async (req, res) => {
  try {
    const booking = await db.getBookingById(req.shopId, req.params.id);
    if (!booking) return res.status(404).json({ error: 'Not found.' });
    if (booking.userId !== req.currentUser.id) return res.status(403).json({ error: 'Forbidden.' });
    if (booking.status === 'cancelled') return res.status(400).json({ error: 'Already cancelled.' });

    await db.updateBooking(req.shopId, { ...booking, status: 'cancelled' });

    const cfg = await db.getConfig(req.shopId);
    // Notify user of cancellation
    email.sendBookingCancellation(booking, cfg.businessName).catch(() => {});

    // ── Waitlist trigger ──────────────────────────────────────────────────────
    // Find everyone waiting for this exact slot and notify them (first in queue first)
    try {
      const waiters = await db.getWaitlistForSlot(req.shopId, booking.staffId, booking.date, booking.time);
      const appUrl  = process.env.APP_URL || 'https://' + req.hostname;
      const bookUrl = appUrl + '/book';
      for (const waiter of waiters) {
        // Notify all waiters — first to click books it
        email.sendWaitlistAvailable(waiter, booking, bookUrl, cfg.businessName).catch(() => {});
        await db.markWaitlistNotified(waiter.id);
      }
      if (waiters.length) console.log('[waitlist] Notified', waiters.length, 'waiter(s) for', booking.date, booking.time);
    } catch(wErr) {
      console.error('[waitlist] Notification error:', wErr.message);
    }

    res.json({ ok: true });
  } catch (e) {
    console.error('Cancel booking error:', e);
    res.status(500).json({ error: 'Cancel failed.' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// STAFF API – BOOKINGS BY DATE OR DATE RANGE
//   GET /staff/api/bookings?date=2025-01-15
//   GET /staff/api/bookings?from=2025-01-13&to=2025-01-19
// ─────────────────────────────────────────────────────────────────────────────
app.get('/staff/api/bookings', requireStaff, async (req, res) => {
  try {
    const { date, from, to } = req.query;
    let bookings;

    if (from && to) {
      bookings = await db.getAllBookingsInRange(req.shopId, from, to);
    } else if (date) {
      bookings = await db.getBookingsByDate(req.shopId, date);
    } else {
      return res.status(400).json({ error: 'date OR (from + to) is required' });
    }

    // Non-admins only see their own bookings
    if (req.currentStaff.role !== 'admin') {
      bookings = bookings.filter(b => b.staffId === req.currentStaff.id);
    }
    res.json(bookings);
  } catch (e) {
    console.error('Staff bookings error:', e);
    res.status(500).json({ error: 'Could not load bookings' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// STAFF API – UPDATE BOOKING STATUS
// ─────────────────────────────────────────────────────────────────────────────
app.patch('/staff/api/bookings/:id', requireStaff, async (req, res) => {
  try {
    const booking = await db.getBookingById(req.shopId, req.params.id);
    if (!booking) return res.status(404).json({ error: 'Not found.' });

    // Non-admins can only update their own
    if (req.currentStaff.role !== 'admin' && booking.staffId !== req.currentStaff.id)
      return res.status(403).json({ error: 'Forbidden.' });

    const newStatus = req.body.status || booking.status;
    await db.updateBooking(req.shopId, {
      ...booking,
      status:    newStatus,
      staffNote: req.body.staffNote || booking.staffNote,
    });

    // If staff cancels a booking, trigger waitlist notifications
    if (newStatus === 'cancelled' && booking.status !== 'cancelled') {
      try {
        const cfg     = await db.getConfig(req.shopId);
        const waiters = await db.getWaitlistForSlot(req.shopId, booking.staffId, booking.date, booking.time);
        const bookUrl = (process.env.APP_URL || 'https://' + req.hostname) + '/book';
        for (const waiter of waiters) {
          email.sendWaitlistAvailable(waiter, booking, bookUrl, cfg.businessName).catch(() => {});
          await db.markWaitlistNotified(waiter.id);
        }
        if (waiters.length) console.log('[waitlist] Notified', waiters.length, 'waiter(s)');
      } catch(wErr) { console.error('[waitlist] Error:', wErr.message); }
    }

    res.json({ ok: true });
  } catch (e) {
    console.error('Update booking error:', e);
    res.status(500).json({ error: 'Update failed.' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// STAFF API – CUSTOMERS
// ─────────────────────────────────────────────────────────────────────────────
app.get('/staff/api/customers', requireAdmin, async (req, res) => {
  try {
    const customers = await db.getCustomers(req.shopId);
    res.json(customers);
  } catch (e) {
    console.error('Customers error:', e);
    res.status(500).json({ error: 'Could not load customers' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// STAFF API – SERVICES CRUD  (admin only)
// ─────────────────────────────────────────────────────────────────────────────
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

// ─────────────────────────────────────────────────────────────────────────────
// STAFF API – STAFF LIST
// ─────────────────────────────────────────────────────────────────────────────
app.get('/staff/api/staff-list', requireStaff, async (req, res) => {
  try {
    const list = await db.getStaffList(req.shopId);
    res.json(list.map(s => ({ id: s.id, name: s.name, role: s.role })));
  } catch (e) { res.status(500).json({ error: 'Error' }); }
});

// ─────────────────────────────────────────────────────────────────────────────
// STAFF API – STAFF ↔ SERVICE ASSIGNMENTS
// ─────────────────────────────────────────────────────────────────────────────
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

// ─────────────────────────────────────────────────────────────────────────────
// STAFF API – CONFIG  (admin only for writes)
// ─────────────────────────────────────────────────────────────────────────────
app.get('/staff/api/config', requireStaff, async (req, res) => {
  try { res.json(await db.getConfig(req.shopId)); }
  catch (e) { res.status(500).json({ error: 'Error' }); }
});

app.put('/staff/api/config', requireAdmin, async (req, res) => {
  try {
    await db.saveConfig(req.shopId, req.body);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: 'Save failed.' }); }
});

// ─────────────────────────────────────────────────────────────────────────────
// PAGE ROUTES  (serve HTML files; redirect to login if not authed)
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
app.get('/staff/login', servePublic('staff-login.html'));
app.get('/staff',       serveStaff('staff.html'));


// ─────────────────────────────────────────────────────────────────────────────
// EMAIL TEST  POST /staff/api/email-test  { "to": "someone@example.com" }
// ─────────────────────────────────────────────────────────────────────────────
app.post('/staff/api/email-test', requireAdmin, async (req, res) => {
  const { to } = req.body;
  if (!to) return res.status(400).json({ error: '"to" email address is required.' });
  try {
    // 1. Verify SMTP connection
    await email.testConnection();
    // 2. Send a real test email
    const cfg  = await db.getConfig(req.shopId);
    const nodemailer = require('nodemailer');
    const _port = parseInt(process.env.EMAIL_PORT) || 465;
    const transport  = nodemailer.createTransport({
      host:              process.env.EMAIL_HOST || 'smtp.gmail.com',
      port:              _port,
      secure:            process.env.EMAIL_SECURE === 'true' || _port === 465,
      auth:              { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
      tls:               { rejectUnauthorized: false },
      connectionTimeout: 8000,
      greetingTimeout:   8000,
      socketTimeout:     8000,
    });
    const info = await transport.sendMail({
      from:    process.env.EMAIL_FROM || process.env.EMAIL_USER,
      to,
      subject: `Email Test — ${cfg.businessName}`,
      html:    `<p>✅ Email is working correctly from <strong>${cfg.businessName}</strong>.</p><p style="color:#888;font-size:12px">Sent at ${new Date().toISOString()}</p>`,
    });
    res.json({ ok: true, messageId: info.messageId, to });
  } catch(e) {
    console.error('[email-test] Error:', e.message);
    res.status(500).json({
      ok:    false,
      error: e.message,
      hints: [
        'EMAIL_USER must be your full Gmail address',
        'EMAIL_PASS must be a Gmail App Password (16 chars, no spaces) — NOT your real password',
        'Generate one at: myaccount.google.com → Security → App Passwords',
        'EMAIL_HOST=smtp.gmail.com, EMAIL_PORT=587, EMAIL_SECURE=false',
      ],
    });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// WAITLIST – JOIN
// ─────────────────────────────────────────────────────────────────────────────
app.post('/api/waitlist', requireUser, async (req, res) => {
  try {
    const { serviceId, staffId, date, time } = req.body;
    if (!serviceId || !staffId || !date || !time)
      return res.status(400).json({ error: 'Missing fields.' });

    const [svcList, staffList] = await Promise.all([
      db.getServices(req.shopId),
      db.getStaffList(req.shopId),
    ]);
    const svc = svcList.find(s => s.id === serviceId);
    const stf = staffList.find(s => s.id === staffId);
    if (!svc) return res.status(404).json({ error: 'Service not found.' });
    if (!stf) return res.status(404).json({ error: 'Staff not found.' });

    const u = req.currentUser;
    const entry = {
      id:          uuidv4(),
      userId:      u.id,
      userName:    u.name,
      userEmail:   u.email,
      serviceId:   svc.id,
      serviceName: svc.name_en,
      staffId:     stf.id,
      staffName:   stf.name,
      date,
      time,
    };
    await db.addToWaitlist(req.shopId, entry);

    const cfg = await db.getConfig(req.shopId);
    email.sendWaitlistConfirmation(entry, entry, cfg.businessName).catch(() => {});

    res.json({ ok: true });
  } catch(e) {
    console.error('Waitlist join error:', e);
    res.status(500).json({ error: 'Could not join waitlist.' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// WAITLIST – MY LIST
// ─────────────────────────────────────────────────────────────────────────────
app.get('/api/waitlist/mine', requireUser, async (req, res) => {
  try {
    const entries = await db.getWaitlistByUser(req.shopId, req.currentUser.id);
    res.json(entries);
  } catch(e) {
    res.status(500).json({ error: 'Could not load waitlist.' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// WAITLIST – LEAVE
// ─────────────────────────────────────────────────────────────────────────────
app.delete('/api/waitlist/:id', requireUser, async (req, res) => {
  try {
    await db.removeFromWaitlist(req.shopId, req.params.id, req.currentUser.id);
    res.json({ ok: true });
  } catch(e) {
    res.status(500).json({ error: 'Could not remove from waitlist.' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 404
// ─────────────────────────────────────────────────────────────────────────────
app.use((req, res) => res.status(404).json({ error: 'Not found' }));

// ─────────────────────────────────────────────────────────────────────────────
// ERROR HANDLER
// ─────────────────────────────────────────────────────────────────────────────
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

app.listen(PORT, () => {
  console.log(`🚀 Booking SaaS running on port ${PORT}`);
  console.log(`   Default shop: ${process.env.SHOP_ID || 'demo-shop'}`);
});
