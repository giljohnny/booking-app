// main.js — entry point. Boots the staff dashboard, wires tabs, handles
// language toggle, re-renders the active pane on `langchanged`.

import {
  state, lang, api, setLang, toast,
  escapeHtml, escapeAttr, FLAG_GB, FLAG_GR,
} from './core.js';
import {
  setBookingsDomRefs, initBookingsTab, loadBookings,
  loadWeekBookings, loadMonthBookings, bkView,
} from './bookings.js';
import { initManualTab, openManualBookingFor } from './manual.js';
import { loadWaitlistView } from './waitlist.js';
import { loadCustomers }    from './customers.js';
import { loadServices }     from './services.js';
import { loadStaffPane }    from './staff-management.js';
import { loadSettings }     from './settings.js';
import { loadEmailConfig }  from './email-config.js';
import { loadAnalyticsV2 }  from './analytics.js';

// Expose globally for any non-module code that needs it (e.g. inline onclicks
// or the waitlist "Book" jump elsewhere in the app).
window.openManualBookingFor = openManualBookingFor;

document.addEventListener('DOMContentLoaded', () => {
  // ── Language toggle ──────────────────────────────────────────────────────
  const langToggle = document.getElementById('langToggle');
  if (langToggle) {
    langToggle.innerHTML = lang() === 'en' ? FLAG_GR() : FLAG_GB();
    langToggle.addEventListener('click', () => {
      const next = lang() === 'en' ? 'el' : 'en';
      setLang(next);
      langToggle.innerHTML = next === 'en' ? FLAG_GR() : FLAG_GB();
    });
  }

  // ── Fetch current staff (auth check + role-based UI) ─────────────────────
  api('GET', '/staff/api/me').then(r => {
    if (r.status === 401) { location.href = '/staff/login'; return; }
    if (!r.ok) return;
    state.ME = r.data;
    document.getElementById('staffName').textContent = r.data.name;
    const roleEl = document.getElementById('staffRole');
    roleEl.textContent = lang() === 'el'
      ? (r.data.role === 'admin' ? 'διαχειριστής' : 'υπάλληλος')
      : r.data.role;
    roleEl.setAttribute('data-en', r.data.role);
    roleEl.setAttribute('data-el', r.data.role === 'admin' ? 'διαχειριστής' : 'υπάλληλος');
    if (r.data.role !== 'admin') {
      document.querySelectorAll('.staff-tab.adm').forEach(tab => tab.style.display = 'none');
    } else {
      populateStaffFilter();
    }
  });

  // ── Shop name in the header ──────────────────────────────────────────────
  api('GET', '/api/config/public').then(r => {
    if (r.ok && r.data && r.data.businessName) {
      const bizEl = document.getElementById('bizTitle');
      if (bizEl) bizEl.textContent = r.data.businessName.toUpperCase();
      document.title = r.data.businessName + ' — Staff';
    }
  });

  // Wire the bookings module's DOM references before any render call.
  setBookingsDomRefs();

  // ── Tab switching ────────────────────────────────────────────────────────
  const tabs = document.querySelectorAll('.staff-tab');
  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      const pane = tab.getAttribute('data-pane');
      tabs.forEach(t => t.classList.remove('on'));
      tab.classList.add('on');
      document.querySelectorAll('.pane').forEach(p => p.style.display = 'none');
      const paneEl = document.getElementById(`pane-${pane}`);
      if (paneEl) paneEl.style.display = 'block';
      onTabOpen(pane);
    });
  });

  function onTabOpen(pane) {
    if (pane === 'bookings')  initBookingsTab();
    if (pane === 'manual')    initManualTab();
    if (pane === 'waitlist')  loadWaitlistView();
    if (pane === 'services')  loadServices();
    if (pane === 'staff')     loadStaffPane();
    if (pane === 'customers') loadCustomers();
    if (pane === 'settings')  loadSettings();
    if (pane === 'email')     loadEmailConfig();
    if (pane === 'analytics') loadAnalyticsV2();
  }
  // Expose so `langchanged` can re-render the current pane.
  window.__onTabOpen = onTabOpen;

  // ── Initial render ───────────────────────────────────────────────────────
  initBookingsTab();

  // ── Re-render active pane when language toggles ─────────────────────────
  // app.js dispatches this event after every setLang() call.
  document.addEventListener('langchanged', () => {
    const active = document.querySelector('.staff-tab.on');
    if (active) onTabOpen(active.getAttribute('data-pane'));
  });

  // ── Staff filter (admin-only slicer for bookings) ────────────────────────
  function populateStaffFilter() {
    const sel = document.getElementById('staffFilter');
    if (!sel) return;
    sel.style.display = '';
    api('GET', '/staff/api/staff-list').then(r => {
      if (!r.ok || !Array.isArray(r.data)) return;
      const allLabel = lang() === 'el' ? 'Όλοι οι stylists' : 'All stylists';
      sel.innerHTML = `<option value="">${allLabel}</option>` +
        r.data.map(s => `<option value="${escapeAttr(s.id)}">${escapeHtml(s.name)}</option>`).join('');
    });
    sel.addEventListener('change', () => {
      if (bkView === 'list')          loadBookings();
      else if (bkView === 'calendar') loadWeekBookings();
      else                             loadMonthBookings();
    });
  }
});
