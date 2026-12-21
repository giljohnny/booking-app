// lib/email.js
'use strict';

// ── HTML escape (prevent layout breakage / phishing tricks via user names) ──
function esc(s) {
  if (s === null || s === undefined) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ── SMTP connection pool ──────────────────────────────────────────────────────
const _smtpTransports = new Map();

function getSmtpTransport(cfg) {
  const key = `${cfg.host}:${cfg.port}:${cfg.user}`;
  if (!_smtpTransports.has(key)) {
    const nodemailer = require('nodemailer');
    _smtpTransports.set(key, nodemailer.createTransport({
      host: cfg.host, port: cfg.port, secure: cfg.port === 465,
      auth: { user: cfg.user, pass: cfg.pass },
      pool: true, maxConnections: 3,
      connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 8000,
    }));
  }
  return _smtpTransports.get(key);
}

// ── Transport resolution ────────────────────────────────────────────────────
// emailCfg (optional, per-shop) takes priority over env defaults:
//   { provider: 'resend' | 'smtp' | 'gmail',
//     resendKey, host, port, secure, user, pass, from }
function resolveTransport(emailCfg) {
  // 1. Per-shop config wins
  if (emailCfg && emailCfg.provider) {
    if (emailCfg.provider === 'resend' && emailCfg.resendKey) {
      // A Resend sender is only useful with a verified `from`. With no `from`,
      // Resend forces the shared onboarding@resend.dev sender, which is accepted
      // by the API but only DELIVERED to the Resend account owner — customer mail
      // is silently dropped. So when no real `from` is set, defer to the platform
      // env sender (e.g. booking@gtrec.de on a verified domain) rather than
      // black-holing the email. Only use onboarding as an absolute last resort.
      if (emailCfg.from) {
        return { kind: 'resend', key: emailCfg.resendKey, from: emailCfg.from };
      }
      const envT = resolveEnvTransport();
      if (envT) return envT;
      return { kind: 'resend', key: emailCfg.resendKey, from: 'onboarding@resend.dev' };
    }
    if ((emailCfg.provider === 'smtp' || emailCfg.provider === 'gmail') && emailCfg.user && emailCfg.pass) {
      return {
        kind: 'smtp',
        host: emailCfg.host || (emailCfg.provider === 'gmail' ? 'smtp.gmail.com' : null),
        port: parseInt(emailCfg.port) || 465,
        secure: emailCfg.secure !== false,
        user: emailCfg.user,
        pass: emailCfg.pass,
        from: emailCfg.from || emailCfg.user,
      };
    }
  }
  // 2. Fall back to the platform env transport.
  return resolveEnvTransport();
}

// The platform-wide transport from env vars (Resend preferred, then SMTP/Gmail).
// Kept separate from resolveTransport so a broken per-shop config can fall back
// to it without the per-shop branch shadowing it.
function resolveEnvTransport() {
  if (process.env.RESEND_API_KEY) {
    return { kind: 'resend', key: process.env.RESEND_API_KEY, from: process.env.EMAIL_FROM || 'onboarding@resend.dev' };
  }
  if (process.env.EMAIL_USER && process.env.EMAIL_PASS) {
    return {
      kind: 'smtp',
      host: process.env.EMAIL_HOST || 'smtp.gmail.com',
      port: parseInt(process.env.EMAIL_PORT) || 465,
      secure: process.env.EMAIL_SECURE === 'true' || (parseInt(process.env.EMAIL_PORT) || 465) === 465,
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS,
      from: process.env.EMAIL_FROM || process.env.EMAIL_USER,
    };
  }
  return null;
}

// Two resolved transports are "the same" when retrying one after the other
// would be pointless (identical creds + from). Used to avoid a useless retry
// when the per-shop config IS the env config.
function sameTransport(a, b) {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === 'resend') return a.key === b.key && a.from === b.from;
  return a.host === b.host && a.port === b.port && a.user === b.user && a.from === b.from;
}

function isConfigured(emailCfg) {
  return !!resolveTransport(emailCfg);
}

// Strip CR/LF (and other control chars) from header-bound strings — prevents
// SMTP header injection when a shop admin sets a business name containing
// "\r\nBcc: attacker@example.com" and that name flows into a subject line.
function sanitizeHeader(s) {
  if (s == null) return '';
  return String(s).replace(/[\r\n\x00-\x1f\x7f]+/g, ' ').slice(0, 998).trim();
}

function dispatch(t, to, subject, html) {
  if (t.kind === 'resend') return sendViaResend(t, to, subject, html);
  return sendViaSMTP(t, to, subject, html);
}

async function sendMail(to, subject, html, emailCfg) {
  const t = resolveTransport(emailCfg);
  if (!t) {
    console.warn('[email] No transport configured — skipping email to', to);
    return { skipped: true };
  }
  const safeSubject = sanitizeHeader(subject);
  subject = safeSubject;
  try {
    return await dispatch(t, to, subject, html);
  } catch (err) {
    // A per-shop transport failed (bad creds, unverified from-domain, revoked
    // key, SMTP down). For mail we can't afford to silently drop (password
    // reset, booking confirmations) fall back to the platform env sender so the
    // message still goes out — but log loudly so the broken shop config is
    // visible and gets fixed rather than masked forever.
    const usedShopConfig = !!(emailCfg && emailCfg.provider);
    const envT = resolveEnvTransport();
    if (usedShopConfig && envT && !sameTransport(t, envT)) {
      console.error(
        `[email] per-shop transport failed (kind=${t.kind} from=${t.from}); ` +
        `falling back to env sender. Original error: ${err.message}`
      );
      const r = await dispatch(envT, to, subject, html);
      return { ...r, fallback: true };
    }
    console.error(`[email] send failed (kind=${t.kind} from=${t.from}): ${err.message}`);
    throw err;
  }
}

async function sendViaResend(t, to, subject, html) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${t.key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ from: t.from, to, subject, html }),
  });
  const data = await res.json();
  if (!res.ok) {
    console.error('[email] Resend error →', data);
    throw new Error(data.message || 'Resend send failed');
  }
  console.log('[email] Resend OK (accepted, not proof of delivery) →', to, '| from:', t.from, '| id:', data.id);
  // The shared onboarding sender is accepted by the API but Resend only DELIVERS
  // it to the address that owns the Resend account — every other recipient is
  // silently dropped. This is the #1 "shows sent but never arrives" cause.
  if (/onboarding@resend\.dev/i.test(t.from)) {
    console.warn(`[email] WARNING: sending from ${t.from} — Resend only delivers this shared sender to the account owner's own address. Customers will NOT receive it. Verify a domain in Resend and set a real "from".`);
  }
  return data;
}

async function sendViaSMTP(t, to, subject, html) {
  const transport = getSmtpTransport(t);
  const info = await transport.sendMail({ from: t.from, to, subject, html });
  console.log('[email] SMTP OK →', to, '| from:', t.from, '| id:', info.messageId);
  return info;
}

async function testConnection(emailCfg) {
  const t = resolveTransport(emailCfg);
  if (!t) throw new Error('No email transport configured.');
  if (t.kind === 'resend') {
    console.log('[email] Resend API key present. Connection OK.');
    return;
  }
  const transport = getSmtpTransport(t);
  await transport.verify();
}

// ── HTML helpers ─────────────────────────────────────────────────────────────
function buildHtml(title, body, biz) {
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#f0f4ff;font-family:Arial,sans-serif">
<div style="max-width:520px;margin:32px auto;border-radius:12px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.1)">
  <div style="background:#0a0a2e;padding:28px 32px">
    <h1 style="color:#fff;margin:0;font-weight:300;font-size:22px">${esc(title)}</h1>
    <p style="color:rgba(255,255,255,0.4);margin:6px 0 0;font-size:13px">${esc(biz)}</p>
  </div>
  <div style="background:#fff;padding:28px 32px">${body}</div>
  <div style="background:#f0f4ff;padding:14px 32px;text-align:center">
    <p style="color:#9090b0;font-size:11px;margin:0">${esc(biz)}</p>
  </div>
</div></body></html>`;
}

function tbl(rows) {
  return `<table style="width:100%;border-collapse:collapse;border:1px solid #eef0ff;border-radius:8px;overflow:hidden;margin:16px 0">
    ${rows.map((r, i) => `<tr style="${i % 2 ? 'background:#f8f9ff' : ''}">
      <td style="padding:11px 14px;color:#888;font-size:13px;width:36%">${esc(r[0])}</td>
      <td style="padding:11px 14px;font-weight:600;font-size:14px">${esc(r[1])}</td>
    </tr>`).join('')}
  </table>`;
}

// Build a "Get directions" link for a location object as returned by
// db.getStaffLocation(). Accepts either lat/lng, an explicit mapsUrl, or
// falls back to an address search. Returns null if nothing useful is set.
function buildDirectionsUrl(location) {
  if (!location) return null;
  if (location.mapsUrl && /^https?:\/\//i.test(location.mapsUrl)) return location.mapsUrl;
  if (location.lat != null && location.lng != null) {
    return 'https://www.google.com/maps/search/?api=1&query=' +
           encodeURIComponent(location.lat + ',' + location.lng);
  }
  if (location.address) {
    return 'https://www.google.com/maps/search/?api=1&query=' +
           encodeURIComponent(location.address);
  }
  return null;
}

// Render an inline "where to go" block for booking emails. Skipped entirely
// when no address/coords are available — keeps emails clean for shops that
// haven't filled in their address yet.
function locationBlock(location) {
  if (!location) return '';
  const hasAddress = !!(location.address && location.address.trim());
  const url = buildDirectionsUrl(location);
  if (!hasAddress && !url) return '';
  const addrLine = hasAddress
    ? `<div style="font-family:Georgia,serif;font-size:15px;color:#222;margin-bottom:6px">📍 ${esc(location.address)}</div>`
    : '';
  const phoneLine = location.phone
    ? `<div style="font-size:13px;color:#666;margin-bottom:10px">☎ <a href="tel:${esc(String(location.phone).replace(/[^\d+]/g, ''))}" style="color:#1a56db;text-decoration:none">${esc(location.phone)}</a></div>`
    : '';
  const button = url
    ? `<div style="margin-top:6px"><a href="${esc(url)}" target="_blank" rel="noopener" style="display:inline-block;background:#fff;color:#1a56db;border:1px solid #1a56db;padding:8px 16px;border-radius:6px;text-decoration:none;font-size:13px;font-weight:600">Get Directions →</a></div>`
    : '';
  return `<div style="margin:16px 0;padding:14px 16px;background:#f8f9ff;border-left:3px solid #1a56db;border-radius:6px">
    <div style="font-size:11px;font-weight:600;color:#1a56db;letter-spacing:0.1em;text-transform:uppercase;margin-bottom:8px">Where to Find Us</div>
    ${addrLine}${phoneLine}${button}
  </div>`;
}

// ── Public API ────────────────────────────────────────────────────────────────
async function sendBookingConfirmation(booking, biz, emailCfg, location) {
  biz = biz || 'Your Business';
  const body = `
    <p style="color:#333">Hi <strong>${esc(booking.userName)}</strong>, your appointment is confirmed!</p>
    ${tbl([
      ['Service',  booking.serviceName],
      ['Date',     booking.date],
      ['Time',     booking.time],
      ['Stylist',  booking.staffName],
      ['Duration', booking.serviceDuration + ' min'],
      ['Price',    '€' + booking.servicePrice],
    ])}
    ${locationBlock(location)}
    ${booking.notes ? `<p style="font-size:13px;color:#666;margin-top:8px">📝 Notes: ${esc(booking.notes)}</p>` : ''}
    <p style="color:#333;margin-top:16px">See you soon! ✂️</p>`;
  await sendMail(booking.userEmail, `Appointment Confirmed — ${biz}`, buildHtml('Appointment Confirmed ✓', body, biz), emailCfg);
}

async function sendBookingCancellation(booking, biz, emailCfg) {
  biz = biz || 'Your Business';
  const body = `
    <p style="color:#333">Hi <strong>${esc(booking.userName)}</strong>, your appointment has been cancelled.</p>
    ${tbl([
      ['Service', booking.serviceName],
      ['Date',    booking.date],
      ['Time',    booking.time],
      ['Stylist', booking.staffName],
    ])}
    <p style="color:#333;margin-top:16px">We hope to see you again soon.</p>`;
  await sendMail(booking.userEmail, `Booking Cancelled — ${biz}`, buildHtml('Booking Cancelled', body, biz), emailCfg);
}

async function sendWaitlistConfirmation(entry, slot, biz, emailCfg) {
  biz = biz || 'Your Business';
  const body = `
    <p style="color:#333">Hi <strong>${esc(entry.userName)}</strong>, you're on the waitlist!</p>
    ${tbl([
      ['Service', slot.serviceName],
      ['Date',    slot.date],
      ['Time',    slot.time],
      ['Stylist', slot.staffName],
    ])}
    <p style="color:#666;font-size:13px;margin-top:8px">We'll email you the moment this slot opens up.</p>`;
  await sendMail(entry.userEmail, `Waitlist Confirmed — ${biz}`, buildHtml("You're on the Waitlist ✓", body, biz), emailCfg);
}

// Batch confirmation (waitlist cart): one email summarising all joined slots
async function sendWaitlistBatchConfirmation(user, entries, biz, emailCfg) {
  biz = biz || 'Your Business';
  const rows = entries.map(e => `
    <tr><td style="padding:10px 14px;font-size:13px">${esc(e.serviceName)} — ${esc(e.staffName)}</td>
        <td style="padding:10px 14px;font-size:13px;text-align:right">${esc(e.date)} at ${esc(e.time)}</td></tr>`).join('');
  const body = `
    <p style="color:#333">Hi <strong>${esc(user.name)}</strong>, you've joined the waitlist for ${entries.length} slot${entries.length === 1 ? '' : 's'}:</p>
    <table style="width:100%;border-collapse:collapse;border:1px solid #eef0ff;border-radius:8px;overflow:hidden;margin:16px 0">${rows}</table>
    <p style="color:#666;font-size:13px;margin-top:8px">We'll email you the moment any of these open up.</p>`;
  await sendMail(user.email, `Waitlist Confirmed — ${biz}`, buildHtml("You're on the Waitlist ✓", body, biz), emailCfg);
}

async function sendWaitlistAvailable(entry, slot, bookingUrl, biz, emailCfg) {
  biz = biz || 'Your Business';
  // bookingUrl: only allow http(s) URLs to avoid javascript: injection if cfg ever gets compromised
  const safeUrl = /^https?:\/\//i.test(bookingUrl) ? bookingUrl : '/';
  const body = `
    <p style="color:#333">Hi <strong>${esc(entry.userName)}</strong>, a slot you were waiting for just opened up!</p>
    ${tbl([
      ['Service', slot.serviceName],
      ['Date',    slot.date],
      ['Time',    slot.time],
      ['Stylist', slot.staffName],
    ])}
    <div style="text-align:center;margin:28px 0">
      <a href="${esc(safeUrl)}"
         style="background:#1a56db;color:#fff;text-decoration:none;padding:14px 32px;border-radius:8px;font-size:15px;font-weight:600;display:inline-block">
        Book This Slot →
      </a>
    </div>
    <p style="color:#888;font-size:12px;text-align:center">First come, first served.</p>`;
  await sendMail(entry.userEmail, `Slot Available — ${slot.date} at ${slot.time} — ${biz}`, buildHtml('A Slot Just Opened Up! 🎉', body, biz), emailCfg);
}

// 24-hour reminder. Sent by the scheduler shortly before the appointment.
// `manageUrl` (optional) is the per-shop /my-bookings URL — passed in by the
// reminder job so the link always points at the right tenant's domain. The
// link is only rendered when a valid http(s) URL is provided.
async function sendBookingReminder(booking, biz, emailCfg, location, manageUrl) {
  biz = biz || 'Your Business';
  const safeManage = (manageUrl && /^https?:\/\//i.test(manageUrl)) ? manageUrl : null;
  const manageBlock = safeManage
    ? `<div style="text-align:center;margin:24px 0">
         <a href="${esc(safeManage)}"
            style="background:#1a56db;color:#fff;text-decoration:none;padding:12px 26px;border-radius:8px;font-size:14px;font-weight:600;display:inline-block">
           Manage booking →
         </a>
       </div>`
    : `<p style="color:#666;font-size:13px;margin-top:12px">Need to reschedule? Sign in to manage your booking.</p>`;
  const body = `
    <p style="color:#333">Hi <strong>${esc(booking.userName)}</strong>, just a friendly reminder of your appointment tomorrow.</p>
    ${tbl([
      ['Service',  booking.serviceName],
      ['Date',     booking.date],
      ['Time',     booking.time],
      ['Stylist',  booking.staffName],
      ['Duration', booking.serviceDuration + ' min'],
    ])}
    ${locationBlock(location)}
    ${manageBlock}
    <p style="color:#333;margin-top:8px">See you soon!</p>`;
  await sendMail(booking.userEmail, `Reminder: appointment tomorrow — ${biz}`, buildHtml('Appointment Reminder ⏰', body, biz), emailCfg);
}

// Sent ~1 hour after a booking is marked completed, when staff opted to
// request a review. The reviewUrl carries a single-use token.
async function sendReviewRequest(booking, reviewUrl, biz, emailCfg) {
  biz = biz || 'Your Business';
  // Defence in depth: only allow http(s) URLs (matches sendWaitlistAvailable)
  const safeUrl = /^https?:\/\//i.test(reviewUrl) ? reviewUrl : '/';
  const body = `
    <p style="color:#333">Hi <strong>${esc(booking.userName)}</strong>, thanks for visiting us!</p>
    <p style="color:#333">How was your appointment with <strong>${esc(booking.staffName)}</strong>?
      We'd love to hear about your experience.</p>
    ${tbl([
      ['Service', booking.serviceName],
      ['Date',    booking.date],
      ['Stylist', booking.staffName],
    ])}
    <div style="text-align:center;margin:28px 0">
      <a href="${esc(safeUrl)}"
         style="background:#1a56db;color:#fff;text-decoration:none;padding:14px 32px;border-radius:8px;font-size:15px;font-weight:600;display:inline-block">
        Leave a Review →
      </a>
    </div>
    <p style="color:#888;font-size:12px;text-align:center">Takes less than a minute.</p>`;
  await sendMail(booking.userEmail, `How was your visit? — ${biz}`, buildHtml('Share your experience ★', body, biz), emailCfg);
}

// Password-reset email. resetUrl carries a single-use token. Like the other
// emailed links, we whitelist http(s) only to keep injection out of headers.
async function sendPasswordReset(to, userName, resetUrl, biz, emailCfg) {
  biz = biz || 'Your Business';
  const safeUrl = /^https?:\/\//i.test(resetUrl) ? resetUrl : '/';
  const body = `
    <p style="color:#333">Hi <strong>${esc(userName || 'there')}</strong>,</p>
    <p style="color:#333">We received a request to reset your password. Click the button below to choose a new one — the link expires in 60 minutes.</p>
    <div style="text-align:center;margin:28px 0">
      <a href="${esc(safeUrl)}"
         style="background:#1a56db;color:#fff;text-decoration:none;padding:14px 32px;border-radius:8px;font-size:15px;font-weight:600;display:inline-block">
        Reset Password →
      </a>
    </div>
    <p style="color:#888;font-size:12px;margin-top:18px">If you didn't request a reset, you can safely ignore this email — your password won't change.</p>
    <p style="color:#888;font-size:11px;margin-top:14px;word-break:break-all">Or copy this link into your browser:<br>${esc(safeUrl)}</p>`;
  await sendMail(to, `Reset your password — ${biz}`, buildHtml('Password Reset Request', body, biz), emailCfg);
}

async function sendLoyaltyPointsGranted(user, { points, pointsName, newBalance, note }, biz, emailCfg) {
  biz = biz || 'Your Business';
  const pn = esc(pointsName || 'Points');
  const body = `
    <p style="color:#333">Hi <strong>${esc(user.name || 'there')}</strong>,</p>
    <p style="color:#333">You've just received <strong>${esc(String(points))} ${pn}</strong>!</p>
    ${note ? `<p style="color:#555;font-size:0.95em">${esc(note)}</p>` : ''}
    ${tbl([['New balance', `${newBalance} ${pn}`]])}
    <p style="color:#888;font-size:12px;margin-top:18px">Log in to see your rewards and redeem points.</p>`;
  await sendMail(user.email, `You received ${points} ${pn}! — ${biz}`, buildHtml(`+${points} ${pn}`, body, biz), emailCfg);
}

async function sendLoyaltyRewardPushed(user, { reward, couponCode, expiresAt }, biz, emailCfg) {
  biz = biz || 'Your Business';
  const body = `
    <p style="color:#333">Hi <strong>${esc(user.name || 'there')}</strong>,</p>
    <p style="color:#333">You've been gifted a reward: <strong>${esc(reward.name)}</strong>.</p>
    <div style="background:#f5f5f5;padding:1.2rem;border-radius:8px;text-align:center;margin:1.2rem 0">
      <div style="font-family:monospace;font-size:1.5rem;font-weight:700;letter-spacing:0.1em">${esc(couponCode)}</div>
      <div style="color:#666;font-size:0.85rem;margin-top:0.4rem">Show this code to staff at your next appointment</div>
    </div>
    ${expiresAt ? `<p style="color:#888;font-size:12px">Expires: ${esc(new Date(expiresAt).toLocaleDateString())}</p>` : ''}`;
  await sendMail(user.email, `You've been gifted a reward! — ${biz}`, buildHtml('You have a reward 🎁', body, biz), emailCfg);
}

async function sendEnquiry(topic, email, message, attribution) {
  const transport = resolveEnvTransport();
  if (!transport || /onboarding@resend\.dev/i.test(transport.from)) return false;
  const html = '<p>Contact: ' + esc(email) + '</p><pre>' + esc(message) + '</pre>' +
    '<p>Source: ' + esc(attribution.source) + ' · Form: ' + esc(attribution.language) +
    ' · Guide: ' + esc(attribution.guide) + '</p>';
  const result = await sendMail('gt@gtrec.de', '[GTREC] ' + topic, html);
  return Boolean(result?.id || result?.accepted?.length);
}

module.exports = {
  sendEnquiry,
  isConfigured,
  testConnection,
  sendBookingConfirmation,
  sendBookingCancellation,
  sendWaitlistConfirmation,
  sendWaitlistBatchConfirmation,
  sendWaitlistAvailable,
  sendBookingReminder,
  sendReviewRequest,
  sendPasswordReset,
  sendLoyaltyPointsGranted,
  sendLoyaltyRewardPushed,
};
