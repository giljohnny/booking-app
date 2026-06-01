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
    const { name, email: rawEmail, password, phone, marketingConsent } = req.body || {};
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
    // Consent is per-shop: record it against the shop the customer signed up at
    // rather than the global identity, so it never leaks across tenants.
    try { await db.setMarketingConsent(req.shopId, user.id, !!marketingConsent); }
    catch (e) { console.error('[register] setMarketingConsent failed:', e.message); }
    // Don't keep the bcrypt hash in session memory — it doesn't need to be
    // there and reduces blast radius if the session store is ever inspected.
    const { password: _pw, ...userForSession } = user;
    req.session.user = userForSession;
    res.json({ ok: true, redirect: '/book' });
  } catch (e) {
    console.error('Register error:', e);
    res.status(500).json({ error: 'Registration failed. Please try again.' });
  }
});

// Login
// Dummy hash used for timing-equalisation when the email doesn't exist.
// Prevents enumeration of registered emails via response-time differences.
const DUMMY_HASH = '$2a$12$CwTycUXWue0Thq9StjUM0uJ8.tGFHvB3iUO5LMR3vYxKsKzBgPYE6';

router.post('/login', authLimiter, async (req, res) => {
  try {
    const { email: rawEmail, password } = req.body || {};
    if (!rawEmail || !password) return res.status(400).json({ error: 'All fields required.' });

    const email_lc = rawEmail.toLowerCase().trim();
    if (await db.isUserLocked(email_lc))
      return res.status(429).json({ error: 'Account temporarily locked. Try again in 15 minutes.' });

    const user = await db.getUserByEmail(email_lc);

    // Always run bcrypt to equalise timing; if no user OR no password, compare
    // against a dummy hash so attackers can't enumerate by response time.
    const hashToCheck = (user && user.password) ? user.password : DUMMY_HASH;
    const ok = await bcrypt.compare(password, hashToCheck);

    if (!user || !user.password || !ok) {
      // Only bump the counter if the user actually exists — bumping for
      // unknown emails would let attackers DOS arbitrary accounts.
      if (user && user.password) {
        await db.bumpUserFailedLogin(email_lc);
      }
      // Identical message for all failure modes — no enumeration signal.
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    await db.resetUserFailedLogin(email_lc);
    // Capture authRedirect BEFORE regenerate — regenerate destroys the old
    // session, so reading it inside the callback always returns undefined.
    const preserved = req.session.authRedirect;
    const safeRedirect = (typeof preserved === 'string' && preserved.startsWith('/') && !preserved.startsWith('//'))
      ? preserved
      : '/book';
    // Regenerate session to prevent fixation
    req.session.regenerate(err => {
      if (err) return res.status(500).json({ error: 'Login failed' });
      const { password: _pw, ...userForSession } = user;
      req.session.user = userForSession;
      res.json({ ok: true, redirect: safeRedirect });
    });
  } catch (e) {
    console.error('Login error:', e);
    res.status(500).json({ error: 'Login failed. Please try again.' });
  }
});

// Logout
router.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('connect.sid');
    res.json({ ok: true });
  });
});
router.get('/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('connect.sid');
    res.redirect('/');
  });
});

// ── Forgot password ──────────────────────────────────────────────────────────
// Generates a single-use, 60-minute token and emails a reset link. We ALWAYS
// return success regardless of whether the email exists — prevents account
// enumeration. The token is unguessable (256 bits of CSPRNG entropy).
const email = require('../lib/email');
const crypto = require('crypto');
const forgotLimiter = rateLimit({ bucket: 'forgot', max: 5, windowMs: 60 * 60 * 1000 });

router.post('/forgot', forgotLimiter, async (req, res) => {
  try {
    const rawEmail = (req.body && req.body.email) ? String(req.body.email) : '';
    const email_lc = rawEmail.toLowerCase().trim();
    // Always respond OK to avoid enumeration. Do the lookup + email send in
    // the background so the response time isn't a timing oracle either.
    res.json({ ok: true });

    if (!email_lc || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email_lc)) return;

    const user = await db.getUserByEmail(email_lc);
    if (!user || !user.password) {
      // No account, or account uses Google OAuth only — nothing to reset.
      return;
    }
    const token = crypto.randomBytes(32).toString('hex');
    try {
      await db.createPasswordResetToken({ token, userId: user.id, email: email_lc });
    } catch (e) {
      console.error('[forgot] createPasswordResetToken failed:', e.message);
      return;
    }

    // Use the shop's email config so the email comes from the shop's branded sender.
    let biz = 'Your Business', emailCfg = null, shopAppUrl = null;
    try {
      const [cfg, ec] = await Promise.all([db.getConfig(req.shopId), db.getEmailConfig(req.shopId)]);
      if (cfg && cfg.businessName) biz = cfg.businessName;
      if (cfg && cfg.appUrl)       shopAppUrl = cfg.appUrl;
      emailCfg = ec;
    } catch (_e) {}

    // Build the reset link. Prefer the per-shop appUrl (so a reset triggered
    // on Tmaris never lands the customer on Elite Cuts), then env APP_URL,
    // then the request host.
    const appUrl = shopAppUrl || process.env.APP_URL || (req.protocol + '://' + req.get('host'));
    const resetUrl = appUrl.replace(/\/+$/, '') + '/reset-password?token=' + encodeURIComponent(token);

    email.sendPasswordReset(email_lc, user.name, resetUrl, biz, emailCfg)
      .then(r => { if (r && r.fallback) console.warn('[forgot] reset email sent via ENV fallback (shop transport failed) for shop', req.shopId); })
      .catch(e => console.error('[forgot] sendPasswordReset failed for shop', req.shopId, '-', e.message));
  } catch (e) {
    // We already responded ok:true — log only.
    console.error('Forgot password error:', e);
  }
});

// Verify a reset token without consuming it. Used by the reset page on load
// so we can show "link expired" up-front instead of after the user types a
// new password.
router.get('/reset/verify', async (req, res) => {
  try {
    const token = String((req.query && req.query.token) || '').trim();
    if (!token || token.length < 32 || token.length > 200) {
      return res.status(400).json({ ok: false, error: 'Invalid token.' });
    }
    const row = await db.getPasswordResetByToken(token);
    if (!row) return res.status(404).json({ ok: false, error: 'Invalid or expired link.' });
    if (row.usedAt) return res.status(410).json({ ok: false, error: 'This link has already been used.' });
    if (new Date(row.expiresAt) <= new Date()) {
      return res.status(410).json({ ok: false, error: 'This link has expired. Request a new one.' });
    }
    return res.json({ ok: true, email: row.email });
  } catch (e) {
    console.error('Reset verify error:', e);
    res.status(500).json({ ok: false, error: 'Could not verify link.' });
  }
});

const resetLimiter = rateLimit({ bucket: 'reset', max: 10, windowMs: 60 * 60 * 1000 });
router.post('/reset', resetLimiter, async (req, res) => {
  try {
    const { token, password } = req.body || {};
    if (!token || typeof token !== 'string') return res.status(400).json({ error: 'Token required.' });
    if (!password || typeof password !== 'string') return res.status(400).json({ error: 'Password required.' });
    if (password.length < 8)  return res.status(400).json({ error: 'Password must be 8+ characters.' });
    if (password.length > 200) return res.status(400).json({ error: 'Password too long.' });

    const row = await db.getPasswordResetByToken(token);
    if (!row)              return res.status(404).json({ error: 'Invalid or expired link.' });
    if (row.usedAt)        return res.status(410).json({ error: 'This link has already been used.' });
    if (new Date(row.expiresAt) <= new Date()) {
      return res.status(410).json({ error: 'This link has expired. Request a new one.' });
    }

    const hash = await bcrypt.hash(password, 12);
    await db.updateUserPassword(row.userId, hash);
    await db.markPasswordResetUsed(token);

    // Kill any existing session — force a fresh login with the new password.
    if (req.session) {
      req.session.destroy(() => {
        res.clearCookie('connect.sid');
        res.json({ ok: true, redirect: '/login' });
      });
      return;
    }
    res.json({ ok: true, redirect: '/login' });
  } catch (e) {
    console.error('Reset password error:', e);
    res.status(500).json({ error: 'Reset failed. Please try again.' });
  }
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
    const redir = req.query.redirect;
    if (redir && redir.startsWith('/') && !redir.startsWith('//')) {
      req.session.authRedirect = redir;
    }
    next();
  }, passport.authenticate('google', { scope: ['profile', 'email'] }));

  router.get('/google/callback',
    passport.authenticate('google', { failureRedirect: '/login?error=google' }),
    (req, res) => {
      const { password: _pw, ...userForSession } = req.user || {};
      req.session.user = userForSession;
      const redirect = req.session.authRedirect || '/book';
      delete req.session.authRedirect;
      const safeRedirect = (redirect.startsWith('/') && !redirect.startsWith('//')) ? redirect : '/book';
      if (!req.user.phone) {
        return res.redirect('/complete-profile?next=' + encodeURIComponent(safeRedirect));
      }
      res.redirect(safeRedirect);
    }
  );
}

module.exports = router;