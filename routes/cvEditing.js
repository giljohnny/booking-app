'use strict';

const { sendEnquiry } = require('../lib/email');

const languages = { en: 'English', de: 'German', sq: 'Albanian', el: 'Greek' };

const colours = { mono: 'Black and white', navy: 'Navy blue', green: 'Forest green',
  slate: 'Slate grey',
  blue: 'Royal blue',
  sky: 'Sky blue',
  teal: 'Teal',
  sage: 'Sage green',
  wine: 'Burgundy',
  purple: 'Plum',
  rose: 'Dusty rose',
  rust: 'Terracotta',
  gold: 'Ochre',
  sunset: 'Pink & orange',
  orchid: 'Pink & violet',
  berry: 'Berry & blush',
  lavender: 'Indigo & lavender',
  marine: 'Navy & sky',
  lagoon: 'Teal & mint',
  olive: 'Forest & sage',
  sand: 'Terracotta & sand',
  honey: 'Charcoal & gold',
  peach: 'Plum & peach',
  other: 'Other – specify in notes',
  keep: 'Keep current colours' };
const layouts = { single: 'One column', split: 'Two columns with sidebar', keep: 'Keep current layout' };

module.exports = async function cvEditing(req, res) {
  const { route, confirmed, targetRole = '', notes = '', colour = '', layout = '', language, currency, work, email, locale } = req.body || {};
  if (route !== 'edit' || confirmed !== true ||
      typeof colour !== 'string' || (colour && !Object.hasOwn(colours, colour)) ||
      typeof layout !== 'string' || (layout && !Object.hasOwn(layouts, layout)) ||
      (work === 'text' && (layout || colour)) ||
      typeof notes !== 'string' || notes.length > 500 || /[\x00-\x09\x0b\x0c\x0e-\x1f\x7f]/.test(notes) ||
      typeof targetRole !== 'string' || targetRole.length > 120 || /[\x00-\x1f\x7f]/.test(targetRole) ||
      typeof language !== 'string' || !Object.hasOwn(languages, language) || !['en', 'de'].includes(locale) ||
      !['EUR', 'CZK'].includes(currency) || !['both', 'layout', 'text'].includes(work) ||
      typeof email !== 'string' || email.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) {
    return res.sendStatus(400);
  }
  const service = { both: 'Wording and layout', layout: 'Layout only', text: 'Wording only' }[work];
  const message = [
    'Independent CV editing enquiry · No order or payment',
    'Non-applicant status confirmed by sender.',
    'CV language: ' + languages[language],
    ...(targetRole.trim() ? ['Target role: ' + targetRole.trim()] : []),
    ...(colour ? ['Colour: ' + colours[colour]] : []),
    ...(layout ? ['Layout: ' + layouts[layout]] : []),
    ...(notes.trim() ? ['Notes: ' + notes.trim()] : []),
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
