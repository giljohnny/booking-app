// services.js — CRUD for services. Uses state.SVCS as the single source of
// truth so the Staff Management tab always sees fresh data.
import { state, lang, api, toast, escapeHtml, escapeAttr } from './core.js';

export async function loadServices() {
  const box = document.getElementById('svcList');
  box.innerHTML = '<div class="spinner"></div>';
  const r = await api('GET', '/staff/api/services');
  if (r.status === 401) { location.href = '/staff/login'; return; }
  if (!r.ok) {
    box.innerHTML = `<p class="muted" style="color:var(--er)">${r.data?.error || 'Failed to load.'}</p>`;
    return;
  }
  state.SVCS = r.data || [];
  renderSvcs();
}

function renderSvcs() {
  const box = document.getElementById('svcList');
  box.innerHTML = state.SVCS.map((s, idx) => `
    <div class="svc-row" data-i="${idx}">
      <input data-f="name_en"  value="${escapeAttr(s.name_en || '')}" placeholder="Name (EN)">
      <input data-f="name_el"  value="${escapeAttr(s.name_el || '')}" placeholder="Όνομα (EL)">
      <input data-f="duration" type="number" min="5"  max="300" step="5" value="${s.duration || 30}" placeholder="min">
      <input data-f="price"    type="number" min="0"  step="1"           value="${s.price || 0}"     placeholder="€">
      <button class="btn-sm btn btn-ghost del-svc" style="color:var(--er);border-color:rgba(192,0,10,0.3)">✕</button>
    </div>
  `).join('');
  box.querySelectorAll('input').forEach(inp => {
    inp.addEventListener('input', function() {
      const row = this.closest('.svc-row');
      const idx = parseInt(row.getAttribute('data-i'));
      const f   = this.getAttribute('data-f');
      state.SVCS[idx][f] = (f === 'duration' || f === 'price') ? Number(this.value) : this.value;
    });
  });
  box.querySelectorAll('.del-svc').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.closest('.svc-row').getAttribute('data-i'));
      state.SVCS.splice(idx, 1);
      renderSvcs();
    });
  });
  // Add service button.
  const addBtn = document.getElementById('addSvcBtn');
  if (addBtn && !addBtn._bound) {
    addBtn._bound = true;
    addBtn.addEventListener('click', () => {
      state.SVCS.push({ id: 'new_' + Date.now(), name_en: '', name_el: '', duration: 30, price: 0 });
      renderSvcs();
    });
  }
  // Save button.
  const saveBtn = document.getElementById('saveSvcBtn');
  if (saveBtn && !saveBtn._bound) {
    saveBtn._bound = true;
    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      const r = await api('PUT', '/staff/api/services', state.SVCS);
      saveBtn.disabled = false;
      if (r.ok) { toast(lang() === 'el' ? 'Αποθηκεύτηκε' : 'Saved', 'ok'); loadServices(); }
      else      { toast(r.data.error || 'Failed', 'err'); }
    });
  }
}
