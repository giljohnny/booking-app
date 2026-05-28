// server.js
require('dotenv').config();
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const cors = require('cors');
const path = require('path');
const passport = require('passport'); // may be undefined if OAuth disabled

const db = require('./lib/db');
const { logger, requestLogger } = require('./lib/logger');
const { attachReqCache } = require('./middleware/cache');
const { parseCookies, csrfTokenMiddleware, csrfProtection } = require('./middleware/csrf');
const { startJobs } = require('./jobs');

const app = express();
const PORT = process.env.PORT || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

if (IS_PROD) app.set('trust proxy', 1);
app.use(requestLogger);

// Shop ID middleware
// SECURITY: the candidate id is validated against the `shops` table before
// being trusted. Without this, any anonymous request could set
// `X-Shop-Id: <other-shop>` and hit another tenant's public data.
// Successful lookups are cached for 5 minutes per id to keep this cheap.
// Note: this middleware is registered AFTER session middleware so it can
// honour the shop pinned to a staff session.
const DEFAULT_SHOP_ID = process.env.SHOP_ID || 'demo-shop';
const SHOP_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/; // sanity check before DB call
const _shopIdCache = new Map(); // id -> { ok: boolean, exp: epochMs }
const SHOP_ID_TTL_MS = 5 * 60 * 1000;

async function isValidShopId(id) {
  if (!id || !SHOP_ID_RE.test(id)) return false;
  const cached = _shopIdCache.get(id);
  const now = Date.now();
  if (cached && cached.exp > now) return cached.ok;
  let ok = false;
  try {
    const { data, error } = await db.getClient()
      .from('shops').select('id').eq('id', id).maybeSingle();
    ok = !error && !!data;
  } catch (_e) { ok = false; }
  _shopIdCache.set(id, { ok, exp: now + SHOP_ID_TTL_MS });
  if (_shopIdCache.size > 500) {
    const firstKey = _shopIdCache.keys().next().value;
    _shopIdCache.delete(firstKey);
  }
  return ok;
}

async function shopIdMiddleware(req, res, next) {
  // Skip pure static-asset paths — they don't read req.shopId and we don't
  // want to add a DB roundtrip (cached after first hit, but still) per asset.
  // Anything served from /public has an extension; anything else is dynamic.
  const p = req.path;
  if (p.includes('.') && !p.startsWith('/api') && !p.startsWith('/staff/api') && !p.startsWith('/auth')) {
    return next();
  }
  // Staff sessions are pinned to a shop at login — they must use that one.
  // (auth middleware also rejects mismatched shops, but enforcing here means
  // the wrong shopId can never leak through any non-auth path either.)
  // Exception: skip the pin on the login route itself so a stale session from
  // a different shop never blocks logging into a newly configured shop.
  if (req.session && req.session.staff && req.session.staff.shopId && req.path !== '/staff/login') {
    req.shopId = req.session.staff.shopId;
    return next();
  }
  const candidate = req.headers['x-shop-id'] || req.query.shopId || DEFAULT_SHOP_ID;
  if (await isValidShopId(candidate)) {
    req.shopId = candidate;
  } else if (await isValidShopId(DEFAULT_SHOP_ID)) {
    req.shopId = DEFAULT_SHOP_ID;
  } else {
    // No valid shop at all — let downstream handlers 500 / no-op rather than
    // expose cross-tenant data under a fabricated id.
    return res.status(400).json({ error: 'Unknown shop.' });
  }
  next();
}

// Security & parsing
// CSP: keep it permissive enough for the existing inline scripts/styles in the
// Third-party allowances:
//   - https://*.tile.openstreetmap.org → OSM map tiles (Leaflet)
//   - https://fonts.googleapis.com / https://fonts.gstatic.com → Google Fonts
//   - imgSrc uses 'https:' (any HTTPS image) because staff photos and shop logos
//     are user-supplied URLs from arbitrary hosts (Pexels, GitHub, postimages, etc.)
// All JS libs (Leaflet, jsQR, qrcode-generator) are self-hosted under public/js/.
//
// scriptSrc uses 'unsafe-inline' because the app has many inline <script> blocks
// across 13 HTML files. The hash-based approach was tried but broke on every
// inline script edit. The real mitigation is that onclick= attributes have all
// been removed; the remaining inline scripts are page-init logic, not user input.
// TODO: extract inline scripts to external .js files to drop unsafe-inline.
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc:  ["'self'", "'unsafe-inline'"],
      styleSrc:   ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      imgSrc:     ["'self'", 'data:', 'https:'],
      fontSrc:    ["'self'", 'data:', 'https://fonts.gstatic.com'],
      // connectSrc covers explicit fetch/XHR/EventSource/WebSocket,
      // <link rel="preconnect"> hints, AND the speculative-preconnect
      // browsers do for cross-origin <a href> URLs when they become
      // visible or hovered. Enumerating every host (Google Fonts, OSM,
      // Google Maps, tile servers, nominatim, …) turned into whack-a-
      // mole — each Leaflet pin's "Open in Maps" link triggers a
      // speculative connect, multiplied across N tiles + N pins, which
      // is where the 78-violation explosion was coming from.
      //
      // Switching to the same posture as imgSrc ('self' + 'https:')
      // keeps real protection (blocks mixed-content HTTP, blocks data:
      // exfiltration, blocks WebSockets unless explicitly allowed) but
      // accepts that any HTTPS origin the page legitimately links to
      // can have its connection sped up by the browser. That's a
      // sensible trade since we don't load executable code from those
      // origins — scriptSrc stays strict 'self' + 'unsafe-inline'.
      connectSrc: ["'self'", 'https:'],
      frameAncestors: ["'none'"],
      objectSrc:  ["'none'"],
      baseUri:    ["'self'"],
      formAction: ["'self'"],
      // Browser-side reporter — POSTs a JSON body to /api/csp-report on
      // every violation so the next time we hit a CSP issue we get the
      // exact blocked URL in the server log instead of a redacted UA
      // message. (The older `report-uri` syntax is what most browsers
      // still honour; report-to via Reporting API is opt-in.)
      reportUri:  ['/api/csp-report'],
      upgradeInsecureRequests: IS_PROD ? [] : null,
    },
  },
  crossOriginEmbedderPolicy: false,
}));
app.use(cors({
  origin: IS_PROD ? (process.env.APP_URL || false) : true,
  credentials: true,
}));

// Canonical host redirect — if someone hits the platform URL (e.g. the
// *.onrender.com hostname) directly, bounce them to APP_URL so the
// underlying host never appears in the browser bar. No-op if APP_URL
// isn't set, or in dev.
app.use((req, res, next) => {
  if (!IS_PROD) return next();
  const appUrl = process.env.APP_URL;
  if (!appUrl) return next();
  let canonicalHost;
  try { canonicalHost = new URL(appUrl).host; } catch { return next(); }
  const currentHost = req.get('host');
  if (currentHost && currentHost !== canonicalHost) {
    return res.redirect(301, appUrl.replace(/\/+$/, '') + req.originalUrl);
  }
  next();
});

app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: true, limit: '100kb' }));

// CSP violation sink. Browsers POST a JSON body to this endpoint whenever
// the page violates the CSP (declared via reportUri above). Logging the
// `blocked-uri` + `violated-directive` makes future regressions trivial
// to chase — no more guessing which redacted host the user saw in the
// console. Tolerates either content type (`application/csp-report` and
// `application/json`) so all browsers reach the same parser. Returns 204
// so the browser drops the response without parsing it.
app.post('/api/csp-report',
  express.json({ type: ['application/csp-report', 'application/json'], limit: '32kb' }),
  (req, res) => {
    try {
      const body = req.body || {};
      const r = body['csp-report'] || body.cspReport || body;
      console.warn('[CSP]', JSON.stringify({
        blockedURI:        r['blocked-uri']        || r.blockedURI,
        violatedDirective: r['violated-directive'] || r.violatedDirective,
        documentURI:       r['document-uri']       || r.documentURI,
        sourceFile:        r['source-file']        || r.sourceFile,
        lineNumber:        r['line-number']        || r.lineNumber,
        referrer:          r.referrer,
      }));
    } catch (e) { /* swallow — the reporter should never crash the request */ }
    res.status(204).end();
  });

// Session — persistent store via Postgres when DATABASE_URL is set.
// Falls back to MemoryStore in dev (with a clear warning in prod).
if (!process.env.SESSION_SECRET && IS_PROD) {
  console.error('FATAL: SESSION_SECRET must be set in production.');
  process.exit(1);
}

let sessionStore;
if (process.env.DATABASE_URL) {
  try {
    const pgSession = require('connect-pg-simple')(session);
    sessionStore = new pgSession({
      conString: process.env.DATABASE_URL,
      tableName: 'session',
      createTableIfMissing: true,
      pruneSessionInterval: 60 * 15, // prune expired rows every 15 min
    });
    console.log('   Session store: Postgres (connect-pg-simple)');
  } catch (e) {
    console.error('   Session store init failed, falling back to MemoryStore:', e.message);
    sessionStore = undefined;
  }
} else if (IS_PROD) {
  console.warn('⚠️  WARNING: DATABASE_URL not set in production — sessions stored in-memory (lost on restart, broken across instances).');
}

app.use(session({
  store: sessionStore,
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

// Shop ID + per-request cache (registered AFTER session so shopIdMiddleware
// can honour the shop pinned to a staff session).
app.use(shopIdMiddleware);
app.use(attachReqCache);

// CSRF middleware (cookie parser, token issuer, validator)
app.use(parseCookies);
app.use(csrfTokenMiddleware);
app.use(csrfProtection);

// Static files
// Landing page first — its /assets/* wins. Booking app static second — falls
// through for everything else (app.css, app.js, book.html, login.html, etc).
// SERVE_LANDING gates the marketing landing folder so tenant shops (tmaris,
// etc.) skip it and serve the booking app at `/`. Set SERVE_LANDING=true
// only on the GTREC marketing service.
if (process.env.SERVE_LANDING === 'true') {
  app.use(express.static(path.join(__dirname, 'public-landing')));
}
app.use(express.static(path.join(__dirname, 'public')));

// Routes
app.use('/auth', require('./routes/auth'));
app.use('/api/bookings', require('./routes/bookings'));
app.use('/api/waitlist', require('./routes/waitlist'));
app.use('/api/reviews', require('./routes/reviews'));
app.use('/api/loyalty', require('./routes/loyalty'));
// Staff area — all endpoints under /staff/api.
// The three routers below are *namespace partitions* of the same mount:
//   - routes/staff     → general staff endpoints (requireStaff)
//   - routes/admin     → admin-only writes      (requireAdmin)
//   - routes/analytics → admin-only analytics   (requireAdmin)
// No two of them define the same method+path; we verified this manually.
// Each handler enforces its own auth via requireStaff/requireAdmin, so the
// "shared mount" cannot grant unintended access. If you add a new route,
// pick the file whose role matches and check it doesn't already exist in
// either of the others.
app.use('/staff/api', require('./routes/staff'));
app.use('/staff/api', require('./routes/admin'));
app.use('/staff/api', require('./routes/analytics'));

// Per-tenant CSS overrides (Layer 2 visual branding). Derives a small set
// of CSS variables from the admin's single chosen brand colour using HSL
// math — admins can't pick five colours that look good together, so we
// pick the variants for them.
//
// Served as text/css with a short cache so the browser caches across page
// navigation but a colour change goes live within 60s. If no brandColor
// is set we still return 200 with an empty stylesheet (so the <link> tag
// never breaks).
app.get('/api/brand.css', async (req, res) => {
  try {
    const cfg = await req.getConfigCached();
    res.type('css');
    res.set('Cache-Control', 'public, max-age=60');
    const hex = cfg.brandColor;
    // Strict hex validation — server already sanitises on save, but defend
    // in depth in case the DB row was tampered with.
    if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) {
      return res.send('/* No brand colour set — using defaults from app.css */');
    }
    const palette = derivePalette(hex);
    res.send(
      ':root{' +
      `--purple:${palette.primary};` +
      `--purpleSoft:${palette.soft};` +
      `--purpleDk:${palette.dark};` +
      `--purpleDp:${palette.deep};` +
      `--goldHi:${palette.lift};` +
      // Legacy aliases — see app.css for the full list. These three see
      // the most use in inline styles, so override them too for safety.
      `--blue:${palette.primary};` +
      `--bd:${palette.dark};` +
      `--gold:${palette.primary};` +
      '}'
    );
  } catch (e) {
    console.error('brand.css error:', e);
    res.type('css').status(200).send('/* error generating brand.css */');
  }
});

// Convert hex → HSL → derive a 5-stop palette: a soft 8%-alpha tint, the
// primary, a "lift" (lighter for highlights), a dark, and a deep. Keeps
// the After Dark theme's existing relationships intact regardless of what
// hue the admin picks.
function derivePalette(hex) {
  const { h, s, l } = hexToHsl(hex);
  const primary = hex.toLowerCase();
  // Soft = same hue at 8% alpha. We render it as rgba() since CSS vars
  // for background/border tints in app.css use the alpha channel.
  const { r, g, b } = hexToRgb(hex);
  const soft = `rgba(${r},${g},${b},0.08)`;
  // Lift: brighter, slightly desaturated — for "highlight" needs.
  const lift = hslToHex(h, Math.max(35, s - 10), Math.min(75, l + 22));
  // Dark: deeper, more saturated. Used for headers / hover states.
  const dark = hslToHex(h, Math.min(95, s + 5), Math.max(15, l - 18));
  // Deep: deepest accent — used for some borders.
  const deep = hslToHex(h, Math.min(98, s + 8), Math.max(8, l - 28));
  return { primary, soft, lift, dark, deep };
}

function hexToRgb(hex) {
  const m = hex.replace('#', '');
  return { r: parseInt(m.slice(0, 2), 16), g: parseInt(m.slice(2, 4), 16), b: parseInt(m.slice(4, 6), 16) };
}

function hexToHsl(hex) {
  let { r, g, b } = hexToRgb(hex);
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h, s, l = (max + min) / 2;
  if (max === min) { h = 0; s = 0; }
  else {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: h = (g - b) / d + (g < b ? 6 : 0); break;
      case g: h = (b - r) / d + 2; break;
      default: h = (r - g) / d + 4;
    }
    h *= 60;
  }
  return { h, s: s * 100, l: l * 100 };
}

function hslToHex(h, s, l) {
  s /= 100; l /= 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r, g, b;
  if      (h < 60)  { r = c; g = x; b = 0; }
  else if (h < 120) { r = x; g = c; b = 0; }
  else if (h < 180) { r = 0; g = c; b = x; }
  else if (h < 240) { r = 0; g = x; b = c; }
  else if (h < 300) { r = x; g = 0; b = c; }
  else              { r = c; g = 0; b = x; }
  const to2 = v => Math.round((v + m) * 255).toString(16).padStart(2, '0');
  return '#' + to2(r) + to2(g) + to2(b);
}

const { rateLimit } = require('./middleware/rateLimit');
const publicApiLimiter  = rateLimit({ bucket: 'public-api',  max: 60, windowMs: 60 * 1000 });

// Public config (no auth)
app.get('/api/config/public', publicApiLimiter, async (req, res) => {
  try {
    const cfg = await req.getConfigCached();
    res.json({
      businessName: cfg.businessName, address: cfg.address, phone: cfg.phone,
      workingHours: cfg.workingHours, workingDays: cfg.workingDays,
      slotDuration: cfg.slotDuration, timezone: cfg.timezone || null,
      lat: cfg.lat || null, lng: cfg.lng || null,
      // Multi-tenant branding (Layer 1). All shapes are { en, el } so the
      // existing setLang() walker can pick them up via data-en / data-el.
      // null means "not customised — use the page's default text".
      eyebrow:       cfg.eyebrow       || null,
      heroHeadline:  cfg.heroHeadline  || null, // HTML allowed (rendered via data-en-html)
      tagline:       cfg.tagline       || null,
      ctaLabel:      cfg.ctaLabel      || null,
      ctaButton:     cfg.ctaButton     || null,
      ctaMeta:       cfg.ctaMeta       || null,
      ogDescription: cfg.ogDescription || null,
      // Layer 2: visual branding.
      logoUrl:    cfg.logoUrl    || null,
      brandColor: cfg.brandColor || null, // hex like "#3a1bb1"
    });
  } catch (e) {
    console.error('Public config error:', e);
    res.status(500).json({ error: 'Config error' });
  }
});

// Locations (public, read-only). Includes lat/lng + mapsUrl so the homepage
// map can drop pins for each location (multi-location shops). Sensitive
// fields like timezone-specific working_hours are intentionally NOT exposed
// here — admin pages have their own staff-side endpoint.
app.get('/api/locations', publicApiLimiter, async (req, res) => {
  try {
    const locations = await db.getLocations(req.shopId);
    res.json(locations.map(l => ({
      id:      l.id,
      name:    l.name,
      address: l.address || '',
      phone:   l.phone   || null,
      lat:     l.lat     != null ? Number(l.lat) : null,
      lng:     l.lng     != null ? Number(l.lng) : null,
      mapsUrl: l.mapsUrl || null,
    })));
  } catch (err) {
    res.json([]);
  }
});

// In-memory error counters for the lightweight monitoring endpoint below.
// Routes/jobs call recordError() instead of plain console.error so /api/metrics
// can show recent error rates. Counters reset on restart by design — for
// long-term dashboards, hook up Sentry/Datadog via the recordError shim.
const _errorCounts = { total: 0, byType: {} };
function recordError(type, err) {
  _errorCounts.total++;
  _errorCounts.byType[type] = (_errorCounts.byType[type] || 0) + 1;
  console.error('[error]', type, '·', err && (err.message || err));
}
// Make recordError available to route modules via app.locals.
app.locals.recordError = recordError;

// Liveness check — does the process answer? Used by Render's healthcheck.
app.get('/api/health', async (req, res) => {
  res.json({ ok: true, uptime: Math.round(process.uptime()), env: { SHOP_ID: !!process.env.SHOP_ID, SUPABASE_URL: !!process.env.SUPABASE_URL, SUPABASE_SERVICE_KEY: !!process.env.SUPABASE_SERVICE_KEY, SESSION_SECRET: !!process.env.SESSION_SECRET, DATABASE_URL: !!process.env.DATABASE_URL, APP_URL: !!process.env.APP_URL} });
});

// TEMP debug endpoint — shows resolved shop + staff list (no password data).
// Visit /api/debug/shop?token=<DEBUG_TOKEN_env> from the new shop service.
// Remove once the multi-shop login issue is diagnosed.
app.get('/api/debug/shop', async (req, res) => {
  const expected = process.env.DEBUG_TOKEN;
  if (!expected || req.query.token !== expected) {
    return res.status(404).json({ error: 'Not found' });
  }
  let shopExists = false;
  let staff = [];
  try {
    const client = db.getClient();
    const { data: shopRow } = await client.from('shops').select('id, name').eq('id', req.shopId).maybeSingle();
    shopExists = !!shopRow;
    const { data: staffRows } = await client
      .from('staff')
      .select('id, name, username, role, locked_until, failed_logins, auth_key_hash, auth_key')
      .eq('shop_id', req.shopId);
    staff = (staffRows || []).map(s => ({
      id: s.id,
      name: s.name,
      username: s.username,
      role: s.role,
      locked_until: s.locked_until,
      failed_logins: s.failed_logins,
      has_hash: !!s.auth_key_hash,
      has_legacy_plain: !!s.auth_key,
    }));
  } catch (e) {
    return res.status(500).json({ error: 'DB error', message: e.message });
  }
  res.json({
    resolvedShopId: req.shopId,
    envShopId: process.env.SHOP_ID,
    defaultFallback: 'demo-shop',
    appUrl: process.env.APP_URL,
    serveLanding: process.env.SERVE_LANDING === 'true',
    shopExistsInDb: shopExists,
    staffCount: staff.length,
    staff,
  });
});

// TEMP credential-check debug endpoint — POST a username/key and get back
// exactly why login would fail (no session changes, no rate-limit hits).
// Remove once diagnosed.
app.post('/api/debug/login-check', express.json({ limit: '8kb' }), async (req, res) => {
  const expected = process.env.DEBUG_TOKEN;
  if (!expected || req.query.token !== expected) {
    return res.status(404).json({ error: 'Not found' });
  }
  const bcrypt = require('bcryptjs');
  let { username, key } = req.body || {};
  if (typeof username === 'string') username = username.trim().toLowerCase();
  const result = {
    resolvedShopId: req.shopId,
    envShopId: process.env.SHOP_ID,
    usernameTyped: username,
    keyLength: typeof key === 'string' ? key.length : null,
  };
  if (!username || !key) {
    return res.json({ ...result, verdict: 'missing-username-or-key' });
  }
  try {
    const allStaff = await db.getAllStaffForAuth(req.shopId);
    result.staffCount = allStaff.length;
    result.candidatesPreview = allStaff.map(s => ({
      id: s.id,
      username: s.username,
      name: s.name,
      hasHash: !!s.auth_key_hash,
      hasLegacyPlain: !!s.auth_key,
    }));
    function slug(s) {
      return String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    }
    const candidate = allStaff.find(s => {
      const u = (s.username || '').toLowerCase();
      if (u && u === username) return true;
      const nameSlug = slug(s.name);
      const firstName = slug((s.name || '').split(' ')[0]);
      return (nameSlug && nameSlug === username) || (firstName && firstName === username);
    });
    if (!candidate) {
      return res.json({ ...result, verdict: 'no-username-match' });
    }
    result.matchedStaffId = candidate.id;
    result.matchedStaffName = candidate.name;
    result.locked_until = candidate.locked_until;
    if (candidate.locked_until && new Date(candidate.locked_until) > new Date()) {
      return res.json({ ...result, verdict: 'account-locked' });
    }
    if (candidate.auth_key_hash) {
      const ok = await bcrypt.compare(key, candidate.auth_key_hash);
      return res.json({ ...result, verdict: ok ? 'OK-credentials-valid' : 'password-mismatch-bcrypt', hashSample: candidate.auth_key_hash.slice(0, 7) + '…' });
    }
    if (candidate.auth_key) {
      const ok = candidate.auth_key === key;
      return res.json({ ...result, verdict: ok ? 'OK-credentials-valid-legacy' : 'password-mismatch-legacy-plain' });
    }
    return res.json({ ...result, verdict: 'staff-has-no-password-set' });
  } catch (e) {
    return res.status(500).json({ ...result, error: 'DB error', message: e.message });
  }
});

// Readiness check — does the DB respond? Use this for deeper monitors
// (UptimeRobot/Better Stack) so they alert on actual outages, not just on
// the process being up.
app.get('/api/ready', async (req, res) => {
  try {
    await db.getConfig(req.shopId);
    res.json({ ok: true });
  } catch (e) {
    recordError('ready_check', e);
    res.status(503).json({ ok: false });
  }
});

// Lightweight metrics endpoint. Token-gated so it's not public.
// Set METRICS_TOKEN in env, then hit `/api/metrics?token=<token>` from your
// monitor. Includes process uptime, memory, and recent error counts.
app.get('/api/metrics', (req, res) => {
  const tok = process.env.METRICS_TOKEN;
  if (!tok || req.query.token !== tok) return res.status(404).end();
  const mem = process.memoryUsage();
  res.json({
    uptimeSeconds: Math.round(process.uptime()),
    memoryMB: { rss: Math.round(mem.rss/1048576), heapUsed: Math.round(mem.heapUsed/1048576) },
    errors: _errorCounts,
    nodeVersion: process.version,
  });
});

// Helper: remove credentials before placing a user record in session memory.
function safeSessionUser(u) {
  if (!u) return u;
  const { password: _pw, ...rest } = u;
  return rest;
}

// User profile endpoints
app.get('/api/me', async (req, res) => {
  const u = req.session.user || req.user;
  if (!u) return res.status(401).json({ error: 'Not logged in' });
  try {
    const fresh = await db.getUserById(u.id);
    if (fresh) {
      req.session.user = safeSessionUser(fresh);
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
    if (fresh) req.session.user = safeSessionUser(fresh);
    res.json({ ok: true });
  } catch (e) {
    console.error('Profile update error:', e);
    res.status(500).json({ error: 'Update failed.' });
  }
});

// GDPR: data export. Returns everything we hold about the calling user as JSON.
app.get('/api/me/export', require('./middleware/auth').requireUser, async (req, res) => {
  try {
    const userId = req.currentUser.id;
    const [user, bookings, waitlist, reviews] = await Promise.all([
      db.getUserById(userId),
      db.getBookingsByUser(req.shopId, userId),
      db.getWaitlistByUser(req.shopId, userId),
      db.getReviewsByUser(req.shopId, userId),
    ]);
    const safeUser = user ? { id: user.id, name: user.name, email: user.email, phone: user.phone, provider: user.provider, marketingConsent: user.marketingConsent, createdAt: user.createdAt } : null;
    res.setHeader('Content-Disposition', 'attachment; filename="my-data.json"');
    res.json({ exportedAt: new Date().toISOString(), user: safeUser, bookings, waitlist, reviews });
  } catch (e) {
    console.error('Data export error:', e);
    res.status(500).json({ error: 'Export failed.' });
  }
});

// GDPR: right to erasure.
// We don't hard-delete the user row because bookings reference user_id (FK)
// and we keep historical bookings for business records (revenue analytics,
// tax compliance) — instead we pseudonymise: replace PII with placeholders,
// null-out credentials, mark as "deleted" via a provider tag. Future logins
// using the original email become impossible (password is null, email is
// rewritten). The user is then logged out.
app.delete('/api/me', require('./middleware/auth').requireUser, async (req, res) => {
  try {
    const userId = req.currentUser.id;
    await db.deleteUserAccount(userId);
    req.session.destroy(() => {
      res.clearCookie('connect.sid');
      res.json({ ok: true });
    });
  } catch (e) {
    console.error('Account deletion error:', e);
    res.status(500).json({ error: 'Deletion failed. Please try again or contact support.' });
  }
});

// Staff login (public)
// Per-staff lockout via bumpStaffFailedLogin is intentionally NOT used here:
// the key is checked against every staff row, so we can't attribute a failure
// to one staff member. Brute-force defence comes from the IP-based rate
// limiter below (6 attempts / 15 min / IP) combined with bcrypt's cost.
const staffLoginLimiter = rateLimit({ bucket: 'staff-login', max: 6, windowMs: 15 * 60 * 1000 });
app.post('/staff/login', staffLoginLimiter, async (req, res) => {
  try {
    let { username, key } = req.body || {};
    // Normalise: usernames are case-insensitive, trimmed; keys are not.
    if (typeof username === 'string') username = username.trim().toLowerCase();
    if (!username || !key)            return res.status(400).json({ error: 'Username and key are required.' });
    if (username.length > 64 || key.length > 200)
      return res.status(400).json({ error: 'Invalid credentials.' });

    console.log('[staff-login] attempt', {
      shopId: req.shopId,
      envShopId: process.env.SHOP_ID,
      username,
      hasSession: !!(req.session && req.session.staff),
      sessionShopId: req.session && req.session.staff && req.session.staff.shopId,
    });

    const allStaff = await db.getAllStaffForAuth(req.shopId);
    console.log('[staff-login] staff lookup', {
      shopId: req.shopId,
      count: allStaff.length,
      usernames: allStaff.map(s => s.username || `(name-slug:${(s.name || '').split(' ')[0].toLowerCase()})`),
    });

    // Match against the `username` column first. If the column is missing or
    // NULL for legacy rows, fall back to a slug of the staff name so people
    // can still get in before running the v7 SQL migration.
    function slug(s) {
      return String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    }
    const candidate = allStaff.find(s => {
      const u = (s.username || '').toLowerCase();
      if (u && u === username) return true;
      // Legacy fallback: typed username matches name-slug or first word of name.
      const nameSlug  = slug(s.name);
      const firstName = slug((s.name || '').split(' ')[0]);
      return (nameSlug && nameSlug === username) || (firstName && firstName === username);
    });
    // Always run bcrypt to prevent timing-based username enumeration.
    // If no candidate found, compare against a dummy hash so the response
    // time is indistinguishable from a real failed login.
    const bcrypt = require('bcryptjs');
    const DUMMY_HASH = '$2a$12$aaaaaaaaaaaaaaaaaaaaaa.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    if (!candidate) {
      console.log('[staff-login] no candidate matched username:', username);
      await bcrypt.compare(key, DUMMY_HASH);
      return res.status(401).json({ error: 'Invalid credentials.' });
    }
    console.log('[staff-login] candidate found', {
      id: candidate.id,
      shop_id: candidate.shop_id,
      hasHash: !!candidate.auth_key_hash,
      hasLegacyPlain: !!candidate.auth_key,
      locked_until: candidate.locked_until,
    });
    if (candidate.locked_until && new Date(candidate.locked_until) > new Date()) {
      await bcrypt.compare(key, DUMMY_HASH); // keep timing consistent
      return res.status(423).json({ error: 'Account temporarily locked. Try again later.' });
    }

    let ok = false;
    if (candidate.auth_key_hash) {
      ok = await bcrypt.compare(key, candidate.auth_key_hash);
    } else if (candidate.auth_key) {
      // Legacy plaintext — verify, then upgrade to hash.
      ok = (candidate.auth_key === key);
      if (ok) {
        const hash = await bcrypt.hash(key, 12);
        await db.updateStaffAuthHash(candidate.id, hash);
        // Clear plaintext column so it doesn't linger.
        try { await db.getClient().from('staff').update({ auth_key: null }).eq('id', candidate.id); } catch (_e) {}
      }
    }
    if (!ok) {
      console.log('[staff-login] password mismatch for', { id: candidate.id, username });
      return res.status(401).json({ error: 'Invalid credentials.' });
    }

    await db.resetStaffFailedLogin(candidate.id);
    req.session.regenerate((err) => {
      if (err) return res.status(500).json({ error: 'Session error' });
      req.session.staff = { id: candidate.id, shopId: candidate.shop_id, name: candidate.name, role: candidate.role };
      res.json({ ok: true, redirect: '/staff' });
    });
  } catch (e) {
    console.error('Staff login error:', e);
    res.status(500).json({ error: 'Login failed.' });
  }
});
app.get('/staff/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/staff/login'));
});

// Serve frontend pages
function servePublic(file) {
  return (req, res) => res.sendFile(path.join(__dirname, 'public', file));
}
function serveProtected(file) {
  return (req, res) => {
    const u = req.session.user || req.user;
    if (!u) {
      req.session.authRedirect = req.originalUrl;
      return res.redirect('/login?redirect=' + encodeURIComponent(req.originalUrl));
    }
    // Ensure session.user is populated even if only passport's req.user is set,
    // so downstream API endpoints (which read session.user first) stay consistent.
    if (!req.session.user && req.user) req.session.user = safeSessionUser(req.user);
    res.sendFile(path.join(__dirname, 'public', file));
  };
}
function serveStaff(file) {
  return (req, res) => {
    if (!req.session.staff) return res.redirect('/staff/login');
    res.sendFile(path.join(__dirname, 'public', file));
  };
}

// Root → GTREC marketing landing page. The booking app's own index.html
// remains reachable via the static fallback if you ever link to it directly.
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public-landing', 'index.html')));
app.get('/home', servePublic('index.html'));
app.get('/login',       servePublic('login.html'));
app.get('/forgot-password', servePublic('forgot-password.html'));
app.get('/reset-password',  servePublic('reset-password.html'));
app.get('/book',        serveProtected('book.html'));
app.get('/my-bookings', serveProtected('my-bookings.html'));
app.get('/rewards',     serveProtected('rewards.html'));
app.get('/account',     serveProtected('account.html'));
app.get('/complete-profile', serveProtected('complete-profile.html'));
app.get('/staff/login', servePublic('staff-login.html'));
app.get('/staff',       serveStaff('staff.html'));
app.get('/review',      servePublic('review.html'));

// 404 and error handler
app.use((req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => {
  recordError('unhandled', err);
  res.status(500).json({ error: 'Internal server error' });
});

// Crash visibility — without these, an unhandled rejection or uncaught
// exception in a job would silently kill the process with no log line.
process.on('unhandledRejection', (reason) => {
  logger.error({ err: reason }, 'unhandledRejection');
  recordError('unhandled_rejection', reason);
});
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'uncaughtException');
  recordError('uncaught_exception', err);
  process.exit(1);
});

// Start server and background jobs
app.listen(PORT, () => {
  console.log(`🚀 Booking SaaS running on port ${PORT}`);
  console.log(`   Default shop: ${process.env.SHOP_ID || 'demo-shop'}`);
  console.log(`   Mode: ${IS_PROD ? 'PRODUCTION' : 'development'}`);
  // Fire-and-forget schema verification — logs warnings for missing migrations
  // (claim_all_waiters RPC, job_locks table). Never blocks startup; the server
  // is already accepting traffic. See lib/db.js verifySchema() for what's checked.
  db.verifySchema().catch(e => console.warn('[schema] verification failed:', e.message));
  startJobs();
});
