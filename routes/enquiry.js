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
    const { source, language, guide } = req.body;
    const attribution = {
      source: ['Google', 'Bing', 'LinkedIn', 'Referral', 'AI', 'Other'].includes(source) ? source : 'Unspecified',
      language: ['en', 'de'].includes(language) ? language : 'Unknown',
      guide: ['sap', 'sales'].includes(guide) ? guide : 'None',
    };
    const sent = await sendEnquiry(topic, email, message, attribution);
    if (sent) console.info(JSON.stringify({ event: 'enquiry_accepted', topic, ...attribution }));
    return res.sendStatus(sent ? 204 : 503);
  } catch {
    return res.sendStatus(503);
  }
};
