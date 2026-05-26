// staff/overview.js — admin dashboard landing pane.
// Calls existing /staff/api/bookings + /staff/api/waitlist + analytics
// endpoints and renders four KPIs plus a "today's schedule" / "next up" list.
// No new backend endpoints are required.
//
// All numbers are computed client-side from data the staff member can
// already see. Revenue is an *estimate* based on service prices —
// flagged as such in the KPI label.

import { api, escapeHtml, state, lang } from './core.js';

function todayISO() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}

function fmtDateLong() {
  return new Date().toLocaleDateString(undefined, {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  });
}

function fmtMoney(n) {
  if (!Number.isFinite(n)) return '—';
  return '€' + n.toFixed(0);
}

function pillFor(status) {
  const s = (status || '').toLowerCase();
  if (s === 'confirmed') return '<span class="ov-pill">' + (lang() === 'el' ? 'Επιβεβ.' : 'Confirmed') + '</span>';
  if (s === 'pending')   return '<span class="ov-pill warn">' + (lang() === 'el' ? 'Εκκρεμεί' : 'Pending') + '</span>';
  if (s === 'completed') return '<span class="ov-pill ok">' + (lang() === 'el' ? 'Ολοκλ.' : 'Done') + '</span>';
  if (s === 'cancelled') return '<span class="ov-pill" style="background:rgba(179,38,30,0.1);color:var(--er)">' + (lang() === 'el' ? 'Ακυρ.' : 'Cancelled') + '</span>';
  if (s === 'walk_in' || s === 'walkin') return '<span class="ov-pill warn">' + (lang() === 'el' ? 'Walk-in' : 'Walk-in') + '</span>';
  return '<span class="ov-pill">' + escapeHtml(status || '—') + '</span>';
}

export function initOverviewActions() {
  const nb = document.getElementById('ov_newBooking');
  if (nb && !nb._wired) {
    nb._wired = true;
    nb.addEventListener('click', () => {
      const tab = document.querySelector('.staff-tab[data-pane="manual"]');
      if (tab) tab.click();
    });
  }
  const jc = document.getElementById('ov_jumpCal');
  if (jc && !jc._wired) {
    jc._wired = true;
    jc.addEventListener('click', () => {
      const tab = document.querySelector('.staff-tab[data-pane="bookings"]');
      if (tab) tab.click();
    });
  }
  const ja = document.getElementById('ov_jumpAll');
  if (ja && !ja._wired) {
    ja._wired = true;
    ja.addEventListener('click', () => {
      const tab = document.querySelector('.staff-tab[data-pane="bookings"]');
      if (tab) tab.click();
    });
  }
}

export async function loadOverview() {
  initOverviewActions();
  const today = todayISO();

  // Date and greeting
  const dateEl = document.getElementById('ov_date');
  if (dateEl) dateEl.textContent = fmtDateLong();
  const greet = document.getElementById('ov_greet');
  if (greet) {
    const hour = new Date().getHours();
    const name = (state.ME && state.ME.name) ? state.ME.name.split(' ')[0] : '';
    const enHi = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
    const elHi = hour < 12 ? 'Καλημέρα' : hour < 18 ? 'Καλό απόγευμα' : 'Καλησπέρα';
    const hi = lang() === 'el' ? elHi : enHi;
    greet.textContent = name ? `${hi}, ${name}.` : `${hi}.`;
  }

  // Pull today's bookings, services (for prices), and waitlist in parallel
  const [bookR, servR, waitR] = await Promise.all([
    api('GET', `/staff/api/bookings?date=${today}`),
    api('GET', '/staff/api/services'),
    api('GET', '/staff/api/waitlist'),
  ]);

  const bookings = (bookR.ok && Array.isArray(bookR.data)) ? bookR.data : [];
  const services = (servR.ok && Array.isArray(servR.data)) ? servR.data : [];
  const waitlist = (waitR.ok && Array.isArray(waitR.data)) ? waitR.data : [];
  const priceById = Object.fromEntries(services.map(s => [s.id, Number(s.price) || 0]));

  // KPI: today's bookings (excluding cancelled)
  const liveBookings = bookings.filter(b => (b.status || '').toLowerCase() !== 'cancelled');
  const kBookings = document.getElementById('ov_k_bookings');
  if (kBookings) kBookings.textContent = String(liveBookings.length);

  // KPI: revenue estimate — sum of service prices for non-cancelled bookings.
  // The booking row already carries servicePrice (snapshot at booking time)
  // so we don't need the services lookup, and using it means renamed or
  // deleted services don't drop revenue to 0.
  const revenue = liveBookings.reduce((sum, b) => {
    const direct = Number(b.servicePrice);
    if (Number.isFinite(direct)) return sum + direct;
    const sid = b.serviceId || b.service_id;
    const price = priceById[sid];
    return sum + (Number.isFinite(price) ? price : 0);
  }, 0);
  const kRev = document.getElementById('ov_k_revenue');
  if (kRev) kRev.textContent = fmtMoney(revenue);

  // KPI: waitlist
  const kWait = document.getElementById('ov_k_waitlist');
  if (kWait) kWait.textContent = String(waitlist.length);

  // KPI: 30-day rating — pull from reviews-overview if available
  const kRating = document.getElementById('ov_k_rating');
  if (kRating) {
    try {
      const rv = await api('GET', '/staff/api/reviews-overview');
      if (rv.ok && rv.data) {
        const avg = Number(rv.data.shopAvg ?? rv.data.average ?? rv.data.avg);
        if (Number.isFinite(avg) && avg > 0) {
          kRating.textContent = avg.toFixed(1) + '★';
        } else {
          kRating.textContent = '—';
        }
      } else {
        kRating.textContent = '—';
      }
    } catch { kRating.textContent = '—'; }
  }

  // ── Today's schedule list ────────────────────────────────────────
  const schedEl = document.getElementById('ov_schedule');
  if (schedEl) {
    if (!liveBookings.length) {
      schedEl.innerHTML = `<div class="ov-empty">${lang() === 'el' ? 'Καμία κράτηση σήμερα.' : 'No bookings today.'}</div>`;
    } else {
      const rows = liveBookings
        .slice()
        .sort((a, b) => (a.time || '').localeCompare(b.time || ''))
        .map(b => {
          // mapBooking in lib/db.js produces camelCase; the snake_case
          // fallbacks here only exist for resilience if some other code
          // path ever passes raw DB rows through.
          const name      = b.userName      || b.customerName   || b.customer_name   || (lang() === 'el' ? 'Πελάτης' : 'Customer');
          const svcName   = b.serviceName   || b.service_name   || '—';
          const staffName = b.staffName     || b.staff_name     || '';
          const dur       = Number(b.serviceDuration || b.service_duration);
          const price     = Number(b.servicePrice    || b.service_price);
          const time = b.time || '—';
          const durStr = Number.isFinite(dur) && dur > 0 ? `${dur}m` : '';
          return `<div class="ov-row-item">
            <div class="time">${escapeHtml(time)}<small>${escapeHtml(durStr)}</small></div>
            <div>
              <div class="name">${escapeHtml(name)}</div>
              <div class="meta">${escapeHtml(svcName)}${staffName ? ' · ' + escapeHtml(staffName) : ''}${Number.isFinite(price) && price > 0 ? ' · ' + fmtMoney(price) : ''}</div>
            </div>
            ${pillFor(b.status)}
          </div>`;
        });
      schedEl.innerHTML = rows.join('');
    }
  }

  // ── Next-up list (next 5 after current time) ─────────────────────
  const nextEl = document.getElementById('ov_nextup');
  if (nextEl) {
    const now = new Date();
    const hhmm = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    const upcoming = liveBookings
      .filter(b => (b.time || '') >= hhmm)
      .sort((a, b) => (a.time || '').localeCompare(b.time || ''))
      .slice(0, 5);
    if (!upcoming.length) {
      nextEl.innerHTML = `<div class="ov-empty">${lang() === 'el' ? 'Τελείωσε η μέρα.' : 'Day complete.'}</div>`;
    } else {
      nextEl.innerHTML = upcoming.map(b => {
        const name    = b.userName    || b.customerName || b.customer_name || '—';
        const svcName = b.serviceName || b.service_name || '—';
        return `<div class="ov-row-item">
          <div class="time">${escapeHtml(b.time || '—')}</div>
          <div>
            <div class="name">${escapeHtml(name)}</div>
            <div class="meta">${escapeHtml(svcName)}</div>
          </div>
          ${pillFor(b.status)}
        </div>`;
      }).join('');
    }
  }

  // Sidebar badge: today's bookings count
  const badge = document.getElementById('stf-badge-bookings');
  if (badge) {
    if (liveBookings.length) { badge.textContent = liveBookings.length; badge.classList.add('has'); }
    else badge.classList.remove('has');
  }
  const wBadge = document.getElementById('stf-badge-waitlist');
  if (wBadge) {
    if (waitlist.length) { wBadge.textContent = waitlist.length; wBadge.classList.add('has'); }
    else wBadge.classList.remove('has');
  }
}
