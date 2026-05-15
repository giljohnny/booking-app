require('dotenv').config();

const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const path = require('path');

const db = require('./lib/db');

const app = express();
const PORT = process.env.PORT || 3000;

// ─────────────────────────────
// SHOP RESOLVER (IMPORTANT)
// ─────────────────────────────
function getShopId(req) {
  return req.headers['x-shop-id'] || req.query.shopId;
}

// ─────────────────────────────
// MIDDLEWARE
// ─────────────────────────────
app.use(helmet());
app.use(cors({ origin: true, credentials: true }));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use(session({
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false
}));

app.use(express.static(path.join(__dirname, 'public')));

// ─────────────────────────────
// AUTH (simple local)
// ─────────────────────────────
app.post('/auth/register', async (req, res) => {
  try {
    const { name, email, password } = req.body;

    const hashed = await bcrypt.hash(password, 10);

    const user = {
      id: uuidv4(),
      name,
      email,
      password: hashed,
      created_at: new Date().toISOString()
    };

    await db.saveUser(user);

    req.session.user = user;

    res.json({ ok: true });

  } catch (e) {
    res.status(500).json({ error: 'register failed' });
  }
});

app.post('/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    const user = await db.getUserByEmail(email);
    if (!user) return res.status(401).json({ error: 'invalid' });

    const ok = await bcrypt.compare(password, user.password);
    if (!ok) return res.status(401).json({ error: 'invalid' });

    req.session.user = user;

    res.json({ ok: true });

  } catch {
    res.status(500).json({ error: 'login failed' });
  }
});

// ─────────────────────────────
// SERVICES
// ─────────────────────────────
app.get('/api/services', async (req, res) => {
  const shopId = getShopId(req);
  if (!shopId) return res.status(400).json({ error: 'missing shopId' });

  const data = await db.getServices(shopId);
  res.json(data);
});

// ─────────────────────────────
// STAFF
// ─────────────────────────────
app.get('/api/staff', async (req, res) => {
  const shopId = getShopId(req);

  const data = await db.getStaff(shopId);
  res.json(data);
});

// ─────────────────────────────
// STAFF LOGIN
// ─────────────────────────────
app.post('/staff/login', async (req, res) => {
  const shopId = getShopId(req);
  const { key } = req.body;

  const staff = await db.getStaffByKey(shopId, key);

  if (!staff) return res.status(401).json({ error: 'Invalid key' });

  req.session.staff = staff;

  res.json({ ok: true });
});

// ─────────────────────────────
// BOOKINGS
// ─────────────────────────────
app.get('/api/bookings', async (req, res) => {
  const shopId = getShopId(req);
  const { date } = req.query;

  const data = await db.getBookingsByDate(shopId, date);
  res.json(data);
});

app.post('/api/bookings', async (req, res) => {
  const shopId = getShopId(req);

  const booking = {
    id: uuidv4(),
    ...req.body,
    status: 'confirmed',
    created_at: new Date().toISOString()
  };

  await db.saveBooking(shopId, booking);

  res.json({ ok: true });
});

// ─────────────────────────────
// SETTINGS
// ─────────────────────────────
app.get('/api/config', async (req, res) => {
  const shopId = getShopId(req);

  const cfg = await db.getSetting(shopId, 'config');
  res.json(cfg || {});
});

app.put('/api/config', async (req, res) => {
  const shopId = getShopId(req);

  await db.setSetting(shopId, 'config', req.body);

  res.json({ ok: true });
});

// ─────────────────────────────
// START
// ─────────────────────────────
app.listen(PORT, () => {
  console.log(`Server running on ${PORT}`);
});
