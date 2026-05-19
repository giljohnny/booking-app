// settings.js — shop config + locations management.
// LOCATIONS are stored on state.LOCATIONS so the staff-management pane sees them.
import { state, lang, api, toast, escapeHtml, escapeAttr } from './core.js';

export async function loadSettings() {
  await loadLocations();
  const r = await api('GET', '/staff/api/config');
  if (r.status === 401) { location.href = '/staff/login'; return; }
  if (!r.ok) { toast(r.data?.error || 'Failed to load config.', 'err'); return; }
  const c = r.data || {};
  document.getElementById('cfg_name').value  = c.businessName || '';
  document.getElementById('cfg_addr').value  = c.address || '';
  document.getElementById('cfg_phone').value = c.phone || '';
  document.getElementById('cfg_open').value  = c.workingHours?.start || '09:00';
  document.getElementById('cfg_close').value = c.workingHours?.end   || '19:00';
  document.getElementById('cfg_slot').value  = c.slotDuration || 30;
  document.getElementById('cfg_lat').value   = c.lat != null ? c.lat : '';
  document.getElementById('cfg_lng').value   = c.lng != null ? c.lng : '';
  renderDays(c.workingDays || [1,2,3,4,5,6]);
  updateGeoStatus(c);
  // Bind save button (idempotent).
  const saveBtn = document.getElementById('saveCfgBtn');
  if (saveBtn && !saveBtn._bound) {
    saveBtn._bound = true;
    saveBtn.addEventListener('click', saveConfig);
  }
}

function renderDays(active) {
  const names = lang() === 'el'
    ? ['Δευ','Τρι','Τετ','Πεμ','Παρ','Σαβ','Κυρ']
    : ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
  const box = document.getElementById('cfg_days');
  box.innerHTML = '';
  for (let i = 1; i <= 7; i++) {
    const chip = document.createElement('span');
    chip.className = 'checkchip' + (active.includes(i) ? ' on' : '');
    chip.setAttribute('data-d', i);
    chip.textContent = names[i-1];
    chip.addEventListener('click', () => chip.classList.toggle('on'));
    box.appendChild(chip);
  }
}

function updateGeoStatus(c) {
  const el = document.getElementById('cfg_geo_status');
  if (!c.address) { el.style.display = 'none'; return; }
  el.style.display = 'block';
  if (c.lat != null && c.lng != null) {
    el.style.color = 'var(--ok)';
    el.textContent = `${lang() === 'el' ? '✓ Χάρτης έτοιμος' : '✓ Map ready'} (${Number(c.lat).toFixed(4)}, ${Number(c.lng).toFixed(4)})`;
  } else {
    el.style.color = 'var(--er)';
    el.textContent = lang() === 'el'
      ? '⚠ Δεν εντοπίστηκε η διεύθυνση — προσθέστε χειροκίνητα συντεταγμένες.'
      : '⚠ Could not locate this address — set coordinates manually.';
  }
}

async function saveConfig() {
  const btn = document.getElementById('saveCfgBtn');
  btn.disabled = true;
  const days = [];
  document.querySelectorAll('#cfg_days .checkchip.on').forEach(chip => {
    days.push(parseInt(chip.getAttribute('data-d')));
  });
  const payload = {
    businessName: document.getElementById('cfg_name').value.trim(),
    address:      document.getElementById('cfg_addr').value.trim(),
    phone:        document.getElementById('cfg_phone').value.trim(),
    workingHours: { start: document.getElementById('cfg_open').value, end: document.getElementById('cfg_close').value },
    workingDays:  days.sort(),
    slotDuration: parseInt(document.getElementById('cfg_slot').value) || 30,
  };
  const latRaw = document.getElementById('cfg_lat').value.trim();
  const lngRaw = document.getElementById('cfg_lng').value.trim();
  if (latRaw !== '' && lngRaw !== '' && !isNaN(parseFloat(latRaw)) && !isNaN(parseFloat(lngRaw))) {
    payload.lat = parseFloat(latRaw);
    payload.lng = parseFloat(lngRaw);
  }
  const r = await api('PUT', '/staff/api/config', payload);
  btn.disabled = false;
  if (r.ok) {
    toast(lang() === 'el' ? 'Αποθηκεύτηκε' : 'Saved', 'ok');
    if (r.data.lat != null) document.getElementById('cfg_lat').value = r.data.lat;
    if (r.data.lng != null) document.getElementById('cfg_lng').value = r.data.lng;
    updateGeoStatus({ address: payload.address, lat: r.data?.lat, lng: r.data?.lng });
  } else {
    toast(r.data.error || 'Failed', 'err');
  }
}

async function loadLocations() {
  const r = await api('GET', '/staff/api/locations');
  state.LOCATIONS = (r.ok && Array.isArray(r.data)) ? r.data : [];
  renderLocations();
  bindLocationButtons();
}

// Module-scoped so it can be called from event handlers — no more inline
// onclick="renderLocations()" hack (which broke because module functions
// aren't on window).
function renderLocations() {
  const box = document.getElementById('locList');
  if (!box) return;
  if (!state.LOCATIONS.length) {
    box.innerHTML = `<p class="muted" style="font-size:0.85rem">${lang() === 'el' ? 'Δεν υπάρχουν τοποθεσίες.' : 'No locations added yet.'}</p>`;
    return;
  }
  box.innerHTML = state.LOCATIONS.map((l, i) => `
    <div class="card" style="padding:0.7rem;margin-bottom:0.5rem">
      <div class="field"><label>Name</label><input type="text" value="${escapeAttr(l.name || '')}" data-li="${i}" data-f="name" class="loc-inp"></div>
      <div class="field"><label>Address</label><input type="text" value="${escapeAttr(l.address || '')}" data-li="${i}" data-f="address" class="loc-inp"></div>
      <div class="field"><label>Phone</label><input type="text" value="${escapeAttr(l.phone || '')}" data-li="${i}" data-f="phone" class="loc-inp"></div>
      <button class="btn-link loc-rm" data-li="${i}" style="color:var(--er);font-size:0.8rem">${lang() === 'el' ? 'Αφαίρεση' : 'Remove'}</button>
    </div>
  `).join('');
  // Input handlers — update state in place.
  box.querySelectorAll('.loc-inp').forEach(inp => {
    inp.addEventListener('input', function() {
      const idx = parseInt(this.getAttribute('data-li'));
      const f   = this.getAttribute('data-f');
      if (state.LOCATIONS[idx]) state.LOCATIONS[idx][f] = this.value;
    });
  });
  // Remove handlers — replace the broken inline onclick.
  box.querySelectorAll('.loc-rm').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.getAttribute('data-li'));
      state.LOCATIONS.splice(idx, 1);
      renderLocations();
    });
  });
}

function bindLocationButtons() {
  const addBtn = document.getElementById('addLocBtn');
  if (addBtn && !addBtn._bound) {
    addBtn._bound = true;
    addBtn.addEventListener('click', () => {
      state.LOCATIONS.push({ id: 'new_' + Date.now(), name: '', address: '', phone: '' });
      renderLocations();
    });
  }
  const saveLocBtn = document.getElementById('saveLocBtn');
  if (saveLocBtn && !saveLocBtn._bound) {
    saveLocBtn._bound = true;
    saveLocBtn.addEventListener('click', async () => {
      saveLocBtn.disabled = true;
      const r = await api('PUT', '/staff/api/locations', state.LOCATIONS);
      saveLocBtn.disabled = false;
      if (r.ok) toast(lang() === 'el' ? 'Τοποθεσίες αποθηκεύτηκαν' : 'Locations saved', 'ok');
      else      toast(r.data.error || 'Failed', 'err');
    });
  }
}
