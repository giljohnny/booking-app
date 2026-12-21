'use strict';

const { sendEnquiry } = require('../lib/email');

module.exports = async function enquiry(req, res) {
  const { topic, email, message, website } = req.body || {};
  if (website || !['Software sales', 'SAP consulting', 'Other hire', 'Career enquiry'].includes(topic)
      || typeof email !== 'string' || email.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)
      || typeof message !== 'string' || !message.trim() || message.length > 2000) {
    return res.sendStatus(400);
  }
  try {
    const sent = await sendEnquiry(topic, email, message);
    return res.sendStatus(sent ? 204 : 503);
  } catch {
    return res.sendStatus(503);
  }
};
