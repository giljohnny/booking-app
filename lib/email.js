// lib/email.js
const nodemailer = require('nodemailer');

function getTransport() {
  return nodemailer.createTransport({
    host:   process.env.EMAIL_HOST   || 'smtp.gmail.com',
    port:   parseInt(process.env.EMAIL_PORT) || 587,
    secure: process.env.EMAIL_SECURE === 'true',
    auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
  });
}

async function sendBookingConfirmation(booking, businessName) {
  if (!process.env.EMAIL_USER) return;
  const biz = businessName || process.env.BUSINESS_NAME || 'Your Business';
  try {
    await getTransport().sendMail({
      from:    process.env.EMAIL_FROM || process.env.EMAIL_USER,
      to:      booking.userEmail,
      subject: `Booking Confirmed — ${biz}`,
      html: `
        <div style="font-family:sans-serif;max-width:480px;margin:auto">
          <h2 style="color:#1a56db">Appointment Confirmed</h2>
          <p>Hi ${booking.userName},</p>
          <table style="width:100%;border-collapse:collapse">
            <tr><td style="padding:8px;color:#888">Service</td><td style="padding:8px"><b>${booking.serviceName}</b></td></tr>
            <tr style="background:#f9f9f9"><td style="padding:8px;color:#888">Date</td><td style="padding:8px"><b>${booking.date}</b></td></tr>
            <tr><td style="padding:8px;color:#888">Time</td><td style="padding:8px"><b>${booking.time}</b></td></tr>
            <tr style="background:#f9f9f9"><td style="padding:8px;color:#888">Stylist</td><td style="padding:8px"><b>${booking.staffName}</b></td></tr>
            <tr><td style="padding:8px;color:#888">Price</td><td style="padding:8px"><b>€${booking.servicePrice}</b></td></tr>
          </table>
          <p style="color:#888;font-size:12px;margin-top:16px">${biz}</p>
        </div>`,
    });
  } catch(e) { console.error('Email error:', e.message); }
}

async function sendBookingCancellation(booking, businessName) {
  if (!process.env.EMAIL_USER) return;
  const biz = businessName || process.env.BUSINESS_NAME || 'Your Business';
  try {
    await getTransport().sendMail({
      from:    process.env.EMAIL_FROM || process.env.EMAIL_USER,
      to:      booking.userEmail,
      subject: `Booking Cancelled — ${biz}`,
      html: `<p>Hi ${booking.userName}, your appointment on <b>${booking.date}</b> at <b>${booking.time}</b> has been cancelled.</p>`,
    });
  } catch(e) { console.error('Email error:', e.message); }
}

module.exports = { sendBookingConfirmation, sendBookingCancellation };
