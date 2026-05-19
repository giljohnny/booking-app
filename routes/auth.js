// routes/auth.js
const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const db = require('../lib/db');
const { rateLimit } = require('../middleware/rateLimit');

const authLimiter = rateLimit({ bucket: 'auth', max: 10, windowMs: 15 * 60 * 1000 });

// Register
router.post('/register', authLimiter, async (req, res) => {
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

// Login
router.post('/login', authLimiter, async (req, res) => {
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
    // Regenerate session to prevent fixation
    req.session.regenerate(err => {
      if (err) return res.status(500).json({ error: 'Login failed' });
      req.session.user = user;
      const redirect = req.session.authRedirect || '/book';
      delete req.session.authRedirect;
      res.json({ ok: true, redirect });
    });
  } catch (e) {
    console.error('Login error:', e);
    res.status(500).json({ error: 'Login failed. Please try again.' });
  }
});

// Logout
router.post('/logout', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});
router.get('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/'));
});

// Google OAuth routes (only if passport is configured)
let passport, GoogleStrategy;
try {
  passport = require('passport');
  GoogleStrategy = require('passport-google-oauth20').Strategy;
} catch(e) { /* OAuth disabled */ }

if (passport && process.env.GOOGLE_CLIENT_ID && GoogleStrategy) {
  passport.serializeUser((user, done) => done(null, user.id));
  passport.deserializeUser(async (id, done) => {
    try { done(null, await db.getUserById(id)); }
    catch (e) { done(e); }
  });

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

  router.get('/google', (req, res, next) => {
    if (req.query.redirect) req.session.authRedirect = req.query.redirect;
    next();
  }, passport.authenticate('google', { scope: ['profile', 'email'] }));

  router.get('/google/callback',
    passport.authenticate('google', { failureRedirect: '/login?error=google' }),
    (req, res) => {
      req.session.user = req.user;
      const redirect = req.session.authRedirect || '/book';
      delete req.session.authRedirect;
      if (!req.user.phone) {
        return res.redirect('/complete-profile?next=' + encodeURIComponent(redirect));
      }
      res.redirect(redirect);
    }
  );
}

module.exports = router;