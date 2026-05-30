// staff-management.js — admin pane: per-staff services, schedules, profile.
// All cross-module state is read/written via the shared `state` object.
import { state, lang, api, toast, escapeHtml, escapeAttr } from './core.js';

export async function loadStaffPane() {
  const box = document.getElementById('stfList');
  box.innerHTML = '<div class="spinner"></div>';
  const [staffRes, svcRes, assignRes, schedRes, statsRes, cfgRes, locRes] = await Promise.all([
    api('GET', '/staff/api/staff-list'),
    api('GET', '/staff/api/services'),
    api('GET', '/staff/api/staff-services'),
    api('GET', '/staff/api/staff-schedules'),
    api('GET', '/staff/api/staff-stats'),
    api('GET', '/staff/api/config'),
    api('GET', '/staff/api/locations'),
  ]);
  if (staffRes.status === 401) { location.href = '/staff/login'; return; }
  if (!staffRes.ok) {
    box.innerHTML = `<p class="muted" style="color:var(--er)">${staffRes.data?.error || 'Failed to load.'}</p>`;
    return;
  }
  state.STAFFLIST       = staffRes.data || [];
  state.SVCS            = svcRes.ok    ? svcRes.data    : [];
  state.ASSIGN          = assignRes.ok ? assignRes.data : {};
  state.STAFF_SCHEDULES = schedRes.ok  ? schedRes.data  : {};
  state.STAFF_STATS     = statsRes.ok  ? statsRes.data  : {};
  state.SHOP_CFG        = cfgRes.ok    ? cfgRes.data    : {};
  state.LOCATIONS       = (locRes.ok && Array.isArray(locRes.data)) ? locRes.data : [];
  renderStaffPane();
}

function renderStaffPane() {
  const box = document.getElementById('stfList');
  if (!state.STAFFLIST.length) {
    box.innerHTML = `<p class="muted">${lang() === 'el' ? 'Δεν υπάρχει προσωπικό.' : 'No staff members.'}</p>`;
    return;
  }
  const shopDays  = state.SHOP_CFG.workingDays || [1,2,3,4,5,6];
  const shopStart = state.SHOP_CFG.workingHours?.start || '09:00';
  const shopEnd   = state.SHOP_CFG.workingHours?.end   || '19:00';
  const dayNames  = lang() === 'el'
    ? ['','Δευ','Τρι','Τετ','Πεμ','Παρ','Σαβ','Κυρ']
    : ['','Mon','Tue','Wed','Thu','Fri','Sat','Sun'];

  box.innerHTML = state.STAFFLIST.map(s => {
    const stats          = state.STAFF_STATS[s.id]     || { bookings:0, avgRating:null, reviewCount:0 };
    const sched          = state.STAFF_SCHEDULES[s.id] || {};
    const hasCustomSched = !!(sched.workingDays || sched.workingHours);
    const schedDays      = sched.workingDays            || shopDays;
    const schedStart     = sched.workingHours?.start    || shopStart;
    const schedEnd       = sched.workingHours?.end      || shopEnd;
    const ratingStr      = stats.avgRating != null
      ? `★ ${stats.avgRating.toFixed(1)} (${stats.reviewCount})`
      : (lang() === 'el' ? 'Χωρίς' : 'None');
    const assigned = state.ASSIGN[s.id] || [];
    const chips = state.SVCS.map(svc => {
      const on = assigned.includes(svc.id);
      const name = lang() === 'el' && svc.name_el ? svc.name_el : svc.name_en;
      return `<span class="checkchip${on ? ' on' : ''}" data-stf="${s.id}" data-svc="${svc.id}">${escapeHtml(name)}</span>`;
    }).join('');
    let dayChips = '';
    for (let d = 1; d <= 7; d++) {
      const on = schedDays.includes(d);
      dayChips += `<span class="checkchip${on ? ' on' : ''}" data-stf-day="${s.id}" data-day="${d}">${dayNames[d]}</span>`;
    }
    const loc = state.LOCATIONS.find(l => l.id === s.locationId);
    const profileHtml = `<div style="display:flex;flex-wrap:wrap;gap:0.5rem;align-items:center;margin-bottom:0.5rem">
      ${s.photo ? `<img src="${escapeAttr(s.photo)}" style="width:36px;height:36px;border-radius:50%;object-fit:cover">` : ''}
      ${s.email ? `<span class="muted" style="font-size:0.78rem">✉ ${escapeHtml(s.email)}</span>` : ''}
      ${loc ? `<span class="muted" style="font-size:0.78rem">📍 ${escapeHtml(loc.name)}</span>` : ''}
      <button class="btn-link" style="font-size:0.76rem" data-edit-profile="${s.id}">${lang() === 'el' ? '✏ Προφίλ' : '✏ Profile'}</button>
    </div>`;
    return `<div class="stf-mgmt-card" data-stf-card="${s.id}">
      <div class="stf-mgmt-header"><div><div class="stf-mgmt-name">${escapeHtml(s.name)}</div><div class="stf-mgmt-role">${s.role}</div></div>
      ${s.id !== state.ME?.id ? `<button class="stf-remove-btn" data-stf-rm="${s.id}" data-name="${escapeAttr(s.name)}">${lang() === 'el' ? 'Αφαίρεση' : 'Remove'}</button>` : ''}</div>
      ${profileHtml}
      <div class="stf-mgmt-stats">
        <div class="stf-stat"><div class="stf-stat-val">${stats.bookings}</div><div class="stf-stat-lbl">${lang() === 'el' ? 'Κρατήσεις' : 'Bookings'}</div></div>
        <div class="stf-stat"><div class="stf-stat-val" style="${stats.avgRating!=null?'color:var(--gold)':''}">${ratingStr}</div><div class="stf-stat-lbl">${lang() === 'el' ? 'Βαθμολογία' : 'Rating'}</div></div>
      </div>
      <div class="stf-section-title">${lang() === 'el' ? 'Υπηρεσίες' : 'Services'}</div>
      <div class="checkrow">${chips}</div>
      <div class="stf-section-title">${lang() === 'el' ? 'Ωράριο' : 'Schedule'}</div>
      <button class="stf-sched-toggle" data-stf-sched="${s.id}">${hasCustomSched ? (lang() === 'el' ? 'Ατομικό ωράριο ✓' : 'Custom schedule ✓') : (lang() === 'el' ? 'Ορισμός ατομικού ωραρίου' : 'Set individual schedule')}</button>
      <div class="stf-sched-body${hasCustomSched ? ' open' : ''}" id="sched-body-${s.id}">
        <div class="stf-schedule-row"><label>${lang() === 'el' ? 'Ώρες' : 'Hours'}:</label><input type="time" data-stf-start="${s.id}" value="${escapeAttr(schedStart)}"><span>-</span><input type="time" data-stf-end="${s.id}" value="${escapeAttr(schedEnd)}"></div>
        <div class="checkrow">${dayChips}</div>
        <button class="stf-sched-toggle" data-stf-clear="${s.id}" style="color:var(--mu);font-size:0.66rem">${lang() === 'el' ? 'Επαναφορά σε προεπιλογή καταστήματος' : 'Reset to shop default'}</button>
      </div>
    </div>`;
  }).join('');

  // ── Bind service chips ────────────────────────────────────────────────
  box.querySelectorAll('.checkchip[data-stf][data-svc]').forEach(chip => {
    chip.addEventListener('click', () => {
      const stf = chip.getAttribute('data-stf'), svc = chip.getAttribute('data-svc');
      if (!state.ASSIGN[stf]) state.ASSIGN[stf] = [];
      const idx = state.ASSIGN[stf].indexOf(svc);
      if (idx >= 0) state.ASSIGN[stf].splice(idx, 1);
      else state.ASSIGN[stf].push(svc);
      chip.classList.toggle('on');
    });
  });
  // ── Bind profile-edit buttons ─────────────────────────────────────────
  box.querySelectorAll('[data-edit-profile]').forEach(btn => {
    btn.addEventListener('click', () => openProfileModal(btn.getAttribute('data-edit-profile')));
  });
  // ── Bind schedule toggles ─────────────────────────────────────────────
  box.querySelectorAll('[data-stf-sched]').forEach(btn => {
    btn.addEventListener('click', () => {
      const body = document.getElementById(`sched-body-${btn.getAttribute('data-stf-sched')}`);
      if (body) body.classList.toggle('open');
    });
  });
  // ── Bind schedule day chips ───────────────────────────────────────────
  box.querySelectorAll('[data-stf-day]').forEach(chip => {
    chip.addEventListener('click', () => {
      const stf = chip.getAttribute('data-stf-day');
      const day = parseInt(chip.getAttribute('data-day'));
      if (!state.STAFF_SCHEDULES[stf]) state.STAFF_SCHEDULES[stf] = {};
      if (!state.STAFF_SCHEDULES[stf].workingDays) state.STAFF_SCHEDULES[stf].workingDays = [...shopDays];
      const arr = state.STAFF_SCHEDULES[stf].workingDays;
      const idx = arr.indexOf(day);
      if (idx >= 0) arr.splice(idx, 1);
      else arr.push(day);
      chip.classList.toggle('on');
    });
  });
  // ── Bind start/end time inputs ────────────────────────────────────────
  box.querySelectorAll('[data-stf-start]').forEach(inp => {
    inp.addEventListener('change', function() {
      const stf = this.getAttribute('data-stf-start');
      if (!state.STAFF_SCHEDULES[stf]) state.STAFF_SCHEDULES[stf] = {};
      if (!state.STAFF_SCHEDULES[stf].workingHours) state.STAFF_SCHEDULES[stf].workingHours = {};
      state.STAFF_SCHEDULES[stf].workingHours.start = this.value;
    });
  });
  box.querySelectorAll('[data-stf-end]').forEach(inp => {
    inp.addEventListener('change', function() {
      const stf = this.getAttribute('data-stf-end');
      if (!state.STAFF_SCHEDULES[stf]) state.STAFF_SCHEDULES[stf] = {};
      if (!state.STAFF_SCHEDULES[stf].workingHours) state.STAFF_SCHEDULES[stf].workingHours = {};
      state.STAFF_SCHEDULES[stf].workingHours.end = this.value;
    });
  });
  // ── Bind reset-to-shop-default ────────────────────────────────────────
  box.querySelectorAll('[data-stf-clear]').forEach(btn => {
    btn.addEventListener('click', () => {
      const stf = btn.getAttribute('data-stf-clear');
      delete state.STAFF_SCHEDULES[stf];
      renderStaffPane();
      toast(lang() === 'el' ? 'Ωράριο επαναφέρθηκε' : 'Schedule reset', 'ok');
    });
  });
  // ── Bind remove-staff ─────────────────────────────────────────────────
  box.querySelectorAll('[data-stf-rm]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const stfId = btn.getAttribute('data-stf-rm');
      const name  = btn.getAttribute('data-name');
      if (!confirm(lang() === 'el' ? `Σίγουρα θέλετε να αφαιρέσετε τον/την ${name};` : `Remove ${name}?`)) return;
      btn.disabled = true;
      const r = await api('DELETE', `/staff/api/staff/${encodeURIComponent(stfId)}`);
      if (r.ok) { toast(lang() === 'el' ? 'Αφαιρέθηκε' : 'Removed', 'ok'); loadStaffPane(); }
      else      { toast(r.data?.error || 'Failed', 'err'); btn.disabled = false; }
    });
  });

  // ── Save All Changes button ───────────────────────────────────────────
  const saveBtn = document.getElementById('saveStfBtn');
  if (saveBtn && !saveBtn._bound) {
    saveBtn._bound = true;
    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      saveBtn.textContent = lang() === 'el' ? 'Αποθήκευση…' : 'Saving…';
      // Collect schedule times from open bodies.
      state.STAFFLIST.forEach(s => {
        const startEl = document.querySelector(`[data-stf-start="${s.id}"]`);
        const endEl   = document.querySelector(`[data-stf-end="${s.id}"]`);
        const body    = document.getElementById(`sched-body-${s.id}`);
        if (startEl && endEl && body && body.classList.contains('open')) {
          if (!state.STAFF_SCHEDULES[s.id]) state.STAFF_SCHEDULES[s.id] = {};
          if (!state.STAFF_SCHEDULES[s.id].workingHours) state.STAFF_SCHEDULES[s.id].workingHours = {};
          state.STAFF_SCHEDULES[s.id].workingHours.start = startEl.value;
          state.STAFF_SCHEDULES[s.id].workingHours.end   = endEl.value;
          // Don't synthesise workingDays from shop defaults — let the backend
          // preserve whatever's already saved for this staff member. Writing
          // shopDays here silently overwrites a custom day-of-week schedule
          // when staff only meant to edit their working hours.
        }
      });
      const [assignRes, schedRes] = await Promise.all([
        api('PUT', '/staff/api/staff-services',  state.ASSIGN),
        api('PUT', '/staff/api/staff-schedules', state.STAFF_SCHEDULES),
      ]);
      saveBtn.disabled = false;
      saveBtn.textContent = lang() === 'el' ? 'Αποθήκευση Αλλαγών' : 'Save All Changes';
      if (!assignRes.ok || !schedRes.ok) toast(lang() === 'el' ? 'Αποτυχία' : 'Failed', 'err');
      else                                toast(lang() === 'el' ? 'Αποθηκεύτηκε' : 'Saved', 'ok');
    });
  }
}

async function openProfileModal(staffId) {
  const staff = state.STAFFLIST.find(s => s.id === staffId);
  if (!staff) return;
  const locRes = await api('GET', '/staff/api/locations');
  const locs   = (locRes.ok && Array.isArray(locRes.data)) ? locRes.data : [];
  const html = `<div style="padding:1.2rem">
    <h3 style="margin-bottom:1rem">${lang() === 'el' ? 'Προφίλ' : 'Profile'}: ${escapeHtml(staff.name)}</h3>
    <div class="field"><label>Photo URL</label><input type="url" id="prof_photo" value="${escapeAttr(staff.photo || '')}" placeholder="https://..."></div>
    <p class="muted" style="font-size:0.75rem;margin-top:-0.5rem;margin-bottom:0.6rem">${lang() === 'el' ? 'Προτεινόμενο μέγεθος: 400×500px (4:5).' : 'Recommended: 400×500px (4:5 portrait).'}</p>
    <div class="field"><label>Email (${lang() === 'el' ? 'για ειδοποιήσεις' : 'for notifications'})</label><input type="email" id="prof_email" value="${escapeAttr(staff.email || '')}" placeholder="staff@email.com"></div>
    <div class="field"><label>${lang() === 'el' ? 'Τοποθεσία' : 'Location'}</label><select id="prof_loc"><option value="">—</option>${locs.map(l => `<option value="${l.id}"${staff.locationId===l.id?' selected':''}>${escapeHtml(l.name)}</option>`).join('')}</select></div>
    <button class="btn" id="prof_save">${lang() === 'el' ? 'Αποθήκευση' : 'Save'}</button>
  </div>`;
  showModal(html);
  document.getElementById('prof_save').addEventListener('click', async () => {
    const btn = document.getElementById('prof_save');
    btn.disabled = true;
    const r = await api('PUT', `/staff/api/staff/${staffId}/profile`, {
      photo:      document.getElementById('prof_photo').value,
      email:      document.getElementById('prof_email').value,
      locationId: document.getElementById('prof_loc').value,
    });
    btn.disabled = false;
    if (r.ok) { toast(lang() === 'el' ? 'Αποθηκεύτηκε' : 'Saved', 'ok'); closeModal(); loadStaffPane(); }
    else      { toast(r.data?.error || 'Error', 'err'); }
  });
}

function showModal(html) {
  let m = document.createElement('div');
  m.className = 'modal-overlay';
  m.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.5);z-index:999;display:flex;align-items:center;justify-content:center;padding:1rem';
  m.innerHTML = `<div style="background:var(--paper);border-radius:16px;max-width:440px;width:100%;max-height:90vh;overflow-y:auto">${html}</div>`;
  m.addEventListener('click', e => { if (e.target === m) closeModal(); });
  document.body.appendChild(m);
}
function closeModal() { const m = document.querySelector('.modal-overlay'); if (m) m.remove(); }
