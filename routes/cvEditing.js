'use strict';

const { sendEnquiry } = require('../lib/email');

module.exports = async function cvEditing(req, res) {
  const { route, confirmed, language, currency, work, email, locale } = req.body || {};
  if (route !== 'edit' || confirmed !== true ||
      !['en', 'de'].includes(language) || !['en', 'de'].includes(locale) ||
      !['EUR', 'CZK'].includes(currency) || !['both', 'layout', 'text'].includes(work) ||
      typeof email !== 'string' || email.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) {
    return res.sendStatus(400);
  }
  const service = { both: 'Wording and layout', layout: 'Layout only', text: 'Wording only' }[work];
  const message = [
    'Independent CV editing enquiry · No order or payment',
    'Non-applicant status confirmed by sender.',
    'CV language: ' + (language === 'de' ? 'German' : 'English'),
    'Service: ' + service,
    'Quoted price: ' + (currency === 'EUR' ? '10 EUR' : '250 CZK'),
    'Reply to the contact above with next steps. Keep separate from recruitment.',
  ].join('\n');
  try {
    const sent = await sendEnquiry('CV editing', email, message,
      { source: 'CV editing page', language: locale, guide: 'None' });
    return res.sendStatus(sent ? 204 : 503);
  } catch {
    return res.sendStatus(503);
  }
};
