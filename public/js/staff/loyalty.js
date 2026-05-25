// Staff loyalty admin module
import { api, escapeHtml, escapeAttr, toast, lang } from './core.js';

const TIER_KEYS   = ['bronze', 'silver', 'gold', 'vip'];
const TIER_NAMES  = ['Bronze', 'Silver', 'Gold', 'VIP'];
const TIER_COLORS = ['#cd7f32', '#a8a9ad', '#ffd700', '#8b5cf6'];
const REWARD_TYPES = ['percent_discount', 'fixed_amount', 'free_service'];

let _cfg = null;
let _rewards = [];
let _customers = [];
let _initialized = false;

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
    ['settings','tiers','catalog','customers','history'].forEach(t => {
      document.getElementById('ltab-' + t).style.display = t === tab ? '' : 'none';
    });
    if (tab === 'catalog') renderCatalog();
    if (tab === 'customers') refreshCustomers();
    if (tab === 'history') loadHistory();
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

  // Customer search
  document.getElementById('ly_custSearch').addEventListener('input', renderCustomers);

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
    list = list.filter(c => (c.name && c.name.toLowerCase().includes(q)) || (c.email && c.email.toLowerCase().includes(q)));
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
    ${list.map(c => `<tr style="border-bottom:1px solid var(--line)">
      <td style="padding:0.5rem">${escapeHtml(c.name || '—')}<br><span style="color:var(--mu);font-size:0.75rem">${escapeHtml(c.email || '')}</span></td>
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
    </tr>`).join('')}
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
