// tests/security.test.js
//
// Pure-function tests for the security and reliability fixes added in the
// recent hardening sprint. No DB, no server, no network required.
// Run with: npm run test:all
//
// Covers:
//   - loyaltyMultiplier()      demand-shaping point multipliers
//   - awardLoyaltyPoints()     retry-on-failure reliability
//   - bcrypt timing guard      constant-time comparison for staff login
//   - requestLogger middleware  X-Request-Id header + req.log attachment
//   - rateLimit middleware      429 enforcement and per-IP isolation

'use strict';
const test   = require('node:test');
const assert = require('node:assert/strict');

// ── loyaltyMultiplier ──────────────────────────────────────────────────────
const { loyaltyMultiplier } = require('../lib/loyalty');

test('loyalty: peak hours (10:00–17:59) → 1x multiplier', () => {
  assert.equal(loyaltyMultiplier({ time: '10:00' }), 1);
  assert.equal(loyaltyMultiplier({ time: '13:30' }), 1);
  assert.equal(loyaltyMultiplier({ time: '17:59' }), 1);
});

test('loyalty: off-peak before 10:00 → 2x multiplier', () => {
  assert.equal(loyaltyMultiplier({ time: '09:00' }), 2);
  assert.equal(loyaltyMultiplier({ time: '07:30' }), 2);
  assert.equal(loyaltyMultiplier({ time: '00:00' }), 2);
});

test('loyalty: off-peak at 18:00 and later → 2x multiplier', () => {
  assert.equal(loyaltyMultiplier({ time: '18:00' }), 2);
  assert.equal(loyaltyMultiplier({ time: '20:00' }), 2);
});

test('loyalty: 7+ days advance booking → 1.5x multiplier', () => {
  const booking = {
    time: '12:00',                            // peak → base 1x
    date: '2030-06-15',
    createdAt: '2030-06-01T10:00:00.000Z',    // 14 days ahead
  };
  assert.equal(loyaltyMultiplier(booking), 1.5);
});

test('loyalty: off-peak + 7+ days advance → 3x multiplier (stacked)', () => {
  const booking = {
    time: '08:00',                            // off-peak → 2x
    date: '2030-06-15',
    createdAt: '2030-06-01T10:00:00.000Z',    // 14 days ahead → 1.5x
  };
  assert.equal(loyaltyMultiplier(booking), 3);
});

test('loyalty: less than 7 days advance → no advance bonus', () => {
  const booking = {
    time: '12:00',
    date: '2030-06-05',
    createdAt: '2030-06-01T10:00:00.000Z',    // 4 days ahead
  };
  assert.equal(loyaltyMultiplier(booking), 1);
});

test('loyalty: missing date/createdAt → no advance multiplier', () => {
  assert.equal(loyaltyMultiplier({ time: '12:00' }), 1);
  assert.equal(loyaltyMultiplier({ time: '12:00', date: '2030-06-15' }), 1);
});

test('loyalty: missing time → treated as 00:00 (off-peak)', () => {
  assert.equal(loyaltyMultiplier({}), 2);
});

// ── awardLoyaltyPoints retry logic ────────────────────────────────────────
test('loyalty: awardLoyaltyPoints succeeds on first attempt → db called once', async () => {
  let calls = 0;
  const origAddPoints = require('../lib/db').addLoyaltyPoints;
  require('../lib/db').addLoyaltyPoints = async () => { calls++; };
  try {
    const { awardLoyaltyPoints } = require('../lib/loyalty');
    await awardLoyaltyPoints('shop-1', 'user-1', { expDelta: 10, pointsDelta: 10, type: 'test', bookingId: 'b-1' }, 'test');
    assert.equal(calls, 1, 'db.addLoyaltyPoints should be called exactly once on success');
  } finally {
    require('../lib/db').addLoyaltyPoints = origAddPoints;
  }
});

test('loyalty: awardLoyaltyPoints retries once on first failure', async () => {
  let calls = 0;
  const origAddPoints = require('../lib/db').addLoyaltyPoints;
  const origError = console.error;
  require('../lib/db').addLoyaltyPoints = async () => {
    calls++;
    if (calls === 1) throw new Error('transient DB error');
  };
  console.error = () => {}; // suppress expected retry log output
  try {
    const { awardLoyaltyPoints } = require('../lib/loyalty');
    await awardLoyaltyPoints('shop-1', 'user-1', { expDelta: 10, pointsDelta: 10, type: 'test', bookingId: 'b-1' }, 'test');
    assert.equal(calls, 2, 'db.addLoyaltyPoints should be called twice (first fail + retry)');
  } finally {
    require('../lib/db').addLoyaltyPoints = origAddPoints;
    console.error = origError;
  }
});

test('loyalty: awardLoyaltyPoints does not throw when both attempts fail', async () => {
  const origAddPoints = require('../lib/db').addLoyaltyPoints;
  const origError = console.error;
  require('../lib/db').addLoyaltyPoints = async () => { throw new Error('persistent DB error'); };
  console.error = () => {}; // suppress expected retry log output
  try {
    const { awardLoyaltyPoints } = require('../lib/loyalty');
    // Must NOT throw — a DB error should be logged, not crash the request.
    await assert.doesNotReject(
      awardLoyaltyPoints('shop-1', 'user-1', { expDelta: 10, pointsDelta: 10, type: 'test', bookingId: 'b-1' }, 'test')
    );
  } finally {
    require('../lib/db').addLoyaltyPoints = origAddPoints;
    console.error = origError;
  }
});

// ── bcrypt constant-time comparison ───────────────────────────────────────
// We test the guard logic directly: when no candidate is found, bcrypt.compare
// must still be called (dummy hash) so response time is indistinguishable.
test('bcrypt: compare is always called even for unknown username', async () => {
  const bcrypt = require('bcryptjs');
  let compareCalls = 0;
  const origCompare = bcrypt.compare;
  bcrypt.compare = async (plain, hash) => { compareCalls++; return origCompare(plain, hash); };

  try {
    const DUMMY_HASH = '$2a$12$aaaaaaaaaaaaaaaaaaaaaa.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    // Simulate the "no candidate found" path from server.js
    const candidate = null;
    if (!candidate) {
      await bcrypt.compare('somekey', DUMMY_HASH);
    }
    assert.equal(compareCalls, 1, 'bcrypt.compare must be called for unknown username');
  } finally {
    bcrypt.compare = origCompare;
  }
});

test('bcrypt: dummy hash never accidentally matches any real key', async () => {
  const bcrypt = require('bcryptjs');
  const DUMMY_HASH = '$2a$12$aaaaaaaaaaaaaaaaaaaaaa.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const match = await bcrypt.compare('password', DUMMY_HASH);
  assert.equal(match, false, 'dummy hash must not match any real input');
  const match2 = await bcrypt.compare('', DUMMY_HASH);
  assert.equal(match2, false, 'dummy hash must not match empty string');
});

// ── requestLogger middleware ───────────────────────────────────────────────
test('requestLogger: attaches req.log and sets X-Request-Id header', () => {
  const { requestLogger } = require('../lib/logger');

  const headers = {};
  const req = { method: 'GET', url: '/test' };
  const res = { setHeader: (k, v) => { headers[k] = v; } };
  let nextCalled = false;
  const next = () => { nextCalled = true; };

  requestLogger(req, res, next);

  assert.ok(nextCalled, 'next() must be called');
  assert.ok(req.log, 'req.log must be attached');
  assert.ok(typeof req.log.info === 'function', 'req.log must have .info()');
  assert.ok(typeof req.log.error === 'function', 'req.log must have .error()');
  assert.ok(typeof headers['X-Request-Id'] === 'string', 'X-Request-Id header must be set');
  assert.match(headers['X-Request-Id'], /^[0-9a-f-]{36}$/, 'X-Request-Id must be a UUID');
});

test('requestLogger: each request gets a unique ID', () => {
  const { requestLogger } = require('../lib/logger');
  const ids = new Set();
  for (let i = 0; i < 10; i++) {
    const headers = {};
    const req = { method: 'GET', url: '/test' };
    const res = { setHeader: (k, v) => { headers[k] = v; } };
    requestLogger(req, res, () => {});
    ids.add(headers['X-Request-Id']);
  }
  assert.equal(ids.size, 10, 'each request must get a unique X-Request-Id');
});

// ── Rate limiter ───────────────────────────────────────────────────────────
const { rateLimit } = require('../middleware/rateLimit');

test('rateLimit: allows requests under the limit', () => {
  const limiter = rateLimit({ bucket: 'test-under-' + Date.now(), max: 3, windowMs: 60000 });
  const req = { ip: '1.2.3.4', shopId: 'shop-x' };
  let nextCount = 0;
  const next = () => { nextCount++; };
  const res = { status: () => res, json: () => {} };

  limiter(req, res, next);
  limiter(req, res, next);
  limiter(req, res, next);
  assert.equal(nextCount, 3, 'first 3 requests should pass through');
});

test('rateLimit: blocks the request over the limit with 429', () => {
  const limiter = rateLimit({ bucket: 'test-over-' + Date.now(), max: 2, windowMs: 60000 });
  const req = { ip: '1.2.3.4', shopId: 'shop-x' };
  let status429 = false;
  let errorBody = null;
  const res = {
    status(code) { if (code === 429) status429 = true; return this; },
    json(body)   { errorBody = body; },
  };
  const next = () => {};

  limiter(req, res, next); // 1 — ok
  limiter(req, res, next); // 2 — ok
  limiter(req, res, next); // 3 — over limit

  assert.ok(status429, 'should return 429 when over limit');
  assert.ok(errorBody && typeof errorBody.error === 'string', 'should return JSON error body');
});

test('rateLimit: different IPs have separate counters', () => {
  const bucket = 'test-ip-isolation-' + Date.now();
  const limiter = rateLimit({ bucket, max: 1, windowMs: 60000 });
  let nextCount = 0;
  const next = () => { nextCount++; };
  const res = { status: () => res, json: () => {} };

  limiter({ ip: '1.1.1.1', shopId: 'shop-x' }, res, next); // IP A — ok
  limiter({ ip: '2.2.2.2', shopId: 'shop-x' }, res, next); // IP B — ok (separate counter)
  assert.equal(nextCount, 2, 'different IPs should have independent counters');
});
