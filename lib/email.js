// lib/email.js
'use strict';

const nodemailer = require('nodemailer');

function isConfigured() {
  return !!(process.env.EMAIL_USER && process.env.EMAIL_PASS);
}

function getTransport() {
  const port   = parseInt(process.env.EMAIL_PORT) || 465;
  const secure = process.env.EMAIL_SECURE === 'true' || port === 465;
  return nodemailer.createTransport({
    host:              process.env.EMAIL_HOST || 'smtp.gmail.com',
    port,
    secure,
    auth:              { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
    tls:               { rejectUnauthorized: false },
    connectionTimeout: 8000,   // fail in 8s not 2 minutes
    greetingTimeout:   8000,
    socketTimeout:     8000,
  });
}

function fromAddr() {
  return process.env.EMAIL_FROM || process.env.EMAIL_USER;
}

// ── Core send — always logs result ───────────────────────────────────────────
async function sendMail(to, subject, html) {
  if (!isConfigured()) {
    console.warn('[email] EMAIL_USER / EMAIL_PASS not set — skipping email to', to);
    return { skipped: true };
  }
  const info = await getTransport().sendMail({ from: fromAddr(), to, subject, html });
  console.log('[email] OK →', to, '| subject:', subject, '| id:', info.messageId);
  return info;
}

// ── Verify SMTP connection (used by test route) ───────────────────────────────
async function testConnection() {
  if (!isConfigured()) throw new Error('EMAIL_USER and EMAIL_PASS are not set in environment variables.');
  await getTransport().verify();
}

// ── HTML wrapper ──────────────────────────────────────────────────────────────
function html(title, body, biz) {
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#f0f4ff;font-family:Arial,sans-serif">
<div style="max-width:520px;margin:32px auto;border-radius:12px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.1)">
  <div style="background:#0a0a2e;padding:28px 32px">
    <h1 style="color:#fff;margin:0;font-weight:300;font-size:22px">${title}</h1>
    <p style="color:rgba(255,255,255,0.4);margin:6px 0 0;font-size:13px">${biz}</p>
  </div>
  <div style="background:#fff;padding:28px 32px">${body}</div>
  <div style="background:#f0f4ff;padding:14px 32px;text-align:center">
    <p style="color:#9090b0;font-size:11px;margin:0">${biz}</p>
  </div>
</div></body></html>`;
}

function tbl(rows) {
  return `<table style="width:100%;border-collapse:collapse;border:1px solid #eef0ff;border-radius:8px;overflow:hidden;margin:16px 0">
    ${rows.map((r,i) => `<tr style="${i%2?'background:#f8f9ff':''}">
      <td style="padding:11px 14px;color:#888;font-size:13px;width:36%">${r[0]}</td>
      <td style="padding:11px 14px;font-weight:600;font-size:14px">${r[1]}</td>
    </tr>`).join('')}
  </table>`;
}

// ── Public API ────────────────────────────────────────────────────────────────
async function sendBookingConfirmation(booking, biz) {
  biz = biz || 'Your Business';
  const body = `
    <p style="color:#333">Hi <strong>${booking.userName}</strong>, your appointment is confirmed!</p>
    ${tbl([
      ['Service',  booking.serviceName],
      ['Date',     booking.date],
      ['Time',     booking.time],
      ['Stylist',  booking.staffName],
      ['Duration', booking.serviceDuration + ' min'],
      ['Price',    '€' + booking.servicePrice],
    ])}
    ${booking.notes ? `<p style="font-size:13px;color:#666;margin-top:8px">📝 Notes: ${booking.notes}</p>` : ''}
    <p style="color:#333;margin-top:16px">See you soon! ✂️</p>`;
  await sendMail(booking.userEmail, `Appointment Confirmed — ${biz}`, html('Appointment Confirmed ✓', body, biz));
}

async function sendBookingCancellation(booking, biz) {
  biz = biz || 'Your Business';
  const body = `
    <p style="color:#333">Hi <strong>${booking.userName}</strong>, your appointment has been cancelled.</p>
    ${tbl([
      ['Service', booking.serviceName],
      ['Date',    booking.date],
      ['Time',    booking.time],
      ['Stylist', booking.staffName],
    ])}
    <p style="color:#333;margin-top:16px">We hope to see you again soon.</p>`;
  await sendMail(booking.userEmail, `Booking Cancelled — ${biz}`, html('Booking Cancelled', body, biz));
}

async function sendWaitlistConfirmation(entry, slot, biz) {
  biz = biz || 'Your Business';
  const body = `
    <p style="color:#333">Hi <strong>${entry.userName}</strong>, you're on the waitlist!</p>
    ${tbl([
      ['Service', slot.serviceName],
      ['Date',    slot.date],
      ['Time',    slot.time],
      ['Stylist', slot.staffName],
    ])}
    <p style="color:#666;font-size:13px;margin-top:8px">We'll email you the moment this slot opens up.</p>`;
  await sendMail(entry.userEmail, `Waitlist Confirmed — ${biz}`, html("You're on the Waitlist ✓", body, biz));
}

async function sendWaitlistAvailable(entry, slot, bookingUrl, biz) {
  biz = biz || 'Your Business';
  const body = `
    <p style="color:#333">Hi <strong>${entry.userName}</strong>, a slot you were waiting for just opened up!</p>
    ${tbl([
      ['Service', slot.serviceName],
      ['Date',    slot.date],
      ['Time',    slot.time],
      ['Stylist', slot.staffName],
    ])}
    <div style="text-align:center;margin:28px 0">
      <a href="${bookingUrl}"
         style="background:#1a56db;color:#fff;text-decoration:none;padding:14px 32px;border-radius:8px;font-size:15px;font-weight:600;display:inline-block">
        Book This Slot →
      </a>
    </div>
    <p style="color:#888;font-size:12px;text-align:center">First come, first served.</p>`;
  await sendMail(entry.userEmail, `Slot Available — ${slot.date} at ${slot.time} — ${biz}`, html('A Slot Just Opened Up! 🎉', body, biz));
}

module.exports = {
  isConfigured,
  testConnection,
  sendBookingConfirmation,
  sendBookingCancellation,
  sendWaitlistConfirmation,
  sendWaitlistAvailable,
};
