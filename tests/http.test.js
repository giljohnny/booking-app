// tests/integration/http.test.js
//
// Optional integration tests that hit a running server. Skipped automatically
// unless TEST_BASE_URL is set in the environment. Use this for staging-env
// smoke tests post-deploy:
//
//   TEST_BASE_URL=https://staging.example.com node --test tests/integration/
//
// These tests do NOT touch production data — they only call public read-only
// endpoints. If you want write tests, add them in a separate file that you
// only run against a throwaway shop.

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const BASE = process.env.TEST_BASE_URL;
const itLive = (name, fn) => {
  if (!BASE) {
    test.skip(name + ' (set TEST_BASE_URL to enable)', () => {});
  } else {
    test(name, fn);
  }
};

itLive('health endpoint responds 200', async () => {
  const res = await fetch(BASE + '/api/health');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
});

itLive('ready endpoint reports DB connectivity', async () => {
  const res = await fetch(BASE + '/api/ready');
  // 200 = DB OK, 503 = DB down. Either is a valid signal; we just want a
  // structured response not a crash.
  assert.ok(res.status === 200 || res.status === 503);
  const body = await res.json();
  assert.ok('ok' in body);
});

itLive('public config endpoint returns shop config shape', async () => {
  const res = await fetch(BASE + '/api/config/public');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(typeof body.businessName === 'string');
  assert.ok(Array.isArray(body.workingDays));
});

itLive('booking POST without auth returns 401', async () => {
  const res = await fetch(BASE + '/api/bookings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  // Either 401 (auth missing) or 403 (CSRF) — both prove the endpoint is gated.
  assert.ok(res.status === 401 || res.status === 403,
    `expected 401/403, got ${res.status}`);
});

itLive('shopId injection is rejected for unknown shop', async () => {
  const res = await fetch(BASE + '/api/config/public', {
    headers: { 'X-Shop-Id': 'definitely-not-a-real-shop-' + Date.now() },
  });
  // Either 400 (validator rejected) OR 200 (validator fell back to default
  // shop). Both prove cross-tenant injection didn't succeed. What we don't
  // want to see is a 200 whose businessName matches the injected id.
  if (res.status === 200) {
    const body = await res.json();
    assert.ok(!body.businessName.toLowerCase().includes('definitely-not'));
  } else {
    assert.equal(res.status, 400);
  }
});

