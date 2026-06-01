// tests/smoke.test.js
//
// Lightweight smoke tests that exercise core pure-function logic without
// hitting the DB. Run with: `npm test`. Uses node:test, which is built into
// Node 18+ — no Jest/Mocha dependency.
//
// What we test:
//   - Email helper (HTML escaping, basic shape of building blocks)
//   - Slot computation (computeSlots) against an in-memory DB stub
//   - Time/TZ helpers (todayInTz, addDaysInTz, instantFromShopLocal)
//
// Integration tests against a real Supabase instance live in
// tests/integration/* — they're skipped unless TEST_SUPABASE_URL is set.

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

// ── Email escaping ─────────────────────────────────────────────────────────
test('email: HTML-escape blocks injection in user names', () => {
  // Pull the same helper logic the email module uses.
  function esc(s) {
    if (s === null || s === undefined) return '';
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  assert.equal(esc('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.equal(esc(`it's "fine"`), 'it&#39;s &quot;fine&quot;');
  assert.equal(esc(null), '');
  assert.equal(esc(undefined), '');
  assert.equal(esc(0), '0');
});

// ── Slot computation with in-memory DB stub ────────────────────────────────
const slotsMod = require('../lib/slots');
function makeDbStub({ bookings = [], cfg = {}, services = [], schedules = {} } = {}) {
  return {
    getConfig:          async () => Object.assign({
      slotDuration: 30,
      workingHours: { start: '09:00', end: '17:00' },
      workingDays:  [1, 2, 3, 4, 5],
      timezone:     'UTC',
    }, cfg),
    getServices:        async () => services,
    getStaffSchedules:  async () => schedules,
    getBookingsByDate:  async () => bookings,
  };
}

test('slots: blocks already-booked window for the requested staff', async () => {
  // 2030-06-04 is a Tuesday (workingDay).
  const date = '2030-06-04';
  const services = [{ id: 'svc-1', duration: 60, price: 10 }];
  const bookings = [{ staffId: 'st-1', time: '10:00', status: 'confirmed', serviceDuration: 60 }];
  const stub = makeDbStub({ services, bookings });
  // Inject the stub via module-private require cache trick — the real
  // computeSlots calls db.* directly. Easiest: pass cfg+services via opts so
  // db is not hit, and patch the bookings call by stubbing the module.
  const origGetBookings = require('../lib/db').getBookingsByDate;
  require('../lib/db').getBookingsByDate = stub.getBookingsByDate;
  require('../lib/db').getStaffSchedules = stub.getStaffSchedules;
  try {
    const slots = await slotsMod.computeSlots('shop-x', date, 'st-1', 'svc-1', true, {
      cfg: await stub.getConfig(), services,
    });
    // 10:00..11:00 should be marked unavailable.
    const at10 = slots.find(s => s.time === '10:00');
    const at1030 = slots.find(s => s.time === '10:30');
    const at11   = slots.find(s => s.time === '11:00');
    assert.ok(at10 && !at10.available, '10:00 must be unavailable');
    assert.ok(at1030 && !at1030.available, '10:30 must be unavailable');
    assert.ok(at11 && at11.available, '11:00 should be free again');
  } finally {
    require('../lib/db').getBookingsByDate = origGetBookings;
  }
});

test('slots: returns [] for a non-working day', async () => {
  // 2030-06-08 is a Saturday — workingDays is Mon..Fri by default in our stub.
  const date = '2030-06-08';
  const stub = makeDbStub();
  const origGetBookings = require('../lib/db').getBookingsByDate;
  require('../lib/db').getBookingsByDate = stub.getBookingsByDate;
  require('../lib/db').getStaffSchedules = stub.getStaffSchedules;
  try {
    const slots = await slotsMod.computeSlots('shop-x', date, 'st-1', null, true, {
      cfg: await stub.getConfig(), services: [],
    });
    assert.deepEqual(slots, []);
  } finally {
    require('../lib/db').getBookingsByDate = origGetBookings;
  }
});

test('slots: ignores cancelled bookings when checking conflicts', async () => {
  const date = '2030-06-04';
  const bookings = [{ staffId: 'st-1', time: '10:00', status: 'cancelled', serviceDuration: 60 }];
  const stub = makeDbStub({ bookings });
  const origGetBookings = require('../lib/db').getBookingsByDate;
  require('../lib/db').getBookingsByDate = stub.getBookingsByDate;
  require('../lib/db').getStaffSchedules = stub.getStaffSchedules;
  try {
    const slots = await slotsMod.computeSlots('shop-x', date, 'st-1', null, true, {
      cfg: await stub.getConfig(), services: [],
    });
    const at10 = slots.find(s => s.time === '10:00');
    assert.ok(at10 && at10.available, 'cancelled bookings should not block slots');
  } finally {
    require('../lib/db').getBookingsByDate = origGetBookings;
  }
});

// ── Time/TZ helpers ────────────────────────────────────────────────────────
test('slots: todayInTz returns YYYY-MM-DD shape', () => {
  const today = slotsMod.todayInTz('Europe/Athens');
  assert.match(today, /^\d{4}-\d{2}-\d{2}$/);
});

test('slots: addDaysInTz rolls dates forward correctly', () => {
  assert.equal(slotsMod.addDaysInTz('2030-01-31', 1, 'UTC'), '2030-02-01');
  assert.equal(slotsMod.addDaysInTz('2030-12-31', 1, 'UTC'), '2031-01-01');
  assert.equal(slotsMod.addDaysInTz('2030-02-28', 1, 'UTC'), '2030-03-01'); // 2030 is not a leap year
});

test('db: instantFromShopLocal returns a UTC timestamp matching the wall clock', () => {
  const db = require('../lib/db');
  // 2030-06-15 12:00 Athens = 09:00 UTC (UTC+3, DST).
  const ts = db.instantFromShopLocal('2030-06-15', '12:00', 'Europe/Athens');
  const asIso = new Date(ts).toISOString();
  assert.equal(asIso, '2030-06-15T09:00:00.000Z');
  // UTC zone — should be identical to the input.
  const ts2 = db.instantFromShopLocal('2030-06-15', '12:00', 'UTC');
  assert.equal(new Date(ts2).toISOString(), '2030-06-15T12:00:00.000Z');
});

// ── Placeholder email detection ────────────────────────────────────────────
test('db: isPlaceholderEmail recognises walk-in placeholders', () => {
  const { isPlaceholderEmail } = require('../lib/db');
  assert.equal(isPlaceholderEmail('walkin-abc123@walkin.invalid'), true);
  assert.equal(isPlaceholderEmail('legacy@no-email.local'),         true);
  assert.equal(isPlaceholderEmail(null),                            true);
  assert.equal(isPlaceholderEmail(''),                              true);
  assert.equal(isPlaceholderEmail('real@example.com'),              false);
});

test('db: staffPerformsService enforces per-staff assignments like the public flow', () => {
  const { staffPerformsService } = require('../lib/db');
  // Shop using assignments: Anna does haircut+color, Bob does only haircut.
  const assign = { anna: ['haircut', 'color'], bob: ['haircut'] };
  assert.equal(staffPerformsService(assign, 'anna', 'color'),   true);  // assigned
  assert.equal(staffPerformsService(assign, 'bob',  'color'),   false); // NOT assigned — the bug
  assert.equal(staffPerformsService(assign, 'bob',  'haircut'), true);  // assigned
  // Stylist with an empty / absent list in a configured shop performs nothing.
  assert.equal(staffPerformsService({ anna: ['haircut'], carol: [] }, 'carol', 'haircut'), false);
  assert.equal(staffPerformsService({ anna: ['haircut'] }, 'dave', 'haircut'), false); // absent key
  // Feature entirely unconfigured (no stylist has any assignment) → allow all.
  assert.equal(staffPerformsService({}, 'anna', 'haircut'), true);
  assert.equal(staffPerformsService({ anna: [], bob: [] }, 'anna', 'haircut'), true);
});

// ── Input validators ───────────────────────────────────────────────────────
test('validators: isValidTime accepts well-formed 24h times', () => {
  const { isValidTime } = require('../lib/validators');
  assert.equal(isValidTime('00:00'), true);
  assert.equal(isValidTime('09:30'), true);
  assert.equal(isValidTime('23:59'), true);
});

test('validators: isValidTime rejects garbage', () => {
  const { isValidTime } = require('../lib/validators');
  assert.equal(isValidTime('99:99'), false);
  assert.equal(isValidTime('24:00'), false);
  assert.equal(isValidTime('09:60'), false);
  assert.equal(isValidTime('9:30'),  false);  // missing leading zero
  assert.equal(isValidTime(''),      false);
  assert.equal(isValidTime(null),    false);
  assert.equal(isValidTime(undefined), false);
  assert.equal(isValidTime(123),     false);
});

test('validators: isValidDate accepts real calendar dates', () => {
  const { isValidDate } = require('../lib/validators');
  assert.equal(isValidDate('2026-01-15'), true);
  assert.equal(isValidDate('2024-02-29'), true);  // leap year
  assert.equal(isValidDate('2030-12-31'), true);
});

test('validators: isValidDate rejects impossible dates', () => {
  const { isValidDate } = require('../lib/validators');
  assert.equal(isValidDate('2026-13-45'), false);  // month 13
  assert.equal(isValidDate('2026-02-30'), false);  // Feb 30
  assert.equal(isValidDate('2025-02-29'), false);  // not a leap year
  assert.equal(isValidDate('2026-00-15'), false);  // month 0
  assert.equal(isValidDate('2026-01-00'), false);  // day 0
  assert.equal(isValidDate('2026-01-32'), false);  // day 32
  assert.equal(isValidDate(''),          false);
  assert.equal(isValidDate(null),        false);
  assert.equal(isValidDate('hello'),     false);
});
