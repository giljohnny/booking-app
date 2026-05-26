// core.js — shared state, helpers, safe re-exports of globals from app.js
//
// Design notes:
//  - All cross-module mutable state lives on the `state` object below. Modules
//    mutate properties on `state` (state.ME = ...) — never reassign the object
//    itself, never use `window.X`. Because `state` is a const object, property
//    writes propagate through ES module live bindings to every importer.
//  - `lang()` is a getter function that reads window.LANG live, so language
//    toggles always reflect the current value (the global LANG lives in app.js
//    and is mutated by setLang()).
//  - api / toast / setLang are wrapped (not captured) so if app.js ever
//    reassigns them, modules pick up the new reference.

// ── Shared mutable app state ─────────────────────────────────────────────────
export const state = {
  ME:              null,   // current logged-in staff member
  SVCS:            [],     // services list
  STAFFLIST:       [],     // all staff members
  ASSIGN:          {},     // { staffId: [serviceId, ...] }
  STAFF_SCHEDULES: {},     // { staffId: { workingDays, workingHours } }
  STAFF_STATS:     {},     // { staffId: { bookings, avgRating, reviewCount } }
  SHOP_CFG:        {},     // shop config (workingDays, workingHours, ...)
  LOCATIONS:       [],     // shop locations
};

// ── Live language getter ─────────────────────────────────────────────────────
// app.js holds the source-of-truth `var LANG`. We read it live every time.
export function lang() {
  return (typeof window !== 'undefined' && window.LANG) || 'en';
}

// ── Re-exports of globals defined in app.js (classic script) ────────────────
// These are wrappers so we always call the current window.* reference,
// not a stale snapshot taken at module-load time.
export function api(method, url, body) {
  if (typeof window.api !== 'function') {
    console.error('[core] window.api is not available — was /app.js loaded?');
    return Promise.resolve({ ok: false, status: 0, data: { error: 'Internal: api helper missing' } });
  }
  return window.api(method, url, body);
}
export function toast(msg, kind) {
  if (typeof window.toast === 'function') window.toast(msg, kind);
}
export function setLang(l) {
  if (typeof window.setLang === 'function') window.setLang(l);
}
export function t(en, el) {
  if (typeof window.t === 'function') return window.t(en, el);
  return lang() === 'el' ? (el || en) : en;
}

// ── Placeholder-email detection ─────────────────────────────────────────────
// Walk-in customers without a real email get a synthetic address so the
// users.email UNIQUE constraint holds. The UI must never display these — they
// look like fake/placeholder data and confuse staff. Mirrors db.isPlaceholderEmail.
export function isPlaceholderEmail(email) {
  if (!email) return true;
  return /@walkin\.invalid$/i.test(email) || /@no-email\.local$/i.test(email);
}

// ── HTML / attribute escaping ────────────────────────────────────────────────
export function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c];
  });
}
export function escapeAttr(s) { return escapeHtml(s); }

// ── Date/time utilities ──────────────────────────────────────────────────────
export function todayIso() { return new Date().toISOString().split('T')[0]; }

export function timeToMinutes(t) {
  const p = (t || '00:00').split(':');
  return (+p[0]) * 60 + (+p[1]);
}

export function _localIso(dt) {
  return dt.getFullYear() + '-' +
         String(dt.getMonth() + 1).padStart(2, '0') + '-' +
         String(dt.getDate()).padStart(2, '0');
}

export function _weekStartOf(dateStr) {
  const d = new Date(dateStr + 'T12:00');
  const dow = d.getDay();
  const diff = dow === 0 ? -6 : 1 - dow;
  d.setDate(d.getDate() + diff);
  return d.toISOString().split('T')[0];
}

export function _addDays(dateStr, n) {
  const d = new Date(dateStr + 'T12:00');
  d.setDate(d.getDate() + n);
  return d.toISOString().split('T')[0];
}

// ── Staff filter (admin-only slicer in the bookings tab) ────────────────────
export function currentStaffFilter() {
  const sel = document.getElementById('staffFilter');
  return sel ? sel.value : '';
}

// ── Flag SVGs (mirror of app.js definitions, available to module code) ─────
// app.js defines var FLAG_GR / FLAG_GB; in a module scope, bare identifiers
// don't resolve to globals, so we read window explicitly.
export function FLAG_GB() { return window.FLAG_GB || ''; }
export function FLAG_GR() { return window.FLAG_GR || ''; }
