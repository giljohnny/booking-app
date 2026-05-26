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
import { loadReviewsOverview, loadMyReviewStats } from './reviews.js';
import { initLoyaltyPane } from './loyalty.js';
import { loadOverview, initOverviewActions } from './overview.js';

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
    // Boot the notification bell once we know who we are.
    initNotificationBell();
  });

  // ── Shop name + cached config in the header ─────────────────────────────
  // We populate state.SHOP_CFG here so the bookings week/month views don't
  // refire /api/config/public on every render (they were the major source of
  // redundant network calls on tab switches).
  api('GET', '/api/config/public').then(r => {
    if (r.ok && r.data) {
      state.SHOP_CFG = r.data;
      if (r.data.businessName) {
        const bizEl = document.getElementById('bizTitle');
        if (bizEl) bizEl.textContent = r.data.businessName.toUpperCase();
        document.title = r.data.businessName + ' — Staff';
      }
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
    if (pane === 'overview') loadOverview();
    if (pane === 'bookings')  initBookingsTab();
    if (pane === 'manual')    initManualTab();
    if (pane === 'waitlist')  loadWaitlistView();
    if (pane === 'services')  loadServices();
    if (pane === 'staff')     loadStaffPane();
    if (pane === 'customers') loadCustomers();
    if (pane === 'reviews')   loadReviewsOverview();
    if (pane === 'loyalty')   initLoyaltyPane();
    if (pane === 'settings')  loadSettings();
    if (pane === 'email')     loadEmailConfig();
    if (pane === 'analytics') {
      loadAnalyticsV2();
      // Non-admins additionally get their personal review stats inside
      // analytics. Admins see the full Reviews tab instead, so the block
      // stays hidden for them — loadMyReviewStats hides it on failure
      // anyway, and analytics.js will explicitly hide it for shop scope.
      if (state.ME && state.ME.role !== 'admin') loadMyReviewStats();
    }
  }
  // Expose so `langchanged` can re-render the current pane.
  window.__onTabOpen = onTabOpen;

  // ── Initial render ───────────────────────────────────────────────────────
  // Overview is the default landing for admins. Non-admins see Bookings.
  // (We still set bookings DOM refs above so a switch to Bookings just works.)
  initOverviewActions();
  loadOverview();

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

  // ── Notification bell ─────────────────────────────────────────────────────
  // Polls /staff/api/notifications/unread-count every 60s and updates the
  // badge. Clicking the bell opens a panel listing recent notifications and
  // marks everything read in one call. All notifications are scoped to the
  // signed-in staff member by the API — no cross-staff leakage possible.
  function initNotificationBell() {
    const btn = document.getElementById('notifBtn');
    const panel = document.getElementById('notifPanel');
    const badge = document.getElementById('notifBadge');
    const list = document.getElementById('notifList');
    if (!btn || !panel || !badge || !list) return;

    let pollTimer = null;

    function refreshCount() {
      api('GET', '/staff/api/notifications/unread-count').then(r => {
        if (!r.ok) return;
        const n = Number(r.data && r.data.count) || 0;
        if (n > 0) {
          badge.textContent = n > 99 ? '99+' : String(n);
          badge.style.display = 'inline-flex';
        } else {
          badge.style.display = 'none';
        }
      });
    }

    function fmtTime(iso) {
      try {
        const d = new Date(iso);
        const now = new Date();
        const diff = (now - d) / 1000;
        if (diff < 60)      return lang() === 'el' ? 'τώρα'           : 'just now';
        if (diff < 3600)    return Math.floor(diff/60)   + (lang() === 'el' ? 'λ' : 'm');
        if (diff < 86400)   return Math.floor(diff/3600) + (lang() === 'el' ? 'ώ' : 'h');
        if (diff < 604800)  return Math.floor(diff/86400) + (lang() === 'el' ? 'η' : 'd');
        return d.toLocaleDateString();
      } catch (e) { return ''; }
    }

    function renderNotif(n) {
      const p = n.payload || {};
      let icon = '🔔', text = n.type;
      if (n.type === 'new_booking') {
        icon = '📅';
        text = lang() === 'el'
          ? `Νέα κράτηση: ${p.customerName || '—'} · ${p.service || ''} · ${p.date || ''} ${p.time || ''}`
          : `New booking: ${p.customerName || '—'} · ${p.service || ''} · ${p.date || ''} ${p.time || ''}`;
      } else if (n.type === 'booking_cancelled') {
        icon = '❌';
        text = lang() === 'el'
          ? `Ακυρώθηκε: ${p.customerName || '—'} · ${p.date || ''} ${p.time || ''}`
          : `Cancelled: ${p.customerName || '—'} · ${p.date || ''} ${p.time || ''}`;
      } else if (n.type === 'booking_updated') {
        icon = '✏️';
        text = lang() === 'el'
          ? `Ενημερώθηκε: ${p.customerName || '—'} · ${p.oldStatus || ''} → ${p.newStatus || ''}`
          : `Updated: ${p.customerName || '—'} · ${p.oldStatus || ''} → ${p.newStatus || ''}`;
      } else if (n.type === 'waitlist_promoted') {
        icon = '📨';
        const count = p.waitersNotified || 1;
        text = lang() === 'el'
          ? `Ειδοποίηση λίστας: ${count} πελάτες για ${p.date || ''} ${p.time || ''}`
          : `Waitlist notified: ${count} customer${count === 1 ? '' : 's'} for ${p.date || ''} ${p.time || ''}`;
      } else if (n.type === 'review_submitted') {
        icon = '⭐';
        const stars = '★'.repeat(p.rating || 0);
        text = lang() === 'el'
          ? `Νέα αξιολόγηση: ${stars} από ${p.customerName || 'πελάτη'}`
          : `New review: ${stars} from ${p.customerName || 'customer'}`;
      }
      const unread = !n.readAt;
      return `<div class="notif-item${unread ? ' unread' : ''}">
        <div class="notif-ico">${icon}</div>
        <div class="notif-body">
          <div class="notif-text">${escapeHtml(text)}</div>
          <div class="notif-time">${escapeHtml(fmtTime(n.createdAt))}</div>
        </div>
      </div>`;
    }

    function openPanel() {
      panel.classList.add('on');
      list.innerHTML = '<div class="muted" style="padding:1rem;text-align:center;font-size:0.85rem">' +
                       (lang() === 'el' ? 'Φόρτωση…' : 'Loading…') + '</div>';
      api('GET', '/staff/api/notifications').then(r => {
        if (!r.ok) { list.innerHTML = '<div class="muted" style="padding:1rem;text-align:center">—</div>'; return; }
        const items = Array.isArray(r.data) ? r.data : [];
        if (!items.length) {
          list.innerHTML = '<div class="muted" style="padding:1.4rem;text-align:center;font-size:0.85rem">' +
                           (lang() === 'el' ? 'Καμία ειδοποίηση' : 'No notifications yet') + '</div>';
        } else {
          list.innerHTML = items.map(renderNotif).join('');
        }
        // Mark them read once the panel is open + rendered.
        api('POST', '/staff/api/notifications/read').then(() => refreshCount());
      });
    }

    function closePanel() { panel.classList.remove('on'); }

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (panel.classList.contains('on')) closePanel();
      else openPanel();
    });
    // Click-outside to close
    document.addEventListener('click', (e) => {
      if (!panel.classList.contains('on')) return;
      if (panel.contains(e.target) || btn.contains(e.target)) return;
      closePanel();
    });

    refreshCount();
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(refreshCount, 60 * 1000);

    // Pause polling when the tab is hidden — saves backend requests and CPU
    // for staff who leave the dashboard open in a background tab. When the
    // tab becomes visible again, refresh once immediately so the badge is
    // current, then resume the regular interval.
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      } else if (!pollTimer) {
        refreshCount();
        pollTimer = setInterval(refreshCount, 60 * 1000);
      }
    });
  }
});
