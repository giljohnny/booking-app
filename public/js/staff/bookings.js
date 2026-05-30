// bookings.js — day, week, month views + status updates.
import {
  state, lang, api, toast, escapeHtml,
  todayIso, timeToMinutes, _weekStartOf, _addDays, _localIso,
  currentStaffFilter,
} from './core.js';
import { openManualBookingFor } from './manual.js';

export let bkView = localStorage.getItem('staff_bk_view_v1') || 'list';

let dayPick, bookingsBox, bookingsCalBox, bookingsMonthBox, calModalBg, calModalStatus;

// Monotonic token so rapid date/view switches don't race — only the most
// recent fetch is allowed to render. Without this, clicking ‹ › quickly can
// briefly flash older days' data after the latest request completes first
// in some networks.
let _bkFetchToken = 0;

export function setBookingsDomRefs() {
  dayPick          = document.getElementById('dayPick');
  bookingsBox      = document.getElementById('bookingsBox');
  bookingsCalBox   = document.getElementById('bookingsCalBox');
  bookingsMonthBox = document.getElementById('bookingsMonthBox');
  calModalBg       = document.getElementById('calModalBg');
  calModalStatus   = document.getElementById('calModalStatus');
}

function applyViewToggleUI() {
  const vtList  = document.getElementById('vt_list');
  const vtCal   = document.getElementById('vt_cal');
  const vtMonth = document.getElementById('vt_month');
  if (vtList)  vtList.classList.toggle('on', bkView === 'list');
  if (vtCal)   vtCal.classList.toggle('on', bkView === 'calendar');
  if (vtMonth) vtMonth.classList.toggle('on', bkView === 'month');
  if (vtList)  vtList.setAttribute('aria-pressed', bkView === 'list');
  if (vtCal)   vtCal.setAttribute('aria-pressed', bkView === 'calendar');
  if (vtMonth) vtMonth.setAttribute('aria-pressed', bkView === 'month');
  if (bookingsBox)      bookingsBox.style.display      = bkView === 'list'     ? '' : 'none';
  if (bookingsCalBox)   bookingsCalBox.style.display   = bkView === 'calendar' ? '' : 'none';
  if (bookingsMonthBox) bookingsMonthBox.style.display = bkView === 'month'    ? '' : 'none';
}

export function loadBookings() {
  if (!dayPick.value) dayPick.value = todayIso();
  if (bkView === 'calendar') { loadWeekBookings();  return; }
  if (bkView === 'month')    { loadMonthBookings(); return; }
  const d  = dayPick.value;
  const dt = new Date(d + 'T12:00');
  document.getElementById('dayLbl').textContent =
    dt.toLocaleDateString(lang() === 'el' ? 'el-GR' : 'en-US',
      { weekday: 'long', month: 'long', day: 'numeric' });
  bookingsBox.innerHTML = '<div class="spinner"></div>';
  const token = ++_bkFetchToken;
  api('GET', `/staff/api/bookings?date=${d}`).then(r => {
    // Drop stale responses — a newer fetch has already superseded this one.
    if (token !== _bkFetchToken) return;
    if (r.status === 401) { location.href = '/staff/login'; return; }
    if (!r.ok) {
      bookingsBox.innerHTML = `<div class="card" style="text-align:center;padding:1.6rem"><p class="muted" style="color:var(--er);margin-bottom:.8rem">${r.data?.error || 'Failed to load.'}</p><button class="btn btn-ghost btn-sm" data-bk-retry>Try again</button></div>`;
      const retry = bookingsBox.querySelector('[data-bk-retry]');
      if (retry) retry.addEventListener('click', () => location.reload());
      return;
    }
    const bks = (r.data || []).filter(b => b.status !== 'cancelled');
    const staffFilter = currentStaffFilter();
    const filtered = staffFilter ? bks.filter(b => b.staffId === staffFilter) : bks;
    renderBookingsList(filtered);
  });
}

function renderBookingsList(bks) {
  if (!bks.length) {
    bookingsBox.innerHTML = `<div class="card" style="text-align:center;padding:1.6rem"><p class="muted">${lang() === 'el' ? 'Καμία κράτηση αυτή την ημέρα.' : 'No bookings on this day.'}</p></div>`;
    return;
  }
  const statusLabels = lang() === 'el'
    ? { confirmed:'Επιβεβ.', completed:'Ολοκλ.', cancelled:'Ακυρωμ.', 'no-show':'Απουσία' }
    : { confirmed:'Confirmed', completed:'Completed', cancelled:'Cancelled', 'no-show':'No-show' };
  const rsLabel = lang() === 'el' ? 'Αλλαγή ώρας' : 'Reschedule';
  bookingsBox.innerHTML = bks.map(b => {
    let srcTag = '';
    if (b.source === 'walkin')      srcTag = '<span class="src-tag src-walkin">WALK-IN</span>';
    else if (b.source === 'phone')  srcTag = '<span class="src-tag src-phone">PHONE</span>';
    else if (b.source === 'staff')  srcTag = '<span class="src-tag src-staff">STAFF</span>';
    const statusOpts = ['confirmed','completed','cancelled','no-show']
      .map(s => `<option value="${s}"${s===b.status?' selected':''}>${statusLabels[s]}</option>`).join('');
    // Reschedule is only meaningful for confirmed bookings. Completed/
    // cancelled/no-show rows hide the button to avoid surprise actions.
    const rsBtn = (b.status === 'confirmed')
      ? `<button class="btn btn-ghost btn-sm rs-btn" data-id="${b.id}" style="white-space:nowrap;padding:0.4rem 0.7rem;font-size:0.72rem">${rsLabel}</button>`
      : '';
    return `<div class="bk-row ${b.status}" data-id="${b.id}">
      <div class="bk-time">${b.time}</div>
      <div class="bk-info">
        <div class="name">${escapeHtml(b.userName)}</div>
        <div class="meta">${escapeHtml(b.serviceName)} · ${b.serviceDuration} min · €${b.servicePrice} · ${escapeHtml(b.staffName)}</div>
        ${b.notes ? `<div class="meta">📝 ${escapeHtml(b.notes)}</div>` : ''}
        ${srcTag}
      </div>
      <div class="bk-actions" style="flex-direction:column;gap:0.3rem;align-items:stretch">
        <select data-id="${b.id}" class="status-sel">${statusOpts}</select>
        ${rsBtn}
      </div>
    </div>`;
  }).join('');
  document.querySelectorAll('#bookingsBox .status-sel').forEach(sel => {
    sel.setAttribute('data-prev', sel.value);
    sel.addEventListener('change', () => {
      const id = sel.getAttribute('data-id');
      const newStatus = sel.value;
      const prev = sel.getAttribute('data-prev');
      handleStatusChange(id, newStatus, prev, (resolved, ok) => {
        if (ok) sel.setAttribute('data-prev', resolved);
        else sel.value = prev;
        sel.disabled = false;
      });
    });
  });
  // Wire the Reschedule button on each row → opens the reschedule sub-modal.
  document.querySelectorAll('#bookingsBox .rs-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-id');
      const booking = bks.find(b => b.id === id);
      if (booking) openRescheduleModal(booking);
    });
  });
}

function handleStatusChange(id, newStatus, prevStatus, cb) {
  const isCompletion = (newStatus === 'completed' && prevStatus !== 'completed');
  if (isCompletion) {
    askReviewConfirm(decision => {
      if (decision === 'cancel') { cb(prevStatus, false); return; }
      api('PATCH', `/staff/api/bookings/${encodeURIComponent(id)}`, { status: newStatus, requestReview: decision === 'yes' }).then(r => {
        if (r.ok) {
          toast(lang() === 'el'
            ? (decision === 'yes' ? 'Ενημερώθηκε · Θα σταλεί review' : 'Ενημερώθηκε')
            : (decision === 'yes' ? 'Updated · Review link queued' : 'Updated'), 'ok');
          cb(newStatus, true);
          loadBookings();
        } else { toast(r.data.error || 'Failed', 'err'); cb(prevStatus, false); }
      });
    });
    return;
  }
  api('PATCH', `/staff/api/bookings/${encodeURIComponent(id)}`, { status: newStatus }).then(r => {
    if (r.ok) { toast(lang() === 'el' ? 'Ενημερώθηκε' : 'Updated', 'ok'); cb(newStatus, true); loadBookings(); }
    else { toast(r.data.error || 'Failed', 'err'); cb(prevStatus, false); }
  });
}

function askDragRescheduleConfirm(booking, newDate, newTime, cb) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg on';
  bg.setAttribute('role', 'dialog');
  bg.setAttribute('aria-modal', 'true');
  bg.style.alignItems = 'center';
  const who = escapeHtml(booking.userName || '');
  const whenNew = escapeHtml(newDate + ' ' + newTime);
  bg.innerHTML = `<div class="modal" style="max-width:420px;border-radius:14px;animation:none" tabindex="-1">
    <div class="modal-title">${lang() === 'el' ? 'Επιβεβαίωση αλλαγής ώρας' : 'Confirm reschedule'}</div>
    <p class="muted" style="margin-bottom:1.2rem">${lang() === 'el' ? `Αλλαγή του ραντεβού του ${who} σε ${whenNew};` : `Reschedule ${who} to ${whenNew}?`}</p>
    <button class="btn" id="drYes" style="margin-bottom:.5rem">${lang() === 'el' ? 'Ναι, αλλαγή' : 'Yes, reschedule'}</button>
    <button class="btn btn-ghost" id="drNo" style="border-color:transparent;color:var(--mu)">${lang() === 'el' ? 'Άκυρο' : 'Cancel'}</button>
  </div>`;
  document.body.appendChild(bg);
  const release = (window.openModalA11y && window.openModalA11y(bg, { onEscape: () => { bg.remove(); cb(false); } })) || null;
  const finish = (ok) => { if (release) release(); bg.remove(); cb(ok); };
  document.getElementById('drYes').addEventListener('click', () => finish(true));
  document.getElementById('drNo').addEventListener('click',  () => finish(false));
  bg.addEventListener('click', e => { if (e.target === bg) finish(false); });
}

function askReviewConfirm(cb) {
  let bg = document.createElement('div');
  bg.className = 'modal-bg on';
  bg.style.alignItems = 'center';
  bg.innerHTML = `<div class="modal" style="max-width:420px;border-radius:14px;animation:none">
    <div class="modal-title">${lang() === 'el' ? 'Αποστολή review;' : 'Send review link to customer?'}</div>
    <p class="muted" style="margin-bottom:1.2rem">${lang() === 'el' ? 'Θα σταλεί email με σύνδεσμο review περίπου 1 ώρα μετά.' : 'A review-request email will be sent ~1 hour after marking complete.'}</p>
    <button class="btn" id="rcYes" style="margin-bottom:.5rem">${lang() === 'el' ? 'Ναι, αποστολή' : 'Yes, send'}</button>
    <button class="btn btn-ghost" id="rcNo" style="margin-bottom:.5rem">${lang() === 'el' ? 'Όχι, ολοκλήρωση χωρίς review' : 'No, complete without review'}</button>
    <button class="btn btn-ghost" id="rcCancel" style="border-color:transparent;color:var(--mu)">${lang() === 'el' ? 'Άκυρο' : 'Cancel'}</button>
  </div>`;
  document.body.appendChild(bg);
  document.getElementById('rcYes').addEventListener('click',    () => { bg.remove(); cb('yes'); });
  document.getElementById('rcNo').addEventListener('click',     () => { bg.remove(); cb('no'); });
  document.getElementById('rcCancel').addEventListener('click', () => { bg.remove(); cb('cancel'); });
  bg.addEventListener('click', e => { if (e.target === bg) { bg.remove(); cb('cancel'); } });
}

export async function loadWeekBookings() {
  if (!dayPick.value) dayPick.value = todayIso();
  const weekStart = _weekStartOf(dayPick.value);
  const weekEnd   = _addDays(weekStart, 6);
  const dt = new Date(weekStart + 'T12:00');
  document.getElementById('dayLbl').textContent =
    dt.toLocaleDateString(lang() === 'el' ? 'el-GR' : 'en-US', { month: 'short', day: 'numeric' }) +
    ' – ' +
    new Date(weekEnd + 'T12:00').toLocaleDateString(lang() === 'el' ? 'el-GR' : 'en-US',
      { month: 'short', day: 'numeric', year: 'numeric' });
  bookingsCalBox.innerHTML = '<div class="spinner"></div>';
  const token = ++_bkFetchToken;
  const res = await api('GET', `/staff/api/bookings?from=${weekStart}&to=${weekEnd}`);
  if (token !== _bkFetchToken) return; // superseded by a newer click
  if (res.status === 401) { location.href = '/staff/login'; return; }
  if (!res.ok) { bookingsCalBox.innerHTML = '<p class="muted" style="color:var(--er)">Failed to load.</p>'; return; }
  let bks = (res.data || []).filter(b => b.status !== 'cancelled');
  const staffFilter = currentStaffFilter();
  if (staffFilter) bks = bks.filter(b => b.staffId === staffFilter);
  await renderWeekCalendar(bks, weekStart);
}

async function renderWeekCalendar(bks, weekStart) {
  // main.js fetches /api/config/public on boot and caches the result on
  // state.SHOP_CFG, so on the typical path no extra request is needed.
  // Fall back to a fresh fetch only if it isn't populated yet (e.g. the
  // boot request hasn't resolved by the time the user opens Week view).
  let cfg = state.SHOP_CFG;
  if (!cfg || !cfg.workingHours) {
    const cfgRes = await api('GET', '/api/config/public');
    if (cfgRes.ok) { cfg = cfgRes.data; state.SHOP_CFG = cfg; }
  }
  let startMin = timeToMinutes(cfg.workingHours?.start || '09:00');
  let endMin   = timeToMinutes(cfg.workingHours?.end   || '20:00');
  bks.forEach(b => {
    const s = timeToMinutes(b.time);
    const e = s + (b.serviceDuration || 30);
    if (s < startMin) startMin = Math.max(0, s - 30);
    if (e > endMin)   endMin   = Math.min(24*60, e + 30);
  });
  const slotMinutes = 60;
  const slotH       = 48;
  const totalSlots  = Math.ceil((endMin - startMin) / slotMinutes);
  const totalH      = totalSlots * slotH;
  const dayNames = lang() === 'el'
    ? ['Δευ','Τρι','Τετ','Πεμ','Παρ','Σαβ','Κυρ']
    : ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
  const today = todayIso();
  let headerCells = '', columnsHtml = '';
  for (let di = 0; di < 7; di++) {
    const dayIso  = _addDays(weekStart, di);
    const dayDate = new Date(dayIso + 'T12:00');
    const isToday = dayIso === today;
    headerCells += `<div class="cal-staff-cell" style="${isToday ? 'background:rgba(184,137,61,0.15)' : ''}">
      <span>${dayNames[di]}</span>
      <small>${dayDate.getDate()}</small>
    </div>`;
    const dayBks = bks.filter(b => b.date === dayIso);
    let blocks = '';
    dayBks.forEach(b => {
      const bStart   = timeToMinutes(b.time);
      const bDur     = b.serviceDuration || 30;
      const topPx    = ((bStart - startMin) / (endMin - startMin)) * totalH;
      const heightPx = Math.max(20, (bDur / (endMin - startMin)) * totalH - 2);
      // Only confirmed bookings are draggable. Completed/no-show shouldn't move;
      // cancelled aren't shown.
      const isDraggable = b.status === 'confirmed';
      blocks += `<div class="cal-block ${b.status}" data-id="${b.id}"${isDraggable ? ' draggable="true"' : ''} style="top:${topPx}px;height:${heightPx}px${isDraggable ? ';cursor:grab' : ''}" title="${isDraggable ? (lang() === 'el' ? 'Σύρετε για επαναπρογραμματισμό' : 'Drag to reschedule') : ''}">
        <div class="cb-name">${escapeHtml(b.userName)}</div>
        <div class="cb-time">${b.time}</div>
      </div>`;
    });
    columnsHtml += `<div class="cal-column" data-day-iso="${dayIso}" style="--cal-slot-h:${slotH}px;${isToday ? 'background:rgba(184,137,61,0.04)' : ''}">${blocks}</div>`;
  }
  let timesHtml = '';
  for (let t = startMin; t < endMin; t += slotMinutes) {
    const h = String(Math.floor(t / 60)).padStart(2, '0') + ':00';
    timesHtml += `<div class="cal-time-cell full-hour" style="height:${slotH}px">${h}</div>`;
  }
  bookingsCalBox.innerHTML = `
    <div class="cal-wrap">
      <div class="cal-header" style="grid-template-columns:60px 1fr">
        <div class="cal-corner"></div>
        <div class="cal-staff-row" style="grid-template-columns:repeat(7,1fr)">${headerCells}</div>
      </div>
      <div class="cal-body">
        <div class="cal-times" style="grid-template-rows:repeat(${totalSlots},${slotH}px)">${timesHtml}</div>
        <div class="cal-grid" style="grid-template-columns:repeat(7,1fr);position:relative;height:${totalH}px">${columnsHtml}</div>
      </div>
    </div>`;
  bookingsCalBox.querySelectorAll('.cal-block').forEach(el => {
    el.addEventListener('click', (e) => {
      // Suppress click that fires after a drag (some browsers fire click on drop).
      if (el._suppressClick) { el._suppressClick = false; return; }
      e.stopPropagation();
      const id = el.getAttribute('data-id');
      const booking = bks.find(b => b.id === id);
      if (booking) openCalModal(booking);
    });
    // ── Drag-to-reschedule ──────────────────────────────────────────────
    if (el.getAttribute('draggable') === 'true') {
      el.addEventListener('dragstart', (e) => {
        const id = el.getAttribute('data-id');
        e.dataTransfer.setData('text/plain', id);
        e.dataTransfer.effectAllowed = 'move';
        el.classList.add('cal-block-dragging');
        el.style.opacity = '0.5';
      });
      el.addEventListener('dragend', () => {
        el.classList.remove('cal-block-dragging');
        el.style.opacity = '';
        el._suppressClick = true;
        setTimeout(() => { el._suppressClick = false; }, 50);
        // Clear any lingering drag-over outline left on columns the cursor
        // crossed but didn't drop on (some browsers skip the final
        // dragleave).
        bookingsCalBox.querySelectorAll('.cal-column-drag-over')
          .forEach(c => c.classList.remove('cal-column-drag-over'));
      });
    }
  });
  bookingsCalBox.querySelectorAll('.cal-column').forEach(col => {
    col.addEventListener('click', (e) => {
      if (e.target.closest('.cal-block')) return;
      // After a drop, browsers may fire a synthetic click on the column.
      // Skip it so we don't accidentally open the manual-booking modal.
      if (col._suppressClick) { col._suppressClick = false; return; }
      const rect = col.getBoundingClientRect();
      const yWithin = e.clientY - rect.top;
      if (yWithin < 0) return;
      const minsFromStart = (yWithin / totalH) * (endMin - startMin);
      let absMins = startMin + minsFromStart;
      // Snap DOWN to the shop's configured slot duration (default 30) instead
      // of rounding to nearest 15 — so clicking anywhere inside the 12:00 row
      // gives 12:00, never 12:30. We use Math.floor + the configured grid so
      // the prefilled time always matches a real bookable slot.
      const snap = Math.max(5, (cfg.slotDuration || 30));
      absMins = Math.max(0, Math.min(24*60 - snap, Math.floor(absMins / snap) * snap));
      const hh = String(Math.floor(absMins / 60)).padStart(2,'0');
      const mm = String(absMins % 60).padStart(2,'0');
      openManualBookingFor({
        date: col.getAttribute('data-day-iso'),
        time: hh + ':' + mm,
        staffId: currentStaffFilter() || null,
      });
    });
    // ── Drop target: reschedule a dragged booking onto this column/time ──
    col.addEventListener('dragover', (e) => {
      // Must preventDefault to be a valid drop target.
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      col.classList.add('cal-column-drag-over');
    });
    col.addEventListener('dragleave', (e) => {
      // Only clear if we're actually leaving the column (not entering a child).
      if (!col.contains(e.relatedTarget)) col.classList.remove('cal-column-drag-over');
    });
    col.addEventListener('drop', (e) => {
      e.preventDefault();
      col.classList.remove('cal-column-drag-over');
      // Suppress the click that some browsers fire on the column after drop.
      col._suppressClick = true;
      setTimeout(() => { col._suppressClick = false; }, 50);
      const id = e.dataTransfer.getData('text/plain');
      if (!id) return;
      const booking = bks.find(b => b.id === id);
      if (!booking) return;
      // Figure out the snapped target time from the drop Y position.
      const rect = col.getBoundingClientRect();
      const yWithin = e.clientY - rect.top;
      if (yWithin < 0) return;
      const minsFromStart = (yWithin / totalH) * (endMin - startMin);
      let absMins = startMin + minsFromStart;
      const snap = Math.max(5, (cfg.slotDuration || 30));
      absMins = Math.max(0, Math.min(24*60 - snap, Math.floor(absMins / snap) * snap));
      const hh = String(Math.floor(absMins / 60)).padStart(2,'0');
      const mm = String(absMins % 60).padStart(2,'0');
      const newTime = hh + ':' + mm;
      const newDate = col.getAttribute('data-day-iso');
      if (newDate === booking.date && newTime === booking.time) return; // unchanged
      // Inline confirm instead of window.confirm — native confirm blocks the
      // thread mid-drag on mobile, leaving the dragging visual state stuck.
      askDragRescheduleConfirm(booking, newDate, newTime, ok => {
        if (!ok) return;
        api('PATCH', `/staff/api/bookings/${encodeURIComponent(booking.id)}/reschedule`, {
          date: newDate, time: newTime,
        }).then(r => {
          if (r.ok) {
            toast(lang() === 'el' ? 'Επαναπρογραμματίστηκε ✓' : 'Rescheduled ✓', 'ok');
            loadWeekBookings();
          } else {
            toast((r.data && r.data.error) || 'Reschedule failed', 'err');
          }
        });
      });
    });
  });
}

export async function loadMonthBookings() {
  if (!dayPick.value) dayPick.value = todayIso();
  const d = new Date(dayPick.value + 'T12:00');
  const year = d.getFullYear(), month = d.getMonth();
  const firstDay = new Date(year, month, 1);
  const lastDay  = new Date(year, month + 1, 0);
  let startDow = firstDay.getDay() || 7;
  const gridStart = new Date(firstDay);
  gridStart.setDate(gridStart.getDate() - (startDow - 1));
  const gridEnd = new Date(lastDay);
  let endDow = gridEnd.getDay() || 7;
  gridEnd.setDate(gridEnd.getDate() + (7 - endDow));
  const fromIso = _localIso(gridStart), toIso = _localIso(gridEnd);
  const monthLabel = firstDay.toLocaleDateString(lang() === 'el' ? 'el-GR' : 'en-US',
    { month: 'long', year: 'numeric' });
  document.getElementById('dayLbl').textContent = monthLabel;
  bookingsMonthBox.innerHTML = '<div class="spinner"></div>';
  const token = ++_bkFetchToken;
  const res = await api('GET', `/staff/api/bookings?from=${fromIso}&to=${toIso}`);
  if (token !== _bkFetchToken) return;
  if (res.status === 401) { location.href = '/staff/login'; return; }
  if (!res.ok) { bookingsMonthBox.innerHTML = '<p class="muted" style="color:var(--er)">Failed to load.</p>'; return; }
  let bks = res.data || [];
  const staffFilter = currentStaffFilter();
  if (staffFilter) bks = bks.filter(b => b.staffId === staffFilter);
  const byDate = {};
  bks.forEach(b => { if (!byDate[b.date]) byDate[b.date] = []; byDate[b.date].push(b); });
  renderMonthGrid(gridStart, month, byDate);
}

function renderMonthGrid(gridStart, activeMonth, byDate) {
  const dayNames = lang() === 'el'
    ? ['Δευ','Τρι','Τετ','Πεμ','Παρ','Σαβ','Κυρ']
    : ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
  const today    = todayIso();
  const selected = dayPick.value;
  let html = '<div class="month-grid">';
  dayNames.forEach(n => { html += `<div class="month-hdr">${n}</div>`; });
  const cur = new Date(gridStart);
  for (let i = 0; i < 42; i++) {
    const iso             = _localIso(cur);
    const isCurrentMonth  = cur.getMonth() === activeMonth;
    const isToday         = iso === today;
    const isSelected      = iso === selected;
    let cls = 'month-cell';
    if (!isCurrentMonth) cls += ' other-month';
    if (isToday)         cls += ' today';
    if (isSelected)      cls += ' selected';
    const dayBks = byDate[iso] || [];
    const active = dayBks.filter(b => b.status !== 'cancelled');
    html += `<div class="${cls}" data-date="${iso}">
      <div class="day-num">${cur.getDate()}</div>`;
    if (active.length) {
      html += `<div class="bk-count">${active.length} ${lang() === 'el' ? 'ραντ.' : 'bk'}</div>`;
      html += '<div class="bk-dots">';
      active.slice(0,6).forEach(b => { html += `<span class="bk-dot ${b.status}"></span>`; });
      if (active.length > 6) html += `<span style="font-size:0.55rem;color:var(--mu)">+${active.length-6}</span>`;
      html += '</div>';
    }
    html += '</div>';
    cur.setDate(cur.getDate() + 1);
  }
  html += '</div>';
  bookingsMonthBox.innerHTML = html;
  bookingsMonthBox.querySelectorAll('.month-cell').forEach(cell => {
    cell.addEventListener('click', () => {
      dayPick.value = cell.getAttribute('data-date');
      bkView = 'list';
      localStorage.setItem('staff_bk_view_v1', bkView);
      applyViewToggleUI();
      loadBookings();
    });
  });
}

// The booking currently shown in the calendar modal. Captured so the
// Reschedule button (which is outside openCalModal's scope) can pick it up.
let _currentModalBooking = null;
let _calRelease = null;
let _rsRelease  = null;

function openCalModal(booking) {
  _currentModalBooking = booking;
  const bg = document.getElementById('calModalBg');
  document.getElementById('calModalTitle').textContent = booking.userName;
  const hideEmail = !booking.userEmail || booking.userEmail.includes('@walkin.invalid') || booking.userEmail.includes('@no-email.local');
  const srcTxt = {
    walkin: lang() === 'el' ? 'Walk-in'    : 'Walk-in',
    phone:  lang() === 'el' ? 'Τηλεφωνική' : 'Phone',
    staff:  lang() === 'el' ? 'Υπάλληλος'  : 'Staff',
    online: lang() === 'el' ? 'Online'     : 'Online',
  }[booking.source] || 'Online';
  document.getElementById('calModalBody').innerHTML = `
    <div class="row"><span class="k">${lang() === 'el' ? 'Υπηρεσία' : 'Service'}</span><span class="v">${escapeHtml(booking.serviceName)}</span></div>
    <div class="row"><span class="k">${lang() === 'el' ? 'Ώρα' : 'Time'}</span><span class="v">${booking.time} · ${booking.serviceDuration || 0} min</span></div>
    <div class="row"><span class="k">${lang() === 'el' ? 'Προσωπικό' : 'Staff'}</span><span class="v">${escapeHtml(booking.staffName)}</span></div>
    <div class="row"><span class="k">${lang() === 'el' ? 'Τιμή' : 'Price'}</span><span class="v">€${booking.servicePrice}</span></div>
    ${booking.userPhone ? `<div class="row"><span class="k">${lang() === 'el' ? 'Τηλέφωνο' : 'Phone'}</span><span class="v">${escapeHtml(booking.userPhone)}</span></div>` : ''}
    ${!hideEmail ? `<div class="row"><span class="k">Email</span><span class="v">${escapeHtml(booking.userEmail)}</span></div>` : ''}
    ${booking.notes ? `<div class="row"><span class="k">${lang() === 'el' ? 'Σημ.' : 'Notes'}</span><span class="v">${escapeHtml(booking.notes)}</span></div>` : ''}
    <div class="row"><span class="k">${lang() === 'el' ? 'Πηγή' : 'Source'}</span><span class="v">${srcTxt}</span></div>
  `;
  const statuses = ['confirmed','completed','cancelled','no-show'];
  const labels = lang() === 'el'
    ? { confirmed:'Επιβεβ.', completed:'Ολοκλ.', cancelled:'Ακυρωμ.', 'no-show':'Απουσία' }
    : { confirmed:'Confirmed', completed:'Completed', cancelled:'Cancelled', 'no-show':'No-show' };
  const sel = document.getElementById('calModalStatus');
  sel.innerHTML = statuses.map(s => `<option value="${s}"${s===booking.status?' selected':''}>${labels[s]}</option>`).join('');
  sel.setAttribute('data-prev', booking.status);
  sel.setAttribute('data-id', booking.id);
  sel.onchange = () => {
    const newStatus = sel.value, prev = sel.getAttribute('data-prev'), id = sel.getAttribute('data-id');
    handleStatusChange(id, newStatus, prev, (resolved, ok) => {
      if (ok) { sel.setAttribute('data-prev', resolved); bg.classList.remove('on'); }
      else { sel.value = prev; }
    });
  };
  // Show/hide Reschedule button based on whether the booking is still active.
  const rsBtn = document.getElementById('calModalReschedule');
  if (rsBtn) rsBtn.style.display = (booking.status === 'confirmed') ? '' : 'none';
  bg.classList.add('on');
  if (window.openModalA11y) _calRelease = window.openModalA11y(bg, { onEscape: closeCalModal });
}

// ── Reschedule sub-modal ─────────────────────────────────────────────────────
// Opens the reschedule picker for `booking`. Loads stylist list + available
// slots for the chosen stylist/date. Calls PATCH /staff/api/bookings/:id/
// reschedule on confirm. Same payload shape as the drag-and-drop reschedule.
let _rsBooking = null;
async function openRescheduleModal(booking) {
  _rsBooking = booking;
  const bg = document.getElementById('rsModalBg');
  if (!bg) return;
  // Close the cal modal if it's open so the user only sees the picker.
  const calBg = document.getElementById('calModalBg');
  if (calBg) calBg.classList.remove('on');

  // Summary line
  const summary = document.getElementById('rsModalSummary');
  if (summary) {
    summary.textContent =
      (lang() === 'el' ? 'Τρέχον: ' : 'Currently: ') +
      booking.date + ' ' + booking.time + ' · ' + booking.staffName;
  }

  // Populate stylist dropdown. If state.STAFFLIST is empty (e.g. not loaded
  // yet on a non-admin who never visits the staff tab), fetch lazily.
  const staffSel = document.getElementById('rsStaff');
  let staffList = state.STAFFLIST;
  if (!staffList || !staffList.length) {
    try {
      const r = await api('GET', '/staff/api/staff-list');
      if (r.ok && Array.isArray(r.data)) staffList = r.data;
    } catch (_e) {}
  }
  if (!staffList || !staffList.length) {
    // Fall back to just the booking's current stylist so reschedule still works.
    staffList = [{ id: booking.staffId, name: booking.staffName }];
  }
  // Non-admins can only reschedule their own bookings — but the dropdown still
  // shows just them (matches backend 403 check).
  const isAdmin = state.ME && state.ME.role === 'admin';
  const visibleStaff = isAdmin ? staffList : staffList.filter(s => s.id === booking.staffId);
  staffSel.innerHTML = visibleStaff.map(s =>
    `<option value="${s.id}"${s.id === booking.staffId ? ' selected' : ''}>${escapeHtml(s.name)}</option>`
  ).join('');
  staffSel.disabled = !isAdmin;

  // Defaults
  const dateInp = document.getElementById('rsDate');
  dateInp.value = booking.date;
  dateInp.min   = todayIso();

  // Clear error banner
  const err = document.getElementById('rsErr');
  if (err) { err.style.display = 'none'; err.textContent = ''; }

  // Reset selected slot
  _rsSelectedTime = null;

  // Initial slot load
  loadRescheduleSlots();

  // Re-load slots whenever staff or date changes.
  staffSel.onchange = loadRescheduleSlots;
  dateInp.onchange  = loadRescheduleSlots;

  bg.classList.add('on');
  if (window.openModalA11y) _rsRelease = window.openModalA11y(bg, { onEscape: closeRescheduleModal });
}

let _rsSelectedTime = null;
async function loadRescheduleSlots() {
  if (!_rsBooking) return;
  const staffSel = document.getElementById('rsStaff');
  const dateInp  = document.getElementById('rsDate');
  const slotsBox = document.getElementById('rsSlots');
  if (!staffSel || !dateInp || !slotsBox) return;
  const staffId = staffSel.value;
  const date    = dateInp.value;
  if (!staffId || !date) {
    slotsBox.innerHTML = `<p class="muted" style="font-size:0.78rem;width:100%;text-align:center;padding:0.6rem">${lang()==='el'?'— επιλέξτε προσωπικό & ημερομηνία —':'— pick staff & date —'}</p>`;
    return;
  }
  slotsBox.innerHTML = '<div class="spinner" style="margin:0.6rem auto"></div>';
  // Reuse the staff slots endpoint with the booking's service so available slots
  // respect the right duration.
  const serviceId = _rsBooking.serviceId;
  const r = await api('GET', `/staff/api/slots?date=${encodeURIComponent(date)}&staffId=${encodeURIComponent(staffId)}&serviceId=${encodeURIComponent(serviceId)}`);
  if (!r.ok) {
    slotsBox.innerHTML = `<p class="muted" style="font-size:0.78rem;width:100%;text-align:center;padding:0.6rem;color:var(--er)">${(r.data && r.data.error) || 'Failed to load slots.'}</p>`;
    return;
  }
  const slots = Array.isArray(r.data) ? r.data : [];
  if (!slots.length) {
    slotsBox.innerHTML = `<p class="muted" style="font-size:0.78rem;width:100%;text-align:center;padding:0.6rem">${lang()==='el'?'Καμία διαθέσιμη ώρα.':'No available times.'}</p>`;
    return;
  }
  // Mark the current booking's slot as still selectable (the API excludes it
  // as "taken" but we want to allow keeping it for staff-change reschedules).
  const isSameDate = date === _rsBooking.date;
  const isSameStaff = staffId === _rsBooking.staffId;
  slotsBox.innerHTML = slots.map(s => {
    const isCurrent = isSameDate && isSameStaff && s.time === _rsBooking.time;
    const available = s.available || isCurrent;
    const cls = available ? '' : ' disabled';
    return `<div class="rs-slot${cls}" data-time="${s.time}"${available ? '' : ' aria-disabled="true"'}>${s.time}</div>`;
  }).join('');
  slotsBox.querySelectorAll('.rs-slot:not(.disabled)').forEach(el => {
    el.addEventListener('click', () => {
      slotsBox.querySelectorAll('.rs-slot').forEach(s => s.classList.remove('on'));
      el.classList.add('on');
      _rsSelectedTime = el.getAttribute('data-time');
    });
  });
}

function closeRescheduleModal() {
  const bg = document.getElementById('rsModalBg');
  if (bg) bg.classList.remove('on');
  if (_rsRelease) { _rsRelease(); _rsRelease = null; }
  _rsBooking = null;
  _rsSelectedTime = null;
}

async function confirmReschedule() {
  if (!_rsBooking) return;
  const staffSel = document.getElementById('rsStaff');
  const dateInp  = document.getElementById('rsDate');
  const err      = document.getElementById('rsErr');
  const btn      = document.getElementById('rsConfirm');
  const newStaffId = staffSel.value;
  const newDate    = dateInp.value;
  const newTime    = _rsSelectedTime;
  if (!newTime) {
    if (err) { err.textContent = lang() === 'el' ? 'Επιλέξτε ώρα.' : 'Pick a time.'; err.style.display = 'block'; }
    return;
  }
  // No-op
  if (newStaffId === _rsBooking.staffId && newDate === _rsBooking.date && newTime === _rsBooking.time) {
    closeRescheduleModal();
    return;
  }
  btn.disabled = true;
  const orig = btn.textContent;
  btn.textContent = lang() === 'el' ? 'Αποθήκευση…' : 'Saving…';
  const r = await api('PATCH', `/staff/api/bookings/${encodeURIComponent(_rsBooking.id)}/reschedule`, {
    date: newDate, time: newTime, staffId: newStaffId,
  });
  btn.disabled = false;
  btn.textContent = orig;
  if (r.ok) {
    toast(lang() === 'el' ? 'Επαναπρογραμματίστηκε ✓' : 'Rescheduled ✓', 'ok');
    closeRescheduleModal();
    loadBookings();
  } else {
    if (err) {
      err.textContent = (r.data && r.data.error) || (lang() === 'el' ? 'Αποτυχία.' : 'Failed.');
      err.style.display = 'block';
    }
    // 409 = slot got booked while modal was open. Reload slots.
    if (r.status === 409) loadRescheduleSlots();
  }
}

export function initBookingsTab() {
  const prevBtn  = document.getElementById('prevDay');
  const nextBtn  = document.getElementById('nextDay');
  const todayBtn = document.getElementById('todayBtn');
  const vtList   = document.getElementById('vt_list');
  const vtCal    = document.getElementById('vt_cal');
  const vtMonth  = document.getElementById('vt_month');
  if (prevBtn  && !prevBtn._bound)  { prevBtn._bound  = true; prevBtn.addEventListener('click',  () => shiftDay(-1)); }
  if (nextBtn  && !nextBtn._bound)  { nextBtn._bound  = true; nextBtn.addEventListener('click',  () => shiftDay(1)); }
  if (todayBtn && !todayBtn._bound) { todayBtn._bound = true; todayBtn.addEventListener('click', () => { dayPick.value = todayIso(); loadBookings(); }); }
  if (dayPick  && !dayPick._bound)  { dayPick._bound  = true; dayPick.addEventListener('change', loadBookings); }
  if (vtList   && !vtList._bound)   { vtList._bound   = true; vtList.addEventListener('click',   () => { bkView = 'list';     localStorage.setItem('staff_bk_view_v1', bkView); applyViewToggleUI(); loadBookings(); }); }
  if (vtCal    && !vtCal._bound)    { vtCal._bound    = true; vtCal.addEventListener('click',    () => { bkView = 'calendar'; localStorage.setItem('staff_bk_view_v1', bkView); applyViewToggleUI(); loadBookings(); }); }
  if (vtMonth  && !vtMonth._bound)  { vtMonth._bound  = true; vtMonth.addEventListener('click',  () => { bkView = 'month';    localStorage.setItem('staff_bk_view_v1', bkView); applyViewToggleUI(); loadBookings(); }); }

  // ── Calendar-modal close wiring ────────────────────────────────────────
  // The "Done / Έγινε" button and the backdrop both close the modal.
  // Escape closes it too (global, idempotent).
  const closeBtn = document.getElementById('calModalClose');
  const modalBg  = document.getElementById('calModalBg');
  if (closeBtn && !closeBtn._bound) {
    closeBtn._bound = true;
    closeBtn.addEventListener('click', closeCalModal);
  }
  if (modalBg && !modalBg._bgBound) {
    modalBg._bgBound = true;
    modalBg.addEventListener('click', (e) => { if (e.target === modalBg) closeCalModal(); });
  }
  if (!window._calModalEscBound) {
    window._calModalEscBound = true;
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const bg = document.getElementById('calModalBg');
      if (bg && bg.classList.contains('on')) { closeCalModal(); return; }
      const rsBg = document.getElementById('rsModalBg');
      if (rsBg && rsBg.classList.contains('on')) { closeRescheduleModal(); }
    });
  }

  // ── Reschedule button (inside cal modal) opens the sub-modal ──────────
  const rsModalBtn = document.getElementById('calModalReschedule');
  if (rsModalBtn && !rsModalBtn._bound) {
    rsModalBtn._bound = true;
    rsModalBtn.addEventListener('click', () => {
      if (_currentModalBooking) openRescheduleModal(_currentModalBooking);
    });
  }

  // ── Reschedule sub-modal: Cancel, Confirm, backdrop ───────────────────
  const rsCancel  = document.getElementById('rsCancel');
  const rsConfirm = document.getElementById('rsConfirm');
  const rsBg      = document.getElementById('rsModalBg');
  if (rsCancel && !rsCancel._bound) {
    rsCancel._bound = true;
    rsCancel.addEventListener('click', closeRescheduleModal);
  }
  if (rsConfirm && !rsConfirm._bound) {
    rsConfirm._bound = true;
    rsConfirm.addEventListener('click', confirmReschedule);
  }
  if (rsBg && !rsBg._bgBound) {
    rsBg._bgBound = true;
    rsBg.addEventListener('click', (e) => { if (e.target === rsBg) closeRescheduleModal(); });
  }

  applyViewToggleUI();
  loadBookings();
}

export function closeCalModal() {
  const bg = document.getElementById('calModalBg');
  if (bg) bg.classList.remove('on');
  if (_calRelease) { _calRelease(); _calRelease = null; }
}

export function shiftDay(delta) {
  let d = new Date((dayPick.value || todayIso()) + 'T12:00');
  if (bkView === 'month')         d.setMonth(d.getMonth() + delta);
  else if (bkView === 'calendar') d.setDate(d.getDate() + delta * 7);
  else                            d.setDate(d.getDate() + delta);
  dayPick.value = d.toISOString().split('T')[0];
  loadBookings();
}
