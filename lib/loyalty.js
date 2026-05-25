// lib/loyalty.js — pure loyalty helpers, extracted for testability.
'use strict';
const db = require('./db');

// Demand-shaping multiplier applied to loyalty points earned on booking completion.
// Off-peak hours (before 10:00 or after 18:00) → 2x
// Advance booking (7+ days ahead)              → 1.5x
// Both conditions stack → max 3x
function loyaltyMultiplier(booking) {
  let m = 1;
  const hour = parseInt((booking.time || '00:00').split(':')[0], 10);
  if (hour < 10 || hour >= 18) m *= 2;
  if (booking.date && booking.createdAt) {
    const daysAhead = (new Date(booking.date) - new Date(booking.createdAt)) / 86400000;
    if (daysAhead >= 7) m *= 1.5;
  }
  return m;
}

// Retry loyalty writes once on transient failure so points are not silently lost.
async function awardLoyaltyPoints(shopId, userId, payload, label) {
  try {
    await db.addLoyaltyPoints(shopId, userId, payload);
  } catch (e) {
    console.error(`[loyalty] ${label} first attempt failed, retrying:`, e.message);
    try {
      await db.addLoyaltyPoints(shopId, userId, payload);
    } catch (e2) {
      console.error(`[loyalty] ${label} retry also failed — points lost for user ${userId}:`, e2.message);
    }
  }
}

module.exports = { loyaltyMultiplier, awardLoyaltyPoints };
