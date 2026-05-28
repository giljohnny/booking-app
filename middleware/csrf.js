// middleware/csrf.js
const crypto = require('crypto');
const CSRF_COOKIE = 'csrf_token';

// Exempt routes where CSRF is not required.
// Login and register use window.api() which always sends the CSRF cookie token
// in X-CSRF-Token, so they are NOT exempt — removing them prevents login-CSRF
// (force-login into attacker's account). OAuth and logout remain exempt.
const CSRF_EXEMPT = new Set([
  '/auth/logout',
  '/auth/google',
  '/auth/google/callback',
  '/api/debug/login-check', // TEMP — debug endpoint, gated by DEBUG_TOKEN.
]);

// Cookie parser middleware (simple, no external dep).
// Splits on `;` and takes the FIRST `=` per pair, so cookie values that
// contain `=` (e.g. base64 padding) are preserved. decodeURIComponent is
// guarded — malformed percent-encoding would otherwise throw and crash the
// whole request.
function parseCookies(req, _res, next) {
  if (!req.cookies) {
    req.cookies = {};
    const raw = req.headers.cookie || '';
    if (raw) {
      const parts = raw.split(';');
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        const eq = p.indexOf('=');
        if (eq <= 0) continue;
        const k = p.slice(0, eq).trim();
        if (!k) continue;
        const v = p.slice(eq + 1).trim();
        try { req.cookies[k] = decodeURIComponent(v); }
        catch (_e) { req.cookies[k] = v; }
      }
    }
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