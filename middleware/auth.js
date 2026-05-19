// middleware/auth.js
function requireUser(req, res, next) {
  const u = req.session.user || req.user;
  if (!u) return res.status(401).json({ error: 'Unauthorized' });
  req.currentUser = u;
  next();
}

function requireStaff(req, res, next) {
  if (!req.session.staff) return res.status(401).json({ error: 'Staff auth required' });
  if (req.session.staff.shopId !== req.shopId) return res.status(403).json({ error: 'Wrong shop' });
  req.currentStaff = req.session.staff;
  next();
}

function requireAdmin(req, res, next) {
  if (!req.session.staff) return res.status(401).json({ error: 'Staff auth required' });
  if (req.session.staff.shopId !== req.shopId) return res.status(403).json({ error: 'Wrong shop' });
  if (req.session.staff.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  req.currentStaff = req.session.staff;
  next();
}

module.exports = { requireUser, requireStaff, requireAdmin };