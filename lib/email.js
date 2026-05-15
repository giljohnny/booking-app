// lib/email.js
'use strict';

const nodemailer = require('nodemailer');

function getTransport() {
  const port   = parseInt(process.env.EMAIL_PORT) || 587;
  const secure = process.env.EMAIL_SECURE === 'true' || port === 465;
  return nodemailer.createTransport({
    host:   process.env.EMAIL_HOST || 'smtp.gmail.com',
    port,
    secure,
    auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
    tls:  { rejectUnauthorized: false },
  });
}

function isConfigured() {
  return !!(process.env.EMAIL_USER && process.env.EMAIL_PASS);
}

function from() {
  return process.env.EMAIL_FROM || process.env.EMAIL_USER;
}

function wrap(title, bodyHtml, biz) {
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#f0f4ff;font-family:Arial,sans-serif">
<div style="max-width:520px;margin:32px auto;border-radius:12px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.08)">
  <div style="background:#0a0a2e;padding:28px 32px">
    <h1 style="color:#fff;margin:0;font-weight:300;font-size:22px">${title}</h1>
    <p style="color:rgba(255,255,255,0.4);margin:6px 0 0;font-size:13px">${biz}</p>
  </div>
  <div style="background:#fff;padding:28px 32px">${bodyHtml}</div>
  <div style="background:#f0f4ff;padding:14px 32px;text-align:center">
    <p style="color:#9090b0;font-size:11px;margin:0">${biz}</p>
  </div>
</div></body></html>`;
}

function table(rows) {
  return `<table style="width:100%;border-collapse:collapse;border:1px solid #eef0ff;border-radius:8px;overflow:hidden;margin:16px 0">
${rows.map((r,i)=>`<tr style="${i%2?'background:#f8f9ff':''}"><td style="padding:11px 14px;color:#888;font-size:13px;width:35%">${r[0]}</td><td style="padding:11px 14px;font-weight:600">${r[1]}</td></tr>`).join('')}
</table>`;
}

async function send(to, subject, html) {
  if (!isConfigured()) { console.warn('[email] not configured, skipping'); return; }
  try {
    const info = await getTransport().sendMail({ from: from(), to, subject, html });
    console.log('[email] sent to', to, info.messageId);
  } catch(e) {
    console.error('[email] FAILED to', to, e.message);
    throw e;
  }
}

async function testConnection() {
  if (!isConfigured()) throw new Error('EMAIL_USER and EMAIL_PASS not set');
  await getTransport().verify();
  return true;
}

async function sendBookingConfirmation(booking, biz) {
  biz = biz || 'Your Business';
  const body = `<p>Hi <strong>${booking.userName}</strong>, your appointment is confirmed!</p>
${table([['Service',booking.serviceName],['Date',booking.date],['Time',booking.time],['Stylist',booking.staffName],['Duration',booking.serviceDuration+' min'],['Price','€'+booking.servicePrice]])}
${booking.notes?`<p style="font-size:13px;color:#666">📝 ${booking.notes}</p>`:''}`;
  await send(booking.userEmail, `Appointment Confirmed — ${biz}`, wrap('Appointment Confirmed ✓', body, biz));
}

async function sendBookingCancellation(booking, biz) {
  biz = biz || 'Your Business';
  const body = `<p>Hi <strong>${booking.userName}</strong>, your appointment has been cancelled.</p>
${table([['Service',booking.serviceName],['Date',booking.date],['Time',booking.time],['Stylist',booking.staffName]])}`;
  await send(booking.userEmail, `Booking Cancelled — ${biz}`, wrap('Booking Cancelled', body, biz));
}

async function sendWaitlistAvailable(entry, slot, bookingUrl, biz) {
  biz = biz || 'Your Business';
  const body = `<p>Hi <strong>${entry.userName}</strong>, a slot you were waiting for just opened up!</p>
${table([['Service',slot.serviceName],['Date',slot.date],['Time',slot.time],['Stylist',slot.staffName]])}
<div style="text-align:center;margin:28px 0">
  <a href="${bookingUrl}" style="background:#1a56db;color:#fff;text-decoration:none;padding:14px 32px;border-radius:8px;font-size:15px;font-weight:600;display:inline-block">Book This Slot →</a>
</div>
<p style="color:#888;font-size:12px;text-align:center">First come, first served — book before someone else does.</p>`;
  await send(entry.userEmail, `Slot Available — ${slot.date} at ${slot.time} — ${biz}`, wrap('A Slot Just Opened Up! 🎉', body, biz));
}

async function sendWaitlistConfirmation(entry, slot, biz) {
  biz = biz || 'Your Business';
  const body = `<p>Hi <strong>${entry.userName}</strong>, you're on the waitlist for:</p>
${table([['Service',slot.serviceName],['Date',slot.date],['Time',slot.time],['Stylist',slot.staffName]])}
<p style="color:#666;font-size:13px">We'll email you the moment this slot becomes available.</p>`;
  await send(entry.userEmail, `Waitlist Confirmed — ${biz}`, wrap("You're on the Waitlist ✓", body, biz));
}

module.exports = { isConfigured, testConnection, sendBookingConfirmation, sendBookingCancellation, sendWaitlistAvailable, sendWaitlistConfirmation };
