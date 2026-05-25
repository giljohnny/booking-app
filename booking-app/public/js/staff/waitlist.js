// waitlist.js — draggable waitlist, book, remove.
import { lang, api, toast, escapeHtml, escapeAttr } from './core.js';
import { openManualBookingFor } from './manual.js';

let _waitlistItems = [];
let _waitlistDirty = false;

export async function loadWaitlistView() {
  const box = document.getElementById('waitlistBox');
  box.innerHTML = '<div class="spinner"></div>';
  const r = await api('GET', '/staff/api/waitlist');
  if (!r.ok) { box.innerHTML = '<p class="muted" style="color:var(--er)">Failed to load.</p>'; return; }
  _waitlistItems = r.data || [];
  _waitlistDirty = false;
  renderWaitlist();
}

function renderWaitlist() {
  const box = document.getElementById('waitlistBox');
  if (!_waitlistItems.length) {
    box.innerHTML = `<p class="muted">${lang() === 'el' ? 'Κανένας στη λίστα.' : 'No one on the waitlist.'}</p>`;
    return;
  }
  const saveLbl  = lang() === 'el' ? 'Αποθήκευση σειράς' : 'Save order';
  const bookLbl  = lang() === 'el' ? 'Κράτηση'           : 'Book';
  const rmLbl    = lang() === 'el' ? 'Αφαίρεση'          : 'Remove';
  const dragHint = lang() === 'el' ? 'Σύρετε για αναδιάταξη' : 'Drag rows to reorder';
  const head = `<div class="wl-head">
    <span class="muted" style="font-size:0.8rem">${dragHint}</span>
    <button class="btn btn-sm" id="wlSaveOrderBtn" style="width:auto"${_waitlistDirty ? '' : ' disabled'}>${saveLbl}</button>
  </div>`;
  const rows = _waitlistItems.map((w, i) => {
    const displayName = w.userName || w.userEmail || '?';
    const phoneHtml = w.userPhone ? ` · <a href="tel:${escapeAttr(w.userPhone)}" style="color:var(--purple)">${escapeHtml(w.userPhone)}</a>` : '';
    return `<div class="wl-row" draggable="true" data-idx="${i}">
      <div class="wl-handle">≡</div>
      <div class="wl-pos">${i+1}</div>
      <div class="wl-info">
        <div class="wl-name">${escapeHtml(displayName)}${phoneHtml}</div>
        <div class="wl-meta">${escapeHtml(w.staffName || '')} · ${escapeHtml(w.serviceName || '')}</div>
        <div class="wl-meta">${escapeHtml(w.date || '')} · ${escapeHtml(w.time || '')}</div>
      </div>
      <div class="wl-actions">
        <button class="btn btn-sm"           data-act="book"   data-i="${i}" style="width:auto">${bookLbl}</button>
        <button class="btn btn-sm btn-ghost" data-act="remove" data-i="${i}" style="width:auto;color:var(--er)">${rmLbl}</button>
      </div>
    </div>`;
  }).join('');
  box.innerHTML = head + `<div id="wlList">${rows}</div>`;

  const saveBtn = document.getElementById('wlSaveOrderBtn');
  saveBtn.addEventListener('click', async () => {
    saveBtn.disabled    = true;
    saveBtn.textContent = lang() === 'el' ? 'Αποθήκευση…' : 'Saving…';
    const r = await api('PUT', '/staff/api/waitlist/order',
      _waitlistItems.map((w, i) => ({ id: w.id, position: i })));
    if (r.ok) {
      _waitlistDirty      = false;
      toast(lang() === 'el' ? 'Σειρά αποθηκεύτηκε' : 'Order saved', 'ok');
      saveBtn.textContent = saveLbl;
      saveBtn.disabled    = true;
    } else {
      toast(r.data?.error || 'Failed', 'err');
      saveBtn.textContent = saveLbl;
      saveBtn.disabled    = false;
    }
  });

  box.querySelectorAll('.wl-actions button').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const i = parseInt(btn.getAttribute('data-i'), 10);
      const w = _waitlistItems[i];
      if (!w) return;
      if (btn.getAttribute('data-act') === 'book') {
        openManualBookingFor({
          date: w.date, time: w.time, staffId: w.staffId, serviceId: w.serviceId,
          customerName: w.userName, customerEmail: w.userEmail, customerPhone: w.userPhone,
        });
      } else {
        if (!confirm(lang() === 'el' ? 'Αφαίρεση από τη λίστα;' : 'Remove from waitlist?')) return;
        const r = await api('DELETE', `/staff/api/waitlist/${encodeURIComponent(w.id)}`);
        if (r.ok) {
          _waitlistItems.splice(i, 1);
          renderWaitlist();
          toast(lang() === 'el' ? 'Αφαιρέθηκε' : 'Removed', 'ok');
        } else {
          toast(r.data?.error || 'Failed', 'err');
        }
      }
    });
  });

  // Drag-and-drop reordering.
  let draggingIdx = null;
  box.querySelectorAll('.wl-row').forEach(row => {
    row.addEventListener('dragstart', (e) => {
      draggingIdx = parseInt(row.getAttribute('data-idx'), 10);
      row.classList.add('wl-dragging');
      try { e.dataTransfer.setData('text/plain', draggingIdx); } catch(_) {}
    });
    row.addEventListener('dragend',   () => row.classList.remove('wl-dragging'));
    row.addEventListener('dragover',  (e) => { e.preventDefault(); row.classList.add('wl-over'); });
    row.addEventListener('dragleave', () => row.classList.remove('wl-over'));
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      row.classList.remove('wl-over');
      const toIdx = parseInt(row.getAttribute('data-idx'), 10);
      if (draggingIdx == null || draggingIdx === toIdx) return;
      const moved = _waitlistItems.splice(draggingIdx, 1)[0];
      _waitlistItems.splice(toIdx, 0, moved);
      _waitlistDirty = true;
      draggingIdx = null;
      renderWaitlist();
    });
  });
}
