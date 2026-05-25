// routes/reviews.js
const express = require('express');
const router = express.Router();
const db = require('../lib/db');
const { requireUser } = require('../middleware/auth');
const { rateLimit } = require('../middleware/rateLimit');

const reviewSubmitLimiter  = rateLimit({ bucket: 'review-submit',  max: 30, windowMs: 10 * 60 * 1000 });
const publicReadLimiter    = rateLimit({ bucket: 'reviews-public', max: 60, windowMs: 60 * 1000 });

// Public: get review details by token (for the review page)
router.get('/by-token/:token', async (req, res) => {
  try {
    const token = String(req.params.token || '').slice(0, 100);
    if (!token) return res.status(400).json({ error: 'Token required' });
    const review = await db.getReviewByToken(token);
    if (!review) return res.status(404).json({ error: 'Invalid or expired link.' });
    if (review.submittedAt) return res.status(410).json({ error: 'Review already submitted.' });

    const booking = await db.getBookingById(review.shopId, review.bookingId);
    res.json({
      staffName:   booking ? booking.staffName  : null,
      serviceName: booking ? booking.serviceName: null,
      date:        booking ? booking.date       : null,
      userName:    review.userName,
    });
  } catch (e) {
    console.error('Review fetch error:', e);
    res.status(500).json({ error: 'Could not load review' });
  }
});

// Public: submit review via token (email link)
router.post('/submit', reviewSubmitLimiter, async (req, res) => {
  try {
    const { token, rating, comment } = req.body || {};
    if (!token) return res.status(400).json({ error: 'Token required' });
    const r = Number(rating);
    if (!Number.isFinite(r) || r < 1 || r > 5) return res.status(400).json({ error: 'Rating must be 1-5' });
    const c = String(comment || '').slice(0, 300);

    const existing = await db.getReviewByToken(String(token));
    if (!existing) return res.status(404).json({ error: 'Invalid or expired link.' });
    if (existing.submittedAt) return res.status(410).json({ error: 'Review already submitted.' });

    await db.submitReview(String(token), r, c);
    db.createNotification(existing.shopId, existing.staffId, 'review_submitted', {
      bookingId: existing.bookingId, rating: Math.round(r),
      customerName: existing.userName || null,
      hasComment: !!c,
    }).catch(e => console.error('[notification] review_submitted failed:', e.message));
    // Loyalty: 5-star bonus
    if (r === 5 && existing.userId) {
      db.getLoyaltyConfig(existing.shopId).then(cfg => {
        if (!cfg.enabled) return;
        return db.addLoyaltyPoints(existing.shopId, existing.userId, {
          expDelta: cfg.expPerFiveStar || 0, pointsDelta: cfg.pointsPerFiveStar || 0,
          type: 'five_star_review', bookingId: existing.bookingId,
        });
      }).catch(e => console.error('[loyalty] five_star_review (token) failed:', e.message));
    }
    res.json({ ok: true });
  } catch (e) {
    console.error('Review submit error:', e);
    res.status(500).json({ error: 'Submit failed' });
  }
});

// In-app: check review status for a booking
router.get('/bookings/mine/:id/review-status', requireUser, async (req, res) => {
  try {
    const booking = await db.getBookingById(req.shopId, req.params.id);
    if (!booking) return res.status(404).json({ error: 'Not found.' });
    if (booking.userId !== req.currentUser.id) return res.status(403).json({ error: 'Forbidden.' });
    const canReview = booking.status === 'completed';
    const existing = await db.getReviewByBookingId(req.shopId, booking.id);
    res.json({
      canReview,
      alreadySubmitted: !!(existing && existing.submittedAt),
      review: existing && existing.submittedAt ? { rating: existing.rating, comment: existing.comment } : null,
    });
  } catch (e) {
    console.error('Review status error:', e);
    res.status(500).json({ error: 'Could not load review status' });
  }
});

// In-app: submit review for a booking (logged-in user)
router.post('/bookings/mine/:id/review', requireUser, reviewSubmitLimiter, async (req, res) => {
  try {
    const { rating, comment } = req.body || {};
    const r = Number(rating);
    if (!Number.isFinite(r) || r < 1 || r > 5) return res.status(400).json({ error: 'Rating must be 1-5' });
    const c = String(comment || '').slice(0, 300);

    const booking = await db.getBookingById(req.shopId, req.params.id);
    if (!booking) return res.status(404).json({ error: 'Not found.' });
    if (booking.userId !== req.currentUser.id) return res.status(403).json({ error: 'Forbidden.' });
    if (booking.status !== 'completed') return res.status(400).json({ error: 'You can only review completed bookings.' });

    const existingReview = await db.getReviewByBookingId(req.shopId, booking.id);
    if (existingReview && existingReview.submittedAt) {
      return res.status(409).json({ error: 'Review already submitted.' });
    }

    const review = await db.getOrCreateReviewForBooking(booking);
    await db.submitReview(review.token, r, c);
    db.createNotification(req.shopId, booking.staffId, 'review_submitted', {
      bookingId: booking.id, rating: Math.round(r),
      customerName: booking.userName,
      hasComment: !!c,
    }).catch(e => console.error('[notification] review_submitted failed:', e.message));
    // Loyalty: 5-star bonus
    if (r === 5 && booking.userId) {
      db.getLoyaltyConfig(req.shopId).then(cfg => {
        if (!cfg.enabled) return;
        return db.addLoyaltyPoints(req.shopId, booking.userId, {
          expDelta: cfg.expPerFiveStar || 0, pointsDelta: cfg.pointsPerFiveStar || 0,
          type: 'five_star_review', bookingId: booking.id,
        });
      }).catch(e => console.error('[loyalty] five_star_review (in-app) failed:', e.message));
    }
    res.json({ ok: true });
  } catch (e) {
    if (e.code === 'BAD_RATING') return res.status(400).json({ error: e.message });
    console.error('In-app review submit error:', e);
    res.status(500).json({ error: 'Submit failed' });
  }
});

// Public: get latest shop reviews for display on the landing page.
// Returns up to 6 submitted reviews that have a comment, newest first.
router.get('/latest', publicReadLimiter, async (req, res) => {
  try {
    const reviews = await db.getShopLatestReviews(req.shopId, 6);
    res.json({ reviews });
  } catch (e) {
    console.error('Latest reviews error:', e);
    res.status(500).json({ error: 'Could not load reviews' });
  }
});

// Public: get staff reviews (for display on booking page)
router.get('/staff/:staffId/reviews', publicReadLimiter, async (req, res) => {
  try {
    const [reviews, stats] = await Promise.all([
      db.getStaffReviews(req.shopId, req.params.staffId, 20),
      db.getStaffReviewStats(req.shopId, req.params.staffId),
    ]);
    res.json({ stats, reviews });
  } catch (e) {
    console.error('Staff reviews error:', e);
    res.status(500).json({ error: 'Could not load reviews' });
  }
});

module.exports = router;