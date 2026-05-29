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
  document.getElementById('cfg_app_url').value = c.appUrl || '';
  document.getElementById('cfg_open').value  = c.workingHours?.start || '09:00';
  document.getElementById('cfg_close').value = c.workingHours?.end   || '19:00';
  document.getElementById('cfg_slot').value  = c.slotDuration || 30;
  document.getElementById('cfg_lat').value   = c.lat != null ? c.lat : '';
  document.getElementById('cfg_lng').value   = c.lng != null ? c.lng : '';
  renderDays(c.workingDays || [1,2,3,4,5,6]);
  updateGeoStatus(c);

  // Branding (Layer 1). Each field is { en, el } or null. Default to '' so
  // empty placeholders show through and the admin can see what to type.
  loadBilingual('cfg_brand_eyebrow',    c.eyebrow);
  loadBilingual('cfg_brand_hero',       c.heroHeadline);
  loadBilingual('cfg_brand_tagline',    c.tagline);
  loadBilingual('cfg_brand_cta_label',  c.ctaLabel);
  loadBilingual('cfg_brand_cta_button', c.ctaButton);
  loadBilingual('cfg_brand_cta_meta',   c.ctaMeta);
  loadBilingual('cfg_brand_og',         c.ogDescription);

  // Layer 2: logo URL + brand colour.
  document.getElementById('cfg_brand_logo').value  = c.logoUrl     || '';
  document.getElementById('cfg_brand_color').value = c.brandColor  || '';
  document.getElementById('cfg_accent_color').value = c.accentColor || '';
  if (c.brandColor)  document.getElementById('cfg_brand_color_picker').value  = c.brandColor;
  if (c.accentColor) document.getElementById('cfg_accent_color_picker').value = c.accentColor;
  refreshLogoPreview();
  bindBrandColorControls();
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

// Branding helpers — each pair of inputs id_en / id_el maps to a { en, el }
// blob on the server. loadBilingual fills them on form open; readBilingual
// builds the payload on save. Returns null when both are empty so the server
// stores null (= "use default") instead of { en: '', el: '' }.
function loadBilingual(idBase, val) {
  const en = document.getElementById(idBase + '_en');
  const el = document.getElementById(idBase + '_el');
  if (en) en.value = val?.en || '';
  if (el) el.value = val?.el || '';
}

function readBilingual(idBase) {
  const en = (document.getElementById(idBase + '_en')?.value || '').trim();
  const el = (document.getElementById(idBase + '_el')?.value || '').trim();
  if (!en && !el) return null;
  return { en, el };
}

// ── Layer 2: visual branding controls ────────────────────────────────────
// Live logo preview, with sensible UX: only shows when the URL parses AND
// the image actually loads. Broken URLs / 404s hide the preview rather
// than show a sad broken-image icon. The "Remove" button clears the field
// (the save handler treats empty as "no logo").
function refreshLogoPreview() {
  const url    = (document.getElementById('cfg_brand_logo').value || '').trim();
  const box    = document.getElementById('cfg_logo_preview');
  const imgEl  = document.getElementById('cfg_logo_img');
  if (!url) { box.style.display = 'none'; return; }
  // Only show preview for http(s):// — matches the server-side validation.
  let parsed;
  try { parsed = new URL(url); } catch { box.style.display = 'none'; return; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    box.style.display = 'none'; return;
  }
  imgEl.onload  = () => { box.style.display = 'block'; };
  imgEl.onerror = () => { box.style.display = 'none'; };
  imgEl.src = url;
}

// Shared helper — both Primary and Accent colour pickers use the same
// two-input pattern (native colour picker + text hex + Reset).
function bindColorPair(textId, pickerId, clearId, resetHex) {
  const text = document.getElementById(textId);
  if (!text || text._bound) return;
  text._bound = true;
  const picker = document.getElementById(pickerId);
  const clear  = document.getElementById(clearId);
  picker.addEventListener('input', () => { text.value = picker.value; });
  text.addEventListener('input', () => {
    const v = text.value.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(v)) picker.value = v;
  });
  clear.addEventListener('click', () => {
    text.value = '';
    picker.value = resetHex;
  });
}

function bindBrandColorControls() {
  bindColorPair('cfg_brand_color',  'cfg_brand_color_picker',  'cfg_brand_color_clear',  '#2D8F8F');
  bindColorPair('cfg_accent_color', 'cfg_accent_color_picker', 'cfg_accent_color_clear', '#7CD4D4');

  // Logo preview + remove.
  const logoInput  = document.getElementById('cfg_brand_logo');
  const logoRemove = document.getElementById('cfg_logo_remove');
  if (logoInput && !logoInput._bound) {
    logoInput._bound = true;
    logoInput.addEventListener('input', refreshLogoPreview);
    logoRemove.addEventListener('click', () => {
      logoInput.value = '';
      refreshLogoPreview();
    });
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
    appUrl:       document.getElementById('cfg_app_url').value.trim() || null,
    workingHours: { start: document.getElementById('cfg_open').value, end: document.getElementById('cfg_close').value },
    workingDays:  days.sort(),
    slotDuration: parseInt(document.getElementById('cfg_slot').value) || 30,
    // Branding (Layer 1). Each may be null = "use page default".
    eyebrow:       readBilingual('cfg_brand_eyebrow'),
    heroHeadline:  readBilingual('cfg_brand_hero'),
    tagline:       readBilingual('cfg_brand_tagline'),
    ctaLabel:      readBilingual('cfg_brand_cta_label'),
    ctaButton:     readBilingual('cfg_brand_cta_button'),
    ctaMeta:       readBilingual('cfg_brand_cta_meta'),
    ogDescription: readBilingual('cfg_brand_og'),
    // Layer 2: visual branding.
    logoUrl:     document.getElementById('cfg_brand_logo').value.trim()   || null,
    brandColor:  document.getElementById('cfg_brand_color').value.trim()  || null,
    accentColor: document.getElementById('cfg_accent_color').value.trim() || null,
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
    <div class="card" style="padding:0.7rem;margin-bottom:0.5rem" data-loc-card="${i}">
      <div class="field"><label>Name</label><input type="text" value="${escapeAttr(l.name || '')}" data-li="${i}" data-f="name" class="loc-inp"></div>
      <div class="field"><label>Address</label><input type="text" value="${escapeAttr(l.address || '')}" data-li="${i}" data-f="address" class="loc-inp"></div>
      <div class="field"><label>Phone</label><input type="text" value="${escapeAttr(l.phone || '')}" data-li="${i}" data-f="phone" class="loc-inp"></div>
      <div style="display:flex;gap:0.5rem;align-items:flex-end">
        <div class="field" style="flex:1;margin-bottom:0">
          <label style="font-size:0.7rem">Latitude</label>
          <input type="number" step="0.000001" value="${l.lat != null ? l.lat : ''}" data-li="${i}" data-f="lat" class="loc-inp" placeholder="37.97781">
        </div>
        <div class="field" style="flex:1;margin-bottom:0">
          <label style="font-size:0.7rem">Longitude</label>
          <input type="number" step="0.000001" value="${l.lng != null ? l.lng : ''}" data-li="${i}" data-f="lng" class="loc-inp" placeholder="23.72486">
        </div>
      </div>
      <p class="muted" data-loc-geo-status="${i}" style="font-size:0.72rem;margin:0.4rem 0 0;display:${(l.lat != null && l.lng != null) ? 'block' : 'none'}">
        ${(l.lat != null && l.lng != null) ? `📍 ${Number(l.lat).toFixed(5)}, ${Number(l.lng).toFixed(5)}` : ''}
      </p>
      <div style="display:flex;gap:0.4rem;margin-top:0.6rem;flex-wrap:wrap;align-items:center">
        <button class="btn btn-ghost btn-sm loc-geo" data-li="${i}" style="padding:0.35rem 0.7rem;font-size:0.72rem;width:auto">
          ${lang() === 'el' ? 'Εύρεση συντεταγμένων' : 'Look up coordinates'}
        </button>
        <span class="muted" data-loc-geo-msg="${i}" style="font-size:0.72rem;display:none"></span>
        <button class="btn-link loc-rm" data-li="${i}" style="color:var(--er);font-size:0.8rem;margin-left:auto">${lang() === 'el' ? 'Αφαίρεση' : 'Remove'}</button>
      </div>
    </div>
  `).join('');
  // Input handlers — update state in place. For lat/lng we coerce to Number
  // (empty string → null) so the payload sent to the server matches what
  // saveLocations expects.
  box.querySelectorAll('.loc-inp').forEach(inp => {
    inp.addEventListener('input', function() {
      const idx = parseInt(this.getAttribute('data-li'));
      const f   = this.getAttribute('data-f');
      if (!state.LOCATIONS[idx]) return;
      if (f === 'lat' || f === 'lng') {
        const v = this.value.trim();
        state.LOCATIONS[idx][f] = (v === '' || isNaN(parseFloat(v))) ? null : parseFloat(v);
        // Update the live "📍 lat, lng" status row in place.
        const status = box.querySelector(`[data-loc-geo-status="${idx}"]`);
        const L = state.LOCATIONS[idx];
        if (status) {
          if (L.lat != null && L.lng != null) {
            status.textContent = `📍 ${Number(L.lat).toFixed(5)}, ${Number(L.lng).toFixed(5)}`;
            status.style.display = 'block';
          } else {
            status.style.display = 'none';
          }
        }
      } else {
        state.LOCATIONS[idx][f] = this.value;
      }
    });
  });
  // "Look up coordinates" — geocodes the address via the server-side
  // /staff/api/geocode proxy. The proxy hits Nominatim with proper UA +
  // rate limiting, which keeps the page's strict CSP (connect-src 'self')
  // intact while still using OSM's free geocoder.
  box.querySelectorAll('.loc-geo').forEach(btn => {
    btn.addEventListener('click', async () => {
      const idx = parseInt(btn.getAttribute('data-li'));
      const L = state.LOCATIONS[idx];
      if (!L) return;
      const addr = (L.address || '').trim();
      const msgEl = box.querySelector(`[data-loc-geo-msg="${idx}"]`);
      if (!addr) {
        if (msgEl) { msgEl.style.display='inline'; msgEl.style.color='var(--er)'; msgEl.textContent = (lang() === 'el' ? 'Δώστε διεύθυνση πρώτα.' : 'Enter an address first.'); }
        return;
      }
      btn.disabled = true;
      const orig = btn.textContent;
      btn.textContent = (lang() === 'el' ? 'Αναζήτηση…' : 'Looking up…');
      if (msgEl) { msgEl.style.display = 'none'; }
      const r = await api('GET', '/staff/api/geocode?q=' + encodeURIComponent(addr));
      btn.disabled = false;
      btn.textContent = orig;
      if (!r.ok) {
        if (msgEl) {
          msgEl.style.display='inline'; msgEl.style.color='var(--er)';
          msgEl.textContent = (lang() === 'el' ? 'Αποτυχία.' : 'Lookup failed.');
        }
        console.error('Geocode proxy failed:', r.data);
        return;
      }
      if (!r.data || !r.data.found) {
        if (msgEl) {
          msgEl.style.display='inline'; msgEl.style.color='var(--er)';
          msgEl.textContent = (lang() === 'el' ? 'Δεν βρέθηκε.' : 'No match.');
        }
        return;
      }
      const lat = r.data.lat, lng = r.data.lng;
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
      state.LOCATIONS[idx].lat = lat;
      state.LOCATIONS[idx].lng = lng;
      // Update the visible inputs + status line without a full re-render
      // (so the user doesn't lose focus on whatever they were editing).
      const card = box.querySelector(`[data-loc-card="${idx}"]`);
      if (card) {
        const latInp = card.querySelector(`.loc-inp[data-f="lat"]`);
        const lngInp = card.querySelector(`.loc-inp[data-f="lng"]`);
        if (latInp) latInp.value = lat;
        if (lngInp) lngInp.value = lng;
        const status = card.querySelector(`[data-loc-geo-status]`);
        if (status) {
          status.textContent = `📍 ${lat.toFixed(5)}, ${lng.toFixed(5)}`;
          status.style.display = 'block';
        }
      }
      if (msgEl) {
        msgEl.style.display='inline'; msgEl.style.color='var(--ok)';
        msgEl.textContent = (lang() === 'el' ? 'Βρέθηκε ✓ (αποθηκεύστε για να ισχύσει)' : 'Found ✓ (save to apply)');
      }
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
      state.LOCATIONS.push({ id: 'new_' + Date.now(), name: '', address: '', phone: '', lat: null, lng: null });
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
