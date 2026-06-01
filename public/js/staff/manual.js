// manual.js — manual booking form, customer search, pre-fill support.
import { state, lang, api, toast, escapeHtml, escapeAttr, todayIso, isPlaceholderEmail } from './core.js';

let mbInited = false;
let _mbCustomers = [];
let _mbSuggestDebounce = null;
let _mbPrefill = null;
let _mbServices = [];          // full service list (unfiltered)
let _mbAssign = {};            // { staffId: [serviceId, …] } per-staff assignments

export function openManualBookingFor(opts) {
  _mbPrefill = opts || {};
  const tab = document.querySelector('.staff-tab[data-pane="manual"]');
  if (tab) tab.click();
}

export function initManualTab() {
  if (!mbInited) {
    mbInited = true;
    const nameInp   = document.getElementById('mb_name');
    const suggestBox = document.getElementById('mb_name_suggest');
    if (nameInp && suggestBox) {
      nameInp.addEventListener('input', () => {
        clearTimeout(_mbSuggestDebounce);
        const q = nameInp.value.trim().toLowerCase();
        if (q.length < 2) { suggestBox.style.display = 'none'; return; }
        _mbSuggestDebounce = setTimeout(() => {
          const matches = _mbCustomers.filter(c => {
            const realEmail = c.email && !isPlaceholderEmail(c.email) ? c.email : '';
            return (c.name  && c.name.toLowerCase().includes(q)) ||
                   (realEmail && realEmail.toLowerCase().includes(q));
          }).slice(0, 8);
          if (!matches.length) { suggestBox.style.display = 'none'; return; }
          suggestBox.innerHTML = matches.map(c => {
            // Never prefill / display the synthetic walk-in email — it's not a
            // real address. Keep the field blank when the customer doesn't have one.
            const realEmail = c.email && !isPlaceholderEmail(c.email) ? c.email : '';
            const subParts = [];
            if (realEmail) subParts.push(escapeHtml(realEmail));
            if (c.phone)   subParts.push(escapeHtml(c.phone));
            if (!subParts.length) subParts.push(lang() === 'el' ? 'walk-in' : 'walk-in');
            return `
            <div class="mb-suggest-item" style="padding:0.55rem 0.8rem;cursor:pointer;border-bottom:1px solid var(--line);font-size:0.88rem"
                 data-name="${escapeAttr(c.name)}" data-email="${escapeAttr(realEmail)}" data-phone="${escapeAttr(c.phone || '')}">
              <div style="font-family:var(--serif)">${escapeHtml(c.name)}</div>
              <div style="font-family:var(--mono);font-size:0.72rem;color:var(--mu)">${subParts.join(' · ')}</div>
            </div>`;
          }).join('');
          suggestBox.style.display = 'block';
          suggestBox.querySelectorAll('.mb-suggest-item').forEach(item => {
            item.addEventListener('click', () => {
              document.getElementById('mb_name').value  = item.getAttribute('data-name');
              document.getElementById('mb_email').value = item.getAttribute('data-email');
              document.getElementById('mb_phone').value = item.getAttribute('data-phone');
              suggestBox.style.display = 'none';
            });
          });
        }, 150);
      });
      nameInp.addEventListener('blur', () => setTimeout(() => suggestBox.style.display = 'none', 200));
    }
    const mbBtn = document.getElementById('mb_btn');
    if (mbBtn) mbBtn.addEventListener('click', () => submitManualBooking());

    // Reload slots when the date / service inputs change.
    ['mb_date', 'mb_svc'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('change', loadManualSlots);
    });
    // Changing the stylist re-filters the service list to what that stylist
    // actually performs, then reloads slots for the (possibly new) service.
    const stfEl = document.getElementById('mb_stf');
    if (stfEl) stfEl.addEventListener('change', () => { populateServiceOptions(); loadManualSlots(); });
  }
  // Always reload options and apply prefill when tab opens.
  reloadManualOptions();
}

async function reloadManualOptions() {
  // Wait for ME to be ready (auth response).
  let tries = 0;
  while (!state.ME && tries < 40) { await new Promise(r => setTimeout(r, 100)); tries++; }
  const [svcRes, stfRes, assignRes] = await Promise.all([
    api('GET', '/staff/api/services'),
    api('GET', '/staff/api/staff-list'),
    api('GET', '/staff/api/staff-services'),
  ]);
  if (svcRes.ok) _mbServices = svcRes.data || [];
  _mbAssign = (assignRes.ok && assignRes.data) ? assignRes.data : {};
  if (stfRes.ok) {
    // Every staff member can now create manual bookings for ANY stylist —
    // covers the walk-in case where a customer arrives asking for Stylist X
    // while a different staff member is at the desk. The booking is still
    // attributed (booked_by_staff_id) to whoever created it.
    const list = stfRes.data;
    const sel = document.getElementById('mb_stf');
    // Reorder: the currently signed-in staff member appears first so they
    // book themselves by default (the most common case at the front desk).
    let ordered = list;
    if (state.ME && state.ME.id) {
      const meIdx = list.findIndex(s => s.id === state.ME.id);
      if (meIdx > 0) {
        ordered = [list[meIdx], ...list.slice(0, meIdx), ...list.slice(meIdx + 1)];
      }
    }
    sel.innerHTML = ordered.map(s => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join('');
    // Default selection = me (unless prefill overrides below).
    if (state.ME && state.ME.id && ordered.some(s => s.id === state.ME.id)) {
      sel.value = state.ME.id;
    }
  }
  // Apply prefill (if any) — set fields before slots load. Staff must be set
  // before we build the service list, since the list is filtered per stylist.
  const p = _mbPrefill || {};
  if (p.date)          document.getElementById('mb_date').value  = p.date;
  if (p.staffId)       document.getElementById('mb_stf').value   = p.staffId;
  if (p.customerName)  document.getElementById('mb_name').value  = p.customerName;
  if (p.customerEmail) document.getElementById('mb_email').value = p.customerEmail;
  if (p.customerPhone) document.getElementById('mb_phone').value = p.customerPhone;
  if (p.time)          document.getElementById('mb_time').setAttribute('data-prefill-time', p.time);
  // Build the service options for the chosen stylist, preferring the prefill
  // service if that stylist actually performs it.
  populateServiceOptions(p.serviceId);
  _mbPrefill = null;
  // Ensure mb_date has a value before requesting slots.
  const dateEl = document.getElementById('mb_date');
  if (dateEl && !dateEl.value) dateEl.value = todayIso();
  loadManualSlots();
  // Load customer list for autocomplete — cached for 60s so rapid tab switching
  // doesn't hammer the endpoint on busy shops.
  const now = Date.now();
  if (!_mbCustomers.length || !_mbCustomersAt || (now - _mbCustomersAt) > 60_000) {
    const custRes = await api('GET', '/staff/api/customers/search');
    if (custRes.ok) {
      _mbCustomers = custRes.data || [];
      _mbCustomersAt = now;
    }
  }
}
let _mbCustomersAt = 0;

// Populate the service <select> with only the services the currently-selected
// stylist performs. Mirrors the server-side rule (db.staffPerformsService):
// if the shop uses assignments at all, a stylist is restricted to their own
// list (an empty list shows no services); only when NO stylist has any
// assignment do we fall back to showing every service.
// `preferServiceId` keeps a desired selection (e.g. from prefill) when valid.
function populateServiceOptions(preferServiceId) {
  const sel = document.getElementById('mb_svc');
  if (!sel) return;
  const staffId = document.getElementById('mb_stf').value;
  const prev = preferServiceId || sel.value;
  const inUse = Object.values(_mbAssign).some(a => Array.isArray(a) && a.length > 0);
  const assigned = _mbAssign[staffId];
  const list = !inUse
    ? _mbServices
    : _mbServices.filter(s => Array.isArray(assigned) && assigned.includes(s.id));
  sel.innerHTML = list.map(s => {
    const name = lang() === 'el' && s.name_el ? s.name_el : s.name_en;
    return `<option value="${s.id}">${escapeHtml(name)} · ${s.duration}min · €${s.price}</option>`;
  }).join('');
  // Restore the previous/preferred selection if the stylist still offers it;
  // otherwise the browser defaults to the first option.
  if (prev && list.some(s => s.id === prev)) sel.value = prev;
}

async function loadManualSlots() {
  const date    = document.getElementById('mb_date').value;
  const staffId = document.getElementById('mb_stf').value;
  const svcId   = document.getElementById('mb_svc').value;
  const sel     = document.getElementById('mb_time');
  if (!date || !staffId) { sel.innerHTML = '<option value="">—</option>'; return; }
  sel.innerHTML = '<option value="">loading…</option>';
  const res = await api('GET', `/staff/api/slots?date=${date}&staffId=${staffId}&serviceId=${svcId}`);
  if (!res.ok) { sel.innerHTML = '<option>error</option>'; return; }
  const avail = (res.data || []).filter(s => s.available);
  if (!avail.length) {
    sel.innerHTML = `<option value="">${lang() === 'el' ? 'καμία διαθέσιμη ώρα' : 'no times available'}</option>`;
    return;
  }
  sel.innerHTML = avail.map(s => `<option value="${s.time}">${s.time}</option>`).join('');
  const wantedTime = sel.getAttribute('data-prefill-time');
  if (wantedTime) {
    sel.removeAttribute('data-prefill-time');
    const exact = avail.find(s => s.time === wantedTime);
    if (exact) sel.value = wantedTime;
    else {
      const wMin = (t => { let p = t.split(':'); return (+p[0])*60+(+p[1]); })(wantedTime);
      let best = avail.reduce((acc, s) => {
        const m = (t => { let p = t.split(':'); return (+p[0])*60+(+p[1]); })(s.time);
        const d = Math.abs(m - wMin);
        if (!acc || d < acc.d) return { time: s.time, d };
        return acc;
      }, null);
      if (best) sel.value = best.time;
    }
  }
}

function submitManualBooking() {
  const btn = document.getElementById('mb_btn');
  const body = {
    customerName:  document.getElementById('mb_name').value.trim(),
    customerEmail: document.getElementById('mb_email').value.trim() || null,
    customerPhone: document.getElementById('mb_phone').value.trim() || null,
    serviceId:     document.getElementById('mb_svc').value,
    staffId:       document.getElementById('mb_stf').value,
    date:          document.getElementById('mb_date').value,
    time:          document.getElementById('mb_time').value,
    notes:         document.getElementById('mb_notes').value.trim(),
    source:        document.getElementById('mb_source').value || undefined,
    sendEmail:     document.getElementById('mb_sendEmail').checked,
  };
  const err = document.getElementById('mb_err');
  err.style.display = 'none';
  if (!body.customerName || !body.serviceId || !body.staffId || !body.date || !body.time) {
    err.textContent = lang() === 'el' ? 'Συμπληρώστε τα υποχρεωτικά πεδία.' : 'Please fill all required fields.';
    err.style.display = 'flex';
    return;
  }
  btn.disabled = true;
  btn.textContent = lang() === 'el' ? 'Δημιουργία…' : 'Creating…';
  api('POST', '/staff/api/bookings', body).then(r => {
    btn.disabled = false;
    btn.textContent = lang() === 'el' ? 'Δημιουργία' : 'Create Booking';
    if (r.ok) {
      toast(lang() === 'el' ? 'Κράτηση δημιουργήθηκε ✓' : 'Booking created ✓', 'ok');
      document.getElementById('mb_name').value      = '';
      document.getElementById('mb_email').value     = '';
      document.getElementById('mb_phone').value     = '';
      document.getElementById('mb_notes').value     = '';
      document.getElementById('mb_source').value    = '';
      document.getElementById('mb_sendEmail').checked = false;
      loadManualSlots();
      return;
    }
    err.textContent = (r.data && r.data.error) || 'Failed';
    err.style.display = 'flex';
  });
}
