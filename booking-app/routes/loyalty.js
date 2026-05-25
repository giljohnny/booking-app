// routes/loyalty.js — customer-facing loyalty API
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../lib/db');
const { requireUser } = require('../middleware/auth');
const { rateLimit } = require('../middleware/rateLimit');

// Max 5 redemptions per IP per 15 minutes — prevents abuse of the race window
// and limits coupon farming by automated scripts.
const redeemLimiter = rateLimit({ bucket: 'loyalty-redeem', max: 5, windowMs: 15 * 60 * 1000 });

// GET /api/loyalty/account — balance, tier, recent transactions
router.get('/account', requireUser, async (req, res) => {
  try {
    const [account, txns] = await Promise.all([
      db.getLoyaltyAccount(req.shopId, req.currentUser.id),
      db.getLoyaltyTransactions(req.shopId, req.currentUser.id, 10),
    ]);
    res.json({ account, transactions: txns });
  } catch (e) {
    console.error('Loyalty account error:', e);
    res.status(500).json({ error: 'Could not load loyalty account' });
  }
});

// GET /api/loyalty/rewards — rewards available for this customer's tier
router.get('/rewards', requireUser, async (req, res) => {
  try {
    const [account, rewards, cfg] = await Promise.all([
      db.getLoyaltyAccount(req.shopId, req.currentUser.id),
      db.getLoyaltyRewards(req.shopId, true),
      db.getLoyaltyConfig(req.shopId),
    ]);
    if (!cfg.enabled) return res.json({ rewards: [], pointsName: cfg.pointsName });
    const tierOrder = { bronze: 0, silver: 1, gold: 2, vip: 3 };
    const myTierRank = tierOrder[account.tier.key] || 0;
    const enriched = rewards.map(r => ({
      ...r,
      locked: r.minTier ? (myTierRank < (tierOrder[r.minTier] || 0)) : false,
      affordable: account.points >= r.pointsCost,
    }));
    res.json({ account, rewards: enriched, pointsName: cfg.pointsName });
  } catch (e) {
    console.error('Loyalty rewards error:', e);
    res.status(500).json({ error: 'Could not load rewards' });
  }
});

// POST /api/loyalty/redeem/:rewardId — self-redeem
router.post('/redeem/:rewardId', requireUser, redeemLimiter, async (req, res) => {
  try {
    const cfg = await db.getLoyaltyConfig(req.shopId);
    if (!cfg.enabled) return res.status(400).json({ error: 'Loyalty program is not active.' });
    const result = await db.redeemReward(req.shopId, req.currentUser.id, req.params.rewardId);
    res.json({ ok: true, couponCode: result.couponCode, reward: result.reward });
  } catch (e) {
    if (e.code === 'NOT_FOUND')           return res.status(404).json({ error: 'Reward not found.' });
    if (e.code === 'TIER_REQUIRED')       return res.status(403).json({ error: 'Tier requirement not met.' });
    if (e.code === 'INSUFFICIENT_POINTS') return res.status(400).json({ error: 'Not enough points.' });
    console.error('Loyalty redeem error:', e);
    res.status(500).json({ error: 'Redemption failed.' });
  }
});

// GET /api/loyalty/redemptions — customer's coupon history
router.get('/redemptions', requireUser, async (req, res) => {
  try {
    const redemptions = await db.getLoyaltyRedemptions(req.shopId, req.currentUser.id);
    res.json({ redemptions });
  } catch (e) {
    console.error('Loyalty redemptions error:', e);
    res.status(500).json({ error: 'Could not load redemptions' });
  }
});

module.exports = router;
