// lib/email.js
'use strict';

const nodemailer = require('nodemailer');

function getTransport() {
  return nodemailer.createTransport({
    host:   process.env.EMAIL_HOST   || 'smtp.gmail.com',
    port:   parseInt(process.env.EMAIL_PORT) || 587,
    secure: process.env.EMAIL_SECURE === 'true',
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS,
    },
  });
}

async function sendBookingConfirmation(booking, businessName) {
  if (!process.env.EMAIL_USER) return;
  const biz = businessName || 'Your Business';
  try {
    await getTransport().sendMail({
      from:    process.env.EMAIL_FROM || process.env.EMAIL_USER,
      to:      booking.userEmail,
      subject: `Booking Confirmed — ${biz}`,
      html: `
        <div style="font-family:sans-serif;max-width:480px;margin:auto;color:#0a0a1e">
          <div style="background:#0a0a2e;padding:24px;border-radius:8px 8px 0 0">
            <h2 style="color:#fff;margin:0;font-weight:300;font-size:22px">Appointment Confirmed ✓</h2>
          </div>
          <div style="background:#f0f4ff;padding:24px;border-radius:0 0 8px 8px">
            <p>Hi ${booking.userName},</p>
            <p>Your appointment has been confirmed. Here are the details:</p>
            <table style="width:100%;border-collapse:collapse;margin:16px 0;background:#fff;border-radius:8px;overflow:hidden">
              <tr><td style="padding:12px 16px;color:#888;font-size:13px">Service</td><td style="padding:12px 16px;font-weight:600">${booking.serviceName}</td></tr>
              <tr style="background:#f9faff"><td style="padding:12px 16px;color:#888;font-size:13px">Date</td><td style="padding:12px 16px;font-weight:600">${booking.date}</td></tr>
              <tr><td style="padding:12px 16px;color:#888;font-size:13px">Time</td><td style="padding:12px 16px;font-weight:600">${booking.time}</td></tr>
              <tr style="background:#f9faff"><td style="padding:12px 16px;color:#888;font-size:13px">Stylist</td><td style="padding:12px 16px;font-weight:600">${booking.staffName}</td></tr>
              <tr><td style="padding:12px 16px;color:#888;font-size:13px">Price</td><td style="padding:12px 16px;font-weight:600">€${booking.servicePrice}</td></tr>
            </table>
            ${booking.notes ? `<p style="font-size:13px;color:#666">Notes: ${booking.notes}</p>` : ''}
            <p style="font-size:12px;color:#aaa;margin-top:24px">${biz}</p>
          </div>
        </div>
      `,
    });
  } catch (e) {
    console.error('Confirmation email error:', e.message);
  }
}

async function sendBookingCancellation(booking, businessName) {
  if (!process.env.EMAIL_USER) return;
  const biz = businessName || 'Your Business';
  try {
    await getTransport().sendMail({
      from:    process.env.EMAIL_FROM || process.env.EMAIL_USER,
      to:      booking.userEmail,
      subject: `Booking Cancelled — ${biz}`,
      html: `
        <div style="font-family:sans-serif;max-width:480px;margin:auto">
          <p>Hi ${booking.userName},</p>
          <p>Your appointment on <strong>${booking.date}</strong> at <strong>${booking.time}</strong>
             for <strong>${booking.serviceName}</strong> has been cancelled.</p>
          <p style="font-size:12px;color:#aaa">${biz}</p>
        </div>
      `,
    });
  } catch (e) {
    console.error('Cancellation email error:', e.message);
  }
}

module.exports = { sendBookingConfirmation, sendBookingCancellation };
