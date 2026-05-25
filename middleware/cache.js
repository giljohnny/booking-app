// middleware/cache.js
function attachReqCache(req, _res, next) {
  req.cache = {};
  req.getConfigCached = () => {
    if (!req.cache._configP) req.cache._configP = require('../lib/db').getConfig(req.shopId);
    return req.cache._configP;
  };
  req.getServicesCached = () => {
    if (!req.cache._servicesP) req.cache._servicesP = require('../lib/db').getServices(req.shopId);
    return req.cache._servicesP;
  };
  next();
}

module.exports = { attachReqCache };
