// middleware/cache.js
function attachReqCache(req, _res, next) {
  req.cache = {};
  req.getConfigCached = async () => {
    if (!req.cache.config) req.cache.config = await require('../lib/db').getConfig(req.shopId);
    return req.cache.config;
  };
  req.getServicesCached = async () => {
    if (!req.cache.services) req.cache.services = await require('../lib/db').getServices(req.shopId);
    return req.cache.services;
  };
  next();
}

module.exports = { attachReqCache };