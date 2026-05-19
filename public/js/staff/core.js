// core.js – shared state, helpers, re-export of global functions
export let LANG = localStorage.getItem('lang') || 'en';

export let ME = null;
export let SVCS = [];
export let STAFFLIST = [];
export let ASSIGN = {};
export let STAFF_SCHEDULES = {};
export let STAFF_STATS = {};
export let SHOP_CFG = {};
export let _locations = [];

// Re-export global helpers from app.js (they exist on window)
export const api = window.api;
export const t = window.t;
export const setLang = window.setLang;
export const toast = window.toast;

export function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c];
  });
}

export function escapeAttr(s) { return escapeHtml(s); }

export function todayIso() { return new Date().toISOString().split('T')[0]; }

export function timeToMinutes(t) { const p = (t || '00:00').split(':'); return (+p[0]) * 60 + (+p[1]); }

export function _localIso(dt) {
  return dt.getFullYear() + '-' + String(dt.getMonth()+1).padStart(2,'0') + '-' + String(dt.getDate()).padStart(2,'0');
}

export function _weekStartOf(dateStr) {
  const d = new Date(dateStr + 'T12:00');
  const dow = d.getDay();
  const diff = dow === 0 ? -6 : 1 - dow;
  d.setDate(d.getDate() + diff);
  return d.toISOString().split('T')[0];
}

export function _addDays(dateStr, n) {
  const d = new Date(dateStr + 'T12:00');
  d.setDate(d.getDate() + n);
  return d.toISOString().split('T')[0];
}

export function currentStaffFilter() {
  const sel = document.getElementById('staffFilter');
  return sel ? sel.value : '';
}
