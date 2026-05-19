// middleware/csrf.js
const crypto = require('crypto');
const CSRF_COOKIE = 'csrf_token';

// Exempt routes where CSRF is not required (no session yet or token‑gated)
const CSRF_EXEMPT = new Set([
  '/auth/login',
  '/auth/register',
  '/auth/logout',
  '/staff/login',
  '/auth/google',
  '/auth/google/callback',
  '/api/reviews/submit',   // token-gated already
]);

// Cookie parser middleware (simple, no external dep)
function parseCookies(req, _res, next) {
  if (!req.cookies) {
    req.cookies = {};
    const raw = req.headers.cookie || '';
    raw.split(';').forEach(p => {
      const i = p.indexOf('=');
      if (i > 0) req.cookies[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
    });
  }
  next();
}

// Issue / refresh CSRF token (paired with session)
function csrfTokenMiddleware(req, res, next) {
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(24).toString('hex');
  }
  // Mirror to a JS‑readable cookie (not HttpOnly)
  if (req.cookies[CSRF_COOKIE] !== req.session.csrfToken) {
    res.cookie(CSRF_COOKIE, req.session.csrfToken, {
      httpOnly: false,
      secure:   process.env.NODE_ENV === 'production',
      sameSite: 'strict',   // changed from lax for security
      maxAge:   7 * 24 * 60 * 60 * 1000,
    });
  }
  next();
}

// Enforce CSRF on state‑changing requests
function csrfProtection(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  if (CSRF_EXEMPT.has(req.path)) return next();
  const header = req.headers['x-csrf-token'];
  if (!header || header !== req.session.csrfToken) {
    return res.status(403).json({ error: 'CSRF token invalid or missing.' });
  }
  next();
}

module.exports = { parseCookies, csrfTokenMiddleware, csrfProtection };