// lib/logger.js — structured JSON logger (pino) with per-request context.
//
// Usage:
//   const logger = require('./lib/logger');
//   logger.info({ shopId, bookingId }, 'booking created');
//   req.log.error({ err }, 'payment failed');   // request-scoped child
'use strict';
const pino = require('pino');

const IS_PROD = process.env.NODE_ENV === 'production';

const logger = pino({
  level: process.env.LOG_LEVEL || (IS_PROD ? 'info' : 'debug'),
  // In dev, pretty-print; in prod, emit newline-delimited JSON for log aggregators.
  transport: IS_PROD ? undefined : { target: 'pino-pretty', options: { colorize: true } },
});

// Middleware: attaches a per-request child logger with a unique requestId.
// Access via req.log anywhere downstream.
function requestLogger(req, res, next) {
  const { randomUUID } = require('crypto');
  const reqId = randomUUID();
  req.log = logger.child({ reqId, method: req.method, url: req.url });
  res.setHeader('X-Request-Id', reqId);
  next();
}

module.exports = { logger, requestLogger };
