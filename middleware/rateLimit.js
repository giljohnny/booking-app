// middleware/rateLimit.js
const rlBuckets = new Map();

function rateLimit({ bucket, max, windowMs }) {
  return (req, res, next) => {
    const key  = bucket + ':' + (req.ip || req.headers['x-forwarded-for'] || 'unknown');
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