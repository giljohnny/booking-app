// lib/validators.js
//
// Centralised input validation for the booking app. The previous regex-only
// checks accepted invalid values like time "99:99" or date "2026-13-45",
// which then got forwarded to Postgres and surfaced as opaque 500s. These
// helpers reject them cleanly with a 400.
//
// Keep this file small and dependency-free — it's used in hot paths.

'use strict';

// HH:MM in 24-hour format, hours 00-23, minutes 00-59.
// Examples accepted: "00:00", "09:30", "23:59"
// Examples rejected: "99:99", "24:00", "9:30", "09:60", "", null
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
function isValidTime(s) {
  return typeof s === 'string' && TIME_RE.test(s);
}

// YYYY-MM-DD in the proleptic Gregorian calendar. Month 01-12, and the day
// must be valid for that month/year (catches "2026-02-30", "2026-13-45").
// We use Date construction with explicit re-formatting to guard against the
// silent rollover behaviour of new Date(y, m, d).
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
function isValidDate(s) {
  if (typeof s !== 'string') return false;
  const m = DATE_RE.exec(s);
  if (!m) return false;
  const [, y, mo, d] = m;
  const yi = +y, mi = +mo, di = +d;
  if (mi < 1 || mi > 12) return false;
  if (di < 1 || di > 31) return false;
  // Date.UTC will roll a 2026-02-30 to 2026-03-02. Reject if anything rolled.
  const dt = new Date(Date.UTC(yi, mi - 1, di));
  return dt.getUTCFullYear() === yi
      && dt.getUTCMonth() === mi - 1
      && dt.getUTCDate() === di;
}

module.exports = { isValidTime, isValidDate };
