// customers.js — customer list pane (admin).
import { lang, api, escapeHtml, escapeAttr } from './core.js';

export async function loadCustomers() {
  const box = document.getElementById('custList');
  box.innerHTML = '<div class="spinner"></div>';
  const r = await api('GET', '/staff/api/customers');
  if (r.status === 401) { location.href = '/staff/login'; return; }
  if (!r.ok) {
    box.innerHTML = `<p class="muted" style="color:var(--er)">${r.data?.error || 'Failed to load.'}</p>`;
    return;
  }
  const list = r.data || [];
  if (!list.length) {
    box.innerHTML = `<p class="muted">${lang() === 'el' ? 'Δεν υπάρχουν πελάτες ακόμα.' : 'No customers yet.'}</p>`;
    return;
  }
  box.innerHTML = list.map(c => {
    const phoneHtml = c.phone
      ? `<div class="card-sub" style="margin-top:2px"><a href="tel:${escapeAttr(c.phone)}" style="color:var(--purple)">${escapeHtml(c.phone)}</a></div>`
      : '';
    return `<div class="card"><div class="card-row"><div>
      <div class="card-title">${escapeHtml(c.name)}</div>
      <div class="card-sub">${escapeHtml(c.email)}</div>${phoneHtml}</div>
      <div style="text-align:right">
        <div class="card-price" style="font-size:1.2rem">${c.count}</div>
        <div class="card-sub">${lang() === 'el' ? 'τελευταίο' : 'last'} ${c.last}</div>
      </div>
    </div></div>`;
  }).join('');
}
