// middleware/rateLimit.js
//
// In-memory rate limiter. NOTE: state is per-process, so on multi-instance
// deployments (e.g. Render with >1 instance) limits are enforced per-instance,
// not globally. For strict global limits, swap to a Redis-backed store.
const rlBuckets = new Map();

function rateLimit({ bucket, max, windowMs }) {
  return (req, res, next) => {
    // Trust ONLY req.ip — Express derives this from `trust proxy` config.
    // Never fall through to raw x-forwarded-for; that header is attacker-controlled.
    const ip = req.ip || req.connection?.remoteAddress || 'unknown';
    const key  = bucket + ':' + (req.shopId || '') + ':' + ip;
    const now  = Date.now();
    const rec  = rlBuckets.get(key) || { count: 0, resetAt: now + windowMs };
    if (now > rec.resetAt) { rec.count = 0; rec.resetAt = now + windowMs; }
    rec.count++;
    rlBuckets.set(key, rec);
    if (rec.count > max) {
      return res.status(429).json({ error: 'Too many requests. Try again later.' });
    }
    next();
  };
}

// Cleanup every hour
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of rlBuckets) if (v.resetAt < now) rlBuckets.delete(k);
}, 60 * 60 * 1000).unref();

module.exports = { rateLimit };