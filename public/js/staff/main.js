// main.js – entry point
import { setLang, api, toast, LANG, ME, escapeHtml, escapeAttr } from './core.js';
import { setBookingsDomRefs, initBookingsTab, loadBookings, shiftDay, bkView, loadWeekBookings, loadMonthBookings } from './bookings.js';
import { initManualTab, openManualBookingFor } from './manual.js';
import { loadWaitlistView } from './waitlist.js';
import { loadCustomers } from './customers.js';
import { loadServices } from './services.js';
import { loadStaffPane } from './staff-management.js';
import { loadSettings } from './settings.js';
import { loadEmailConfig } from './email-config.js';
import { loadAnalyticsV2 } from './analytics.js';

// Expose globally for waitlist "Book" button
window.openManualBookingFor = openManualBookingFor;

document.addEventListener('DOMContentLoaded', () => {
  // Language toggle
  const langToggle = document.getElementById('langToggle');
  if (langToggle) {
    langToggle.innerHTML = LANG === 'en' ? FLAG_GR : FLAG_GB;
    langToggle.addEventListener('click', () => setLang(LANG === 'en' ? 'el' : 'en'));
  }

  // Fetch current staff
  api('GET', '/staff/api/me').then(r => {
    if (r.status === 401) { location.href = '/staff/login'; return; }
    if (r.ok) {
      window.ME = r.data;
      document.getElementById('staffName').textContent = r.data.name;
      const roleEl = document.getElementById('staffRole');
      roleEl.textContent = LANG === 'el' ? (r.data.role === 'admin' ? 'διαχειριστής' : 'υπάλληλος') : r.data.role;
      roleEl.setAttribute('data-en', r.data.role);
      roleEl.setAttribute('data-el', r.data.role === 'admin' ? 'διαχειριστής' : 'υπάλληλος');
      if (r.data.role !== 'admin') {
        document.querySelectorAll('.staff-tab.adm').forEach(tab => tab.style.display = 'none');
      }
      if (r.data.role === 'admin') populateStaffFilter();
    }
  });

  api('GET', '/api/config/public').then(r => {
    if (r.ok && r.data && r.data.businessName) {
      document.getElementById('bizTitle').textContent = r.data.businessName.toUpperCase();
      document.title = r.data.businessName + ' — Staff';
    }
  });

  // Set DOM references for bookings module
  setBookingsDomRefs();

  // Tab switching
  const tabs = document.querySelectorAll('.staff-tab');
  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      const pane = tab.getAttribute('data-pane');
      tabs.forEach(t => t.classList.remove('on'));
      tab.classList.add('on');
      document.querySelectorAll('.pane').forEach(p => p.style.display = 'none');
      document.getElementById(`pane-${pane}`).style.display = 'block';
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

  // Start with bookings tab
  initBookingsTab();

  function populateStaffFilter() {
    const sel = document.getElementById('staffFilter');
    if (!sel) return;
    sel.style.display = '';
    api('GET', '/staff/api/staff-list').then(r => {
      if (!r.ok || !Array.isArray(r.data)) return;
      const allLabel = LANG === 'el' ? 'Όλοι οι stylists' : 'All stylists';
      sel.innerHTML = `<option value="">${allLabel}</option>` +
        r.data.map(s => `<option value="${escapeAttr(s.id)}">${escapeHtml(s.name)}</option>`).join('');
    });
    sel.addEventListener('change', () => {
      if (bkView === 'list') loadBookings();
      else if (bkView === 'calendar') loadWeekBookings();
      else loadMonthBookings();
    });
  }
});
