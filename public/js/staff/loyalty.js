// Staff loyalty admin module
import { api, escapeHtml, escapeAttr, toast, lang, isPlaceholderEmail } from './core.js';

const TIER_KEYS   = ['bronze', 'silver', 'gold', 'vip'];
const TIER_NAMES  = ['Bronze', 'Silver', 'Gold', 'VIP'];
const TIER_COLORS = ['#cd7f32', '#a8a9ad', '#ffd700', '#8b5cf6'];
const REWARD_TYPES = ['percent_discount', 'fixed_amount', 'free_service'];

const TABS = ['redeem', 'settings', 'tiers', 'catalog', 'customers', 'history'];

let _cfg = null;
let _rewards = [];
let _customers = [];
let _initialized = false;

// Redeem scanner state — kept outside the tab init so the camera survives
// tab switches and we can always stop() cleanly.
const scanner = {
  active: false,
  stream: null,
  video: null,
  canvas: null,
  ctx: null,
  rafId: null,
  lastCode: null,
  lastCodeAt: 0,
  recent: [], // [{code, customer, ok, msg, at}]
};

export function initLoyaltyPane() {
  if (_initialized) { refreshCustomers(); return; }
  _initialized = true;

  // Wire inner tabs
  document.getElementById('loyaltyTabs').addEventListener('click', e => {
    const btn = e.target.closest('[data-ltab]');
    if (!btn) return;
    const tab = btn.dataset.ltab;
    document.querySelectorAll('#loyaltyTabs [data-ltab]').forEach(b => b.classList.remove('on'));
    btn.classList.add('on');
    TABS.forEach(t => {
      const el = document.getElementById('ltab-' + t);
      if (el) el.style.display = t === tab ? '' : 'none';
    });
    if (tab === 'catalog') renderCatalog();
    if (tab === 'customers') refreshCustomers();
    if (tab === 'history') loadHistory();
    // Stop camera if user leaves the Redeem tab — it draws power and
    // shows a permission indicator. Restart only on explicit user gesture.
    if (tab !== 'redeem') stopScanner();
  });

  // Settings save
  document.getElementById('ly_cfgSave').addEventListener('click', saveConfig);

  // Tiers save
  document.getElementById('ly_tierSave').addEventListener('click', saveTiers);

  // Catalog add row
  document.getElementById('ly_addReward').addEventListener('click', () => {
    _rewards.push({ id: 'new_' + Date.now(), name: '', type: 'percent_discount', value: 0, pointsCost: 0, minTier: null, active: true });
    renderCatalog();
  });

  // Catalog save
  document.getElementById('ly_catSave').addEventListener('click', saveCatalog);

  // Customer search — debounce so a fast typist doesn't rebuild the table
  // on every keystroke (the table can be a few hundred rows on busy shops).
  let _custSearchTimer;
  document.getElementById('ly_custSearch').addEventListener('input', () => {
    clearTimeout(_custSearchTimer);
    _custSearchTimer = setTimeout(renderCustomers, 80);
  });

  // ── Redeem panel wiring ─────────────────────────────────────────
  initRedeemPanel();

  loadConfig();
}

async function loadConfig() {
  const r = await api('GET', '/staff/api/loyalty/config');
  if (!r.ok) return;
  _cfg = r.data;
  applyConfigToForm(_cfg);
  renderTierRows(_cfg.tierThresholds || {});

  const rr = await api('GET', '/staff/api/loyalty/rewards');
  if (rr.ok) {
    _rewards = Array.isArray(rr.data) ? rr.data : [];
  } else {
    console.error('Failed to load loyalty rewards', rr);
    toast((rr.data && rr.data.error) || 'Failed to load rewards', 'err');
  }
}

function applyConfigToForm(c) {
  const f = (id, val) => { const el = document.getElementById(id); if (el) el.value = val ?? ''; };
  const cb = (id, val) => { const el = document.getElementById(id); if (el) el.checked = !!val; };
  cb('ly_enabled', c.enabled);
  f('ly_pointsName', c.pointsName);
  f('ly_expPerBooking', c.expPerBooking);
  f('ly_pointsPerBooking', c.pointsPerBooking);
  f('ly_expPerFiveStar', c.expPerFiveStar);
  f('ly_pointsPerFiveStar', c.pointsPerFiveStar);
  f('ly_expPerEuro', c.expPerEuro);
  f('ly_pointsPerEuro', c.pointsPerEuro);
  f('ly_cancelPenalty', c.pointsCancelPenalty);
}

async function saveConfig() {
  const g = id => document.getElementById(id);
  const cfg = {
    enabled:              g('ly_enabled').checked,
    pointsName:           g('ly_pointsName').value.trim() || 'GT Points',
    expPerBooking:        Number(g('ly_expPerBooking').value) || 0,
    pointsPerBooking:     Number(g('ly_pointsPerBooking').value) || 0,
    expPerFiveStar:       Number(g('ly_expPerFiveStar').value) || 0,
    pointsPerFiveStar:    Number(g('ly_pointsPerFiveStar').value) || 0,
    expPerEuro:           Number(g('ly_expPerEuro').value) || 0,
    pointsPerEuro:        Number(g('ly_pointsPerEuro').value) || 0,
    pointsCancelPenalty:  Number(g('ly_cancelPenalty').value) || 0,
  };
  if (_cfg) cfg.tierThresholds = _cfg.tierThresholds;
  const r = await api('PUT', '/staff/api/loyalty/config', cfg);
  const msg = document.getElementById('ly_cfgMsg');
  if (r.ok) {
    _cfg = { ..._cfg, ...cfg };
    msg.textContent = lang() === 'el' ? 'Αποθηκεύτηκε ✓' : 'Saved ✓';
    msg.className = 'banner'; msg.style.display = 'flex';
    setTimeout(() => { msg.style.display = 'none'; }, 2000);
  } else {
    msg.textContent = (r.data && r.data.error) || 'Error';
    msg.className = 'banner banner-err'; msg.style.display = 'flex';
  }
}

function renderTierRows(thresholds) {
  const container = document.getElementById('tierRows');
  container.innerHTML = TIER_KEYS.map((key, i) => {
    const color = TIER_COLORS[i];
    const val   = thresholds[key] ?? (i === 0 ? 0 : '');
    return `<div style="display:flex;align-items:center;gap:0.8rem;margin-bottom:0.7rem">
      <span style="width:12px;height:12px;border-radius:50%;background:${color};flex-shrink:0"></span>
      <span style="width:4.5rem;font-weight:600;font-family:var(--mono)">${TIER_NAMES[i]}</span>
      <div class="field" style="flex:1;margin:0">
        <input type="number" data-tier="${escapeAttr(key)}" value="${Number(val) || 0}" min="0" max="999999"
               style="width:100%" ${key === 'bronze' ? 'disabled' : ''}>
      </div>
      <span style="font-size:0.78rem;color:var(--mu)">EXP</span>
    </div>`;
  }).join('');
}

async function saveTiers() {
  const inputs = document.querySelectorAll('#tierRows input[data-tier]');
  const thresholds = {};
  inputs.forEach(inp => { thresholds[inp.dataset.tier] = Number(inp.value) || 0; });
  thresholds.bronze = 0; // always

  if (!_cfg) _cfg = {};
  _cfg.tierThresholds = thresholds;
  const r = await api('PUT', '/staff/api/loyalty/config', { ..._cfg, tierThresholds: thresholds });
  const msg = document.getElementById('ly_tierMsg');
  if (r.ok) {
    msg.textContent = lang() === 'el' ? 'Αποθηκεύτηκε ✓' : 'Saved ✓';
    msg.className = 'banner'; msg.style.display = 'flex';
    setTimeout(() => { msg.style.display = 'none'; }, 2000);
  } else {
    msg.textContent = (r.data && r.data.error) || 'Error';
    msg.className = 'banner banner-err'; msg.style.display = 'flex';
  }
}

function renderCatalog() {
  const container = document.getElementById('rewardCatalogList');
  const saveBtn   = document.getElementById('ly_catSave');
  if (!_rewards.length) {
    container.innerHTML = '<p class="muted" style="font-size:0.85rem">' + (lang() === 'el' ? 'Δεν υπάρχουν επαθλα.' : 'No rewards yet.') + '</p>';
    saveBtn.style.display = 'none';
    return;
  }
  saveBtn.style.display = '';
  container.innerHTML = _rewards.map((r, i) => {
    const tierOpts = [
      `<option value="">` + (lang() === 'el' ? 'Όλα τα επίπεδα' : 'All tiers') + `</option>`,
      ...TIER_KEYS.map((k, j) => `<option value="${k}" ${r.minTier === k ? 'selected' : ''}>${TIER_NAMES[j]}</option>`),
    ].join('');
    const typeOpts = REWARD_TYPES.map(t => `<option value="${t}" ${r.type === t ? 'selected' : ''}>${t.replace(/_/g,' ')}</option>`).join('');
    return `<div class="card" style="margin-bottom:0.6rem;padding:0.9rem" data-ridx="${i}">
      <div style="display:flex;gap:0.5rem;flex-wrap:wrap;margin-bottom:0.4rem">
        <input type="text" placeholder="Name" value="${escapeAttr(r.name)}" data-field="name" style="flex:2 1 140px">
        <select data-field="type" style="flex:1 1 120px">${typeOpts}</select>
        <input type="number" data-field="value" value="${r.value}" min="0" placeholder="Value" style="flex:0 0 70px">
        <input type="number" data-field="pointsCost" value="${r.pointsCost}" min="0" placeholder="Cost" style="flex:0 0 70px">
        <select data-field="minTier" style="flex:1 1 100px">${tierOpts}</select>
        <label style="display:flex;align-items:center;gap:0.3rem;font-size:0.82rem;white-space:nowrap">
          <input type="checkbox" data-field="active" ${r.active ? 'checked' : ''}> Active
        </label>
        <button class="btn" style="background:var(--er);padding:0.3rem 0.6rem;font-size:0.78rem" data-rm="${i}">✕</button>
      </div>
      <input type="text" placeholder="Description (optional)" value="${escapeAttr(r.description || '')}" data-field="description" style="width:100%;font-size:0.82rem">
    </div>`;
  }).join('');

  container.querySelectorAll('[data-ridx]').forEach(card => {
    const idx = Number(card.dataset.ridx);
    card.querySelectorAll('[data-field]').forEach(inp => {
      inp.addEventListener('change', () => {
        const f = inp.dataset.field;
        if (f === 'active')   _rewards[idx][f] = inp.checked;
        else if (f === 'value' || f === 'pointsCost') _rewards[idx][f] = Number(inp.value) || 0;
        else _rewards[idx][f] = inp.value;
      });
    });
    const rmBtn = card.querySelector('[data-rm]');
    if (rmBtn) rmBtn.addEventListener('click', () => {
      _rewards.splice(idx, 1);
      renderCatalog();
    });
  });
}

async function saveCatalog() {
  for (const reward of _rewards) {
    if (!String(reward.name || '').trim()) {
      toast(lang() === 'el' ? 'Δώστε όνομα σε κάθε επαθλο' : 'Please name each reward', 'err');
      return;
    }
    if (!REWARD_TYPES.includes(reward.type)) {
      toast(lang() === 'el' ? 'Μη έγκυρος τύπος επαθλου' : 'Invalid reward type', 'err');
      return;
    }
    if (!Number.isFinite(Number(reward.value)) || Number(reward.value) < 0) {
      toast(lang() === 'el' ? 'Εισάγετε έγκυρη τιμή για κάθε επαθλο' : 'Enter a valid reward value', 'err');
      return;
    }
    if (!Number.isFinite(Number(reward.pointsCost)) || Number(reward.pointsCost) < 0) {
      toast(lang() === 'el' ? 'Εισάγετε έγκυρο κόστος πόντων' : 'Enter a valid points cost', 'err');
      return;
    }
  }

  const r = await api('PUT', '/staff/api/loyalty/rewards', _rewards);
  const msg = document.getElementById('ly_catMsg');
  if (r.ok) {
    msg.textContent = lang() === 'el' ? 'Αποθηκεύτηκε ✓' : 'Saved ✓';
    msg.className = 'banner'; msg.style.display = 'flex';
    setTimeout(() => { msg.style.display = 'none'; }, 2000);
    // Refresh to get server-assigned IDs
    const rr = await api('GET', '/staff/api/loyalty/rewards');
    if (rr.ok) { _rewards = Array.isArray(rr.data) ? rr.data : []; renderCatalog(); }
  } else {
    msg.textContent = (r.data && r.data.error) || 'Error';
    msg.className = 'banner banner-err'; msg.style.display = 'flex';
  }
}

async function refreshCustomers() {
  const r = await api('GET', '/staff/api/loyalty/customers');
  if (r.ok) { _customers = Array.isArray(r.data) ? r.data : []; renderCustomers(); }
}

function renderCustomers() {
  const q = document.getElementById('ly_custSearch').value.trim().toLowerCase();
  const container = document.getElementById('ly_custTable');
  let list = _customers;
  if (q.length >= 2) {
    list = list.filter(c => {
      const realEmail = c.email && !isPlaceholderEmail(c.email) ? c.email : '';
      return (c.name && c.name.toLowerCase().includes(q)) || (realEmail && realEmail.toLowerCase().includes(q));
    });
  }
  if (!list.length) {
    container.innerHTML = '<p class="muted" style="padding:1rem;font-size:0.85rem">' + (lang() === 'el' ? 'Κανένα αποτέλεσμα.' : 'No results.') + '</p>';
    return;
  }
  const rewardOpts = _rewards.map(rw => `<option value="${escapeAttr(rw.id)}">${escapeHtml(rw.name)}</option>`).join('');
  container.innerHTML = `<table style="width:100%;border-collapse:collapse;font-size:0.83rem">
    <thead><tr style="border-bottom:2px solid var(--line)">
      <th style="text-align:left;padding:0.4rem 0.5rem">Customer</th>
      <th style="text-align:right;padding:0.4rem 0.5rem">EXP</th>
      <th style="text-align:right;padding:0.4rem 0.5rem">Points</th>
      <th style="text-align:left;padding:0.4rem 0.5rem">Tier</th>
      <th style="padding:0.4rem 0.5rem">Actions</th>
    </tr></thead>
    <tbody>
    ${list.map(c => {
      const realEmail = c.email && !isPlaceholderEmail(c.email) ? c.email : '';
      const subLine = realEmail
        ? escapeHtml(realEmail)
        : `<em>${lang() === 'el' ? 'walk-in' : 'walk-in'}</em>`;
      return `<tr style="border-bottom:1px solid var(--line)">
      <td style="padding:0.5rem">${escapeHtml(c.name || '—')}<br><span style="color:var(--mu);font-size:0.75rem">${subLine}</span></td>
      <td style="text-align:right;padding:0.5rem;font-family:var(--mono)">${c.exp.toLocaleString()}</td>
      <td style="text-align:right;padding:0.5rem;font-family:var(--mono);color:var(--purple)">${c.points.toLocaleString()}</td>
      <td style="padding:0.5rem"><span style="color:${escapeAttr(c.tier.color || '#aaa')};font-family:var(--mono);font-size:0.78rem;font-weight:600">${escapeHtml(c.tier.name)}</span></td>
      <td style="padding:0.5rem">
        <div style="display:flex;gap:0.4rem;flex-wrap:wrap">
          <div style="display:flex;gap:0.3rem;align-items:center">
            <input type="number" min="1" max="99999" placeholder="pts" style="width:60px;font-size:0.8rem;padding:0.25rem 0.4rem" class="grant-pts-inp" data-uid="${escapeAttr(c.userId)}">
            <button class="btn" style="padding:0.3rem 0.6rem;font-size:0.75rem" data-grant="${escapeAttr(c.userId)}">Grant</button>
          </div>
          ${rewardOpts ? `<div style="display:flex;gap:0.3rem;align-items:center">
            <select class="push-sel" data-uid="${escapeAttr(c.userId)}" style="font-size:0.78rem;padding:0.25rem 0.4rem">
              <option value="">— reward —</option>${rewardOpts}
            </select>
            <button class="btn" style="padding:0.3rem 0.6rem;font-size:0.75rem" data-push="${escapeAttr(c.userId)}">Push</button>
          </div>` : ''}
        </div>
      </td>
    </tr>`;
    }).join('')}
    </tbody>
  </table>`;

  container.querySelectorAll('[data-grant]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const uid = btn.dataset.grant;
      const inp = container.querySelector(`.grant-pts-inp[data-uid="${uid}"]`);
      const pts = Number(inp && inp.value);
      if (!pts || pts < 1) { toast(lang() === 'el' ? 'Εισάγετε αριθμό πόντων' : 'Enter a points amount', 'err'); return; }
      const r = await api('POST', '/staff/api/loyalty/grant', { userId: uid, points: pts });
      if (r.ok) { toast(lang() === 'el' ? `+${pts} πόντοι χορηγήθηκαν` : `+${pts} points granted`); inp.value = ''; refreshCustomers(); }
      else toast((r.data && r.data.error) || 'Error', 'err');
    });
  });

  container.querySelectorAll('[data-push]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const uid = btn.dataset.push;
      const sel = container.querySelector(`.push-sel[data-uid="${uid}"]`);
      const rewardId = sel && sel.value;
      if (!rewardId) { toast(lang() === 'el' ? 'Επιλέξτε επαθλο' : 'Select a reward', 'err'); return; }
      const r = await api('POST', '/staff/api/loyalty/push-reward', { userId: uid, rewardId });
      if (r.ok) { toast(lang() === 'el' ? `Επαθλο εστάλη: ${r.data.couponCode}` : `Reward pushed: ${r.data.couponCode}`); sel.value = ''; }
      else toast((r.data && r.data.error) || 'Error', 'err');
    });
  });
}

async function loadHistory() {
  const r = await api('GET', '/staff/api/loyalty/transactions?limit=100');
  const el = document.getElementById('ly_historyList');
  if (!r.ok) { el.innerHTML = '<p class="muted">Error loading history.</p>'; return; }
  const txns = Array.isArray(r.data) ? r.data : [];
  if (!txns.length) { el.innerHTML = '<p class="muted" style="padding:1rem;font-size:0.85rem">' + (lang() === 'el' ? 'Δεν υπάρχουν συναλλαγές.' : 'No transactions yet.') + '</p>'; return; }
  const icons = { booking_complete: '📅', five_star_review: '⭐', redemption: '🎁', admin_grant: '🎀', cancellation_penalty: '❌', no_show_penalty: '⚠️', admin_push: '🎁' };
  el.innerHTML = txns.map(tx => {
    const icon = icons[tx.type] || '·';
    const expStr  = tx.expDelta    ? `<span style="color:${tx.expDelta > 0 ? 'var(--ok)':'var(--er)'}">${tx.expDelta > 0 ? '+' : ''}${tx.expDelta} EXP</span> ` : '';
    const ptStr   = tx.pointsDelta ? `<span style="color:${tx.pointsDelta > 0 ? 'var(--ok)':'var(--er)'}">${tx.pointsDelta > 0 ? '+' : ''}${tx.pointsDelta}pts</span>` : '';
    return `<div style="display:flex;align-items:center;gap:0.75rem;padding:0.55rem 0;border-bottom:1px solid var(--line);font-size:0.82rem">
      <span style="flex:0 0 1.4rem;text-align:center">${icon}</span>
      <span style="flex:1;min-width:0">
        <span style="font-family:var(--mono);text-transform:uppercase;font-size:0.72rem;letter-spacing:.04em">${escapeHtml(tx.type.replace(/_/g,' '))}</span>
        ${tx.userName ? ` · <strong>${escapeHtml(tx.userName)}</strong>` : ''}
        ${tx.note ? `<br><span style="color:var(--mu)">${escapeHtml(tx.note)}</span>` : ''}
      </span>
      <span style="font-family:var(--mono);white-space:nowrap">${expStr}${ptStr}</span>
      <span style="color:var(--mu2);font-size:0.72rem;white-space:nowrap">${new Date(tx.createdAt).toLocaleDateString()}</span>
    </div>`;
  }).join('');
}

// ── REDEEM panel ────────────────────────────────────────────────────
// Barber-facing QR + manual redemption. Uses jsQR (loaded from staff.html)
// for pure-JS decoding; camera comes from navigator.mediaDevices.

function initRedeemPanel() {
  const camBtn = document.getElementById('rdm_camBtn');
  const manualBtn = document.getElementById('rdm_manualBtn');
  const manualInp = document.getElementById('rdm_manualCode');
  const resultClose = document.getElementById('rdm_resultClose');
  if (!camBtn) return; // pane markup missing — abort

  camBtn.addEventListener('click', () => {
    if (scanner.active) stopScanner();
    else startScanner();
  });

  manualBtn.addEventListener('click', () => {
    const code = (manualInp.value || '').trim();
    if (!code) {
      toast(lang() === 'el' ? 'Εισάγετε κωδικό' : 'Enter a code', 'err');
      return;
    }
    handleCouponSubmit(code, /*viaScan*/ false);
  });
  manualInp.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); manualBtn.click(); }
  });

  resultClose.addEventListener('click', () => {
    document.getElementById('rdm_result').style.display = 'none';
  });

  // Auto-stop the camera if the user navigates away from the page tab.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && scanner.active) stopScanner();
  });
}

async function startScanner() {
  const reader = document.getElementById('rdm_reader');
  const camBtn = document.getElementById('rdm_camBtn');
  const hint   = document.getElementById('rdm_camHint');
  if (typeof jsQR !== 'function') {
    toast(lang() === 'el' ? 'Ο σαρωτής δεν φόρτωσε' : 'Scanner library failed to load', 'err');
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    toast(lang() === 'el' ? 'Η κάμερα δεν υποστηρίζεται' : 'Camera not supported on this device', 'err');
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } }, audio: false,
    });
    scanner.stream = stream;
    const video = document.createElement('video');
    video.setAttribute('playsinline', 'true');
    video.muted = true;
    video.srcObject = stream;
    reader.innerHTML = '';
    reader.appendChild(video);
    // Crosshair overlay
    const ov = document.createElement('div');
    ov.style.cssText = 'position:absolute;inset:16%;border:2px solid #7CD4D4;border-radius:10px;pointer-events:none;box-shadow:0 0 0 9999px rgba(0,0,0,0.35)';
    reader.appendChild(ov);
    const scanline = document.createElement('div');
    scanline.style.cssText = 'position:absolute;left:16%;right:16%;height:2px;top:50%;background:linear-gradient(90deg,transparent,#7CD4D4,transparent);box-shadow:0 0 12px #7CD4D4;animation:rdm-scan 2.2s ease-in-out infinite;pointer-events:none';
    reader.appendChild(scanline);
    // Inject keyframes once
    if (!document.getElementById('rdm_scankf')) {
      const st = document.createElement('style');
      st.id = 'rdm_scankf';
      st.textContent = '@keyframes rdm-scan{0%,100%{transform:translateY(-150%)}50%{transform:translateY(150%)}}';
      document.head.appendChild(st);
    }
    await video.play();
    scanner.active = true;
    scanner.video = video;
    scanner.canvas = document.createElement('canvas');
    scanner.ctx = scanner.canvas.getContext('2d', { willReadFrequently: true });
    camBtn.textContent = lang() === 'el' ? '■ Διακοπή' : '■ Stop camera';
    camBtn.classList.add('stopping');
    hint.textContent = lang() === 'el' ? 'Σαρώνει… κρατήστε το QR εντός του πλαισίου.' : 'Scanning… hold the QR inside the frame.';
    tick();
  } catch (err) {
    console.error('camera error', err);
    let msg = lang() === 'el' ? 'Αποτυχία εκκίνησης κάμερας' : 'Could not start camera';
    if (err && err.name === 'NotAllowedError') msg += lang() === 'el' ? ' — άδεια απορρίφθηκε' : ' — permission denied';
    toast(msg, 'err');
  }
}

function stopScanner() {
  scanner.active = false;
  if (scanner.rafId) { cancelAnimationFrame(scanner.rafId); scanner.rafId = null; }
  if (scanner.stream) {
    for (const t of scanner.stream.getTracks()) t.stop();
    scanner.stream = null;
  }
  scanner.video = null;
  const reader = document.getElementById('rdm_reader');
  if (reader) {
    reader.innerHTML = `<div class="rdm-vp-placeholder">
      <svg viewBox="0 0 64 64" width="48" height="48" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
        <rect x="6" y="6" width="16" height="16"/><rect x="42" y="6" width="16" height="16"/>
        <rect x="6" y="42" width="16" height="16"/><rect x="42" y="42" width="16" height="16"/>
        <rect x="28" y="28" width="8" height="8"/>
      </svg>
      <p>${lang() === 'el' ? 'Πατήστε έναρξη κάμερας, μετά στοχεύστε το QR του πελάτη.' : "Press start camera, then point at the customer's coupon QR."}</p>
    </div>`;
  }
  const camBtn = document.getElementById('rdm_camBtn');
  const hint   = document.getElementById('rdm_camHint');
  if (camBtn) { camBtn.textContent = lang() === 'el' ? '▶ Έναρξη κάμερας' : '▶ Start camera'; camBtn.classList.remove('stopping'); }
  if (hint)   hint.textContent = '';
}

function tick() {
  if (!scanner.active || !scanner.video) return;
  const v = scanner.video;
  if (v.readyState === v.HAVE_ENOUGH_DATA) {
    const w = v.videoWidth, h = v.videoHeight;
    scanner.canvas.width = w; scanner.canvas.height = h;
    scanner.ctx.drawImage(v, 0, 0, w, h);
    try {
      const imageData = scanner.ctx.getImageData(0, 0, w, h);
      const code = jsQR(imageData.data, imageData.width, imageData.height, { inversionAttempts: 'attemptBoth' });
      if (code && code.data) {
        const raw = String(code.data).trim();
        const now = Date.now();
        // Debounce duplicate frames (jsQR returns same code every tick)
        if (raw !== scanner.lastCode || now - scanner.lastCodeAt > 3000) {
          scanner.lastCode = raw;
          scanner.lastCodeAt = now;
          // Beep-ish flash
          flashViewport();
          handleCouponSubmit(raw, /*viaScan*/ true);
        }
      }
    } catch (_) { /* ignore decode errors */ }
  }
  scanner.rafId = requestAnimationFrame(tick);
}

function flashViewport() {
  const reader = document.getElementById('rdm_reader');
  if (!reader) return;
  const f = document.createElement('div');
  f.style.cssText = 'position:absolute;inset:0;background:rgba(124,212,212,0.4);pointer-events:none;animation:rdm-flash 0.35s ease forwards';
  reader.appendChild(f);
  if (!document.getElementById('rdm_flashkf')) {
    const st = document.createElement('style');
    st.id = 'rdm_flashkf';
    st.textContent = '@keyframes rdm-flash{from{opacity:1}to{opacity:0}}';
    document.head.appendChild(st);
  }
  setTimeout(() => f.remove(), 380);
}

// Coupon codes may travel as bare strings ("GTR-XXXXXX") or as small
// JSON blobs ({"c":"GTR-XXXXXX","s":"shopId"}) from a future signed-QR rev.
// We extract a code from either shape.
function extractCouponCode(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed);
      return String(obj.c || obj.code || obj.couponCode || '').trim();
    } catch (_) { /* fall through */ }
  }
  // Strip an URL wrapper like https://gtrec.de/redeem?c=GTR-XXXXX
  const m = trimmed.match(/[?&]c(?:ode)?=([A-Z0-9\-]+)/i);
  if (m) return m[1];
  return trimmed;
}

async function handleCouponSubmit(raw, viaScan) {
  const code = extractCouponCode(raw).toUpperCase();
  if (!code) {
    toast(lang() === 'el' ? 'Δεν αναγνωρίστηκε κωδικός' : 'No code recognised', 'err');
    return;
  }
  // Show "verifying" pre-state
  renderResult({ state: 'pending', code });
  const r = await api('POST', '/staff/api/loyalty/consume-coupon', { couponCode: code });
  const at = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (r.ok) {
    const d = r.data || {};
    renderResult({
      state: 'ok',
      code: d.couponCode || code,
      customer: d.customerName,
      reward: d.reward,
      msg: lang() === 'el' ? 'Εξαργυρώθηκε επιτυχώς' : 'Coupon redeemed',
      meta: { used_at: d.usedAt, pointsSpent: d.pointsSpent },
    });
    pushRecent({ code, customer: d.customerName, ok: true, at, msg: 'OK' });
    if (!viaScan) document.getElementById('rdm_manualCode').value = '';
    toast(lang() === 'el' ? `✓ Εξαργύρωση: ${code}` : `✓ Redeemed ${code}`);
  } else {
    const status = r.status || 0;
    let stateClass = 'err';
    let msg = (r.data && r.data.error) || (lang() === 'el' ? 'Αποτυχία' : 'Failed');
    if (status === 409) { stateClass = 'used'; }
    renderResult({ state: stateClass, code, msg });
    pushRecent({ code, ok: false, at, msg });
    toast('✕ ' + msg, 'err');
  }
}

function renderResult({ state, code, customer, reward, msg, meta }) {
  const box = document.getElementById('rdm_result');
  if (!box) return;
  box.style.display = '';
  box.classList.remove('is-ok', 'is-err', 'is-used');
  const codeEl = document.getElementById('rdm_code');
  const stateEl = document.getElementById('rdm_state');
  const custEl = document.getElementById('rdm_cust');
  const rwdEl  = document.getElementById('rdm_rwd');
  const extraEl = document.getElementById('rdm_extra');
  const actEl   = document.getElementById('rdm_actions');

  codeEl.textContent = code || '—';
  stateEl.textContent = '●';

  if (state === 'ok') {
    box.classList.add('is-ok');
    custEl.textContent = customer || (lang() === 'el' ? 'Πελάτης' : 'Customer');
    const rname = (reward && (reward.name || reward.type)) || '—';
    const rval = reward && reward.value;
    const valStr = (rval !== undefined && rval !== null) ?
      (reward.type === 'percent_discount' ? ` (${rval}% off)` :
       reward.type === 'fixed_amount' ? ` (€${rval} off)` :
       reward.type === 'free_service' ? '' : '')
      : '';
    rwdEl.textContent = rname + valStr;
    extraEl.textContent = msg || '';
    actEl.innerHTML = `<button class="btn btn-cancel" id="rdm_dismiss">${lang() === 'el' ? 'Επόμενο' : 'Next coupon'}</button>`;
    document.getElementById('rdm_dismiss').addEventListener('click', () => { box.style.display = 'none'; });
  } else if (state === 'used') {
    box.classList.add('is-used');
    custEl.textContent = lang() === 'el' ? 'Ήδη εξαργυρωμένο' : 'Already redeemed';
    rwdEl.textContent = msg || '';
    extraEl.textContent = '';
    actEl.innerHTML = `<button class="btn btn-cancel" id="rdm_dismiss">${lang() === 'el' ? 'Εντάξει' : 'Got it'}</button>`;
    document.getElementById('rdm_dismiss').addEventListener('click', () => { box.style.display = 'none'; });
  } else if (state === 'pending') {
    custEl.textContent = lang() === 'el' ? 'Έλεγχος…' : 'Verifying…';
    rwdEl.textContent = '';
    extraEl.textContent = '';
    actEl.innerHTML = '';
  } else {
    box.classList.add('is-err');
    custEl.textContent = lang() === 'el' ? 'Σφάλμα' : 'Not redeemable';
    rwdEl.textContent = msg || '';
    extraEl.textContent = '';
    actEl.innerHTML = `<button class="btn btn-cancel" id="rdm_dismiss">${lang() === 'el' ? 'Κλείσιμο' : 'Close'}</button>`;
    document.getElementById('rdm_dismiss').addEventListener('click', () => { box.style.display = 'none'; });
  }
}

function pushRecent({ code, customer, ok, at, msg }) {
  scanner.recent.unshift({ code, customer, ok, at, msg });
  if (scanner.recent.length > 12) scanner.recent.length = 12;
  renderRecent();
}

function renderRecent() {
  const el = document.getElementById('rdm_recent');
  if (!el) return;
  if (!scanner.recent.length) {
    el.innerHTML = `<p class="muted" style="font-size:0.82rem;padding:0.8rem">${lang() === 'el' ? 'Τα QR που σαρώνετε εμφανίζονται εδώ.' : 'Scanned coupons will appear here.'}</p>`;
    return;
  }
  el.innerHTML = scanner.recent.map(r => `
    <div class="rdm-r-item">
      <span class="rdm-r-ico ${r.ok ? '' : 'err'}">${r.ok ? '✓' : '✕'}</span>
      <span>
        <div class="rdm-r-cust">${escapeHtml(r.customer || (r.ok ? 'Customer' : 'Failed'))}</div>
        <div class="rdm-r-code">${escapeHtml(r.code)}</div>
      </span>
      <span class="rdm-r-code">${escapeHtml(r.msg || '')}</span>
      <span class="rdm-r-time">${escapeHtml(r.at)}</span>
    </div>
  `).join('');
}
