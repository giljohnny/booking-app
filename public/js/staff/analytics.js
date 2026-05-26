// analytics.js — full analytics (chart, stats).
// Server returns scope: 'shop' for admins, 'self' for non-admin staff (where
// the byStaff / Revenue-by-Stylist comparison is meaningless and is hidden).
import { lang, api, escapeHtml } from './core.js';

let _anInited = false;

export async function loadAnalyticsV2() {
  const today = new Date();
  const from  = new Date(today); from.setDate(today.getDate() - 90);
  const fromEl = document.getElementById('an_from');
  const toEl   = document.getElementById('an_to');
  if (!fromEl.value) fromEl.value = from.toISOString().split('T')[0];
  if (!toEl.value)   toEl.value   = today.toISOString().split('T')[0];
  fetchAnalytics(fromEl.value, toEl.value);
  if (!_anInited) {
    _anInited = true;
    document.getElementById('an_go').addEventListener('click', () => {
      fetchAnalytics(document.getElementById('an_from').value, document.getElementById('an_to').value);
    });
  }
}

async function fetchAnalytics(fromDate, toDate) {
  document.getElementById('an_staffCards').innerHTML = '<div class="spinner"></div>';
  ['an_totalRev','an_totalBk','an_avgRev','an_cancelled','an_noshow','an_newcust'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.textContent = '…';
  });
  const r = await api('GET', `/staff/api/analytics?from=${fromDate}&to=${toDate}`);
  if (r.status === 401) { location.href = '/staff/login'; return; }
  if (!r.ok) {
    document.getElementById('an_staffCards').innerHTML = `<p class="muted" style="color:var(--er)">${r.data?.error || 'Failed'}</p>`;
    return;
  }
  const d = r.data;
  const isSelf = d.scope === 'self';

  // Toggle the title for self-scope.
  const titleEl = document.querySelector('#pane-analytics h3.h2');
  if (titleEl) {
    titleEl.textContent = isSelf
      ? (lang() === 'el' ? 'Οι αναλύσεις μου' : 'My Analytics')
      : (lang() === 'el' ? 'Αναλύσεις' : 'Analytics');
  }
  // Hide the multi-stylist comparison when looking at self-scope.
  const staffSection = document.getElementById('an_staffSection');
  if (staffSection) staffSection.style.display = isSelf ? 'none' : '';
  // My-Ratings block is the inverse: only shown in self-scope. main.js
  // calls loadMyReviewStats() for non-admins which will reveal it; for
  // shop scope we explicitly hide here in case the user toggled scope.
  const myRev = document.getElementById('an_myReviews');
  if (myRev && !isSelf) myRev.style.display = 'none';
  // Relabel "New customers" → "My customers" and "Top customers" → "My regulars".
  const newCustLbl = document.querySelector('[data-en="New Customers"]');
  if (newCustLbl) {
    if (isSelf) { newCustLbl.textContent = lang() === 'el' ? 'Πελάτες μου' : 'My customers'; }
    else        { newCustLbl.textContent = lang() === 'el' ? 'Νέοι πελάτες' : 'New customers'; }
  }
  const topCustTitle = document.getElementById('an_custTitle');
  if (topCustTitle) {
    topCustTitle.textContent = isSelf
      ? (lang() === 'el' ? 'Οι τακτικοί μου' : 'My Regulars')
      : (lang() === 'el' ? 'Κορυφαίοι πελάτες' : 'Top Customers');
  }

  document.getElementById('an_totalRev').textContent = '€' + (d.revenue || 0).toFixed(0);
  document.getElementById('an_totalBk').textContent  = d.total || 0;
  document.getElementById('an_avgRev').textContent   = d.total ? '€' + (d.revenue / (d.completed + d.confirmed || 1)).toFixed(1) : '—';
  document.getElementById('an_cancelled').textContent = d.cancelled || 0;
  document.getElementById('an_noshow').textContent    = d.noShow || 0;
  document.getElementById('an_newcust').textContent   = d.newCustomers || 0;

  // ── Source ─────────────────────────────────────────────────────────────
  const srcKeys = Object.keys(d.bySource || {});
  const totalSrc = srcKeys.reduce((s,k) => s + (d.bySource[k]||0), 0);
  document.getElementById('an_source').innerHTML = srcKeys.length ? srcKeys.map(k => {
    const pct = totalSrc ? Math.round(d.bySource[k]/totalSrc*100) : 0;
    return `<div style="display:flex;align-items:center;gap:0.5rem;margin-bottom:0.3rem"><span style="font-size:0.85rem;min-width:60px">${escapeHtml(k)}</span>
      <div style="flex:1;height:8px;background:var(--cr);border-radius:4px"><div style="height:100%;width:${pct}%;background:var(--blue);border-radius:4px"></div></div>
      <span class="muted" style="font-size:0.8rem;min-width:36px;text-align:right">${pct}%</span></div>`;
  }).join('') : '<p class="muted">—</p>';

  // ── Staff cards (admin shop view only) ─────────────────────────────────
  if (!isSelf) {
    const staffArr = Object.keys(d.byStaff || {}).map(k => ({ id:k, ...d.byStaff[k] })).sort((a,b) => b.revenue - a.revenue);
    const maxRev = staffArr.length ? staffArr[0].revenue : 1;
    document.getElementById('an_staffCards').innerHTML = staffArr.length ? staffArr.map(s => {
      const pct = maxRev > 0 ? Math.round(s.revenue/maxRev*100) : 0;
      return `<div class="an-stf-card">
        <div class="an-stf-row">
          <span class="an-stf-name">${escapeHtml(s.name)}</span>
          <span class="an-stf-rev">€${s.revenue.toFixed(0)}</span>
        </div>
        <div class="an-stf-bar"><div class="an-stf-bar-fill" style="width:${pct}%"></div></div>
        <div class="an-stf-meta">${s.bookings} ${lang()==='el'?'κρατ.':'bookings'} · ✓${s.completed} · ✗${s.cancelled}</div>
      </div>`;
    }).join('') : '<p class="muted">No data yet.</p>';
  } else {
    // Clear the spinner just in case the section is shown later.
    document.getElementById('an_staffCards').innerHTML = '';
  }

  // ── Services ───────────────────────────────────────────────────────────
  const svcArr = Object.keys(d.byService || {}).map(k => ({ id:k, ...d.byService[k] })).sort((a,b) => b.count - a.count);
  document.getElementById('an_svcCards').innerHTML = svcArr.length ? svcArr.map(s => `
    <div style="display:flex;justify-content:space-between;align-items:center;padding:0.45rem 0;border-bottom:1px solid var(--bo)">
      <span style="font-size:0.88rem">${escapeHtml(s.name)}</span>
      <span class="muted" style="font-size:0.82rem">×${s.count} · €${s.revenue.toFixed(0)}</span>
    </div>
  `).join('') : '<p class="muted">—</p>';

  // ── Top customers ──────────────────────────────────────────────────────
  const top = Array.isArray(d.topCustomers) ? d.topCustomers : [];
  const topBox = document.getElementById('an_topCust');
  if (topBox) {
    topBox.innerHTML = top.length ? top.map(c => `
      <div style="display:flex;justify-content:space-between;align-items:center;padding:0.45rem 0;border-bottom:1px solid var(--bo)">
        <span style="font-size:0.9rem">${escapeHtml(c.name)}</span>
        <span class="muted" style="font-size:0.82rem">${c.visits}× · €${(c.revenue||0).toFixed(0)}</span>
      </div>`).join('') : '<p class="muted">—</p>';
  }

  // ── Busiest day & hour ─────────────────────────────────────────────────
  const dayNames = lang()==='el'?['Κυρ','Δευ','Τρί','Τετ','Πέμ','Παρ','Σάβ']:['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  const dow = d.byDow || [];
  const maxDow = Math.max(...dow, 1);
  const hourKeys = Object.keys(d.byHour || {}).sort();
  const maxHour = Math.max(...Object.values(d.byHour || {}), 1);
  const dayBars = dow.map((v,i) =>
    `<div class="busy-bar"><div class="busy-bar-val">${v||''}</div><div class="busy-bar-fill" style="height:${Math.max(6, (v/maxDow)*100)}%${v===maxDow?'':'opacity:0.55'}"></div><div class="busy-bar-lbl">${dayNames[i]}</div></div>`
  ).join('');
  const hourBars = hourKeys.map(k =>
    `<div class="busy-bar busy-bar-hour"><div class="busy-bar-val">${d.byHour[k]||''}</div><div class="busy-bar-fill" style="height:${Math.max(6, (d.byHour[k]/maxHour)*100)}%"></div><div class="busy-bar-lbl">${k}</div></div>`
  ).join('');
  document.getElementById('an_busy').innerHTML = `
    <div class="busy-grid">
      <div class="busy-panel"><div class="busy-panel-title">${lang()==='el'?'Ανά ημέρα':'By day of week'}</div><div class="busy-bars">${dayBars||'<p class="muted">—</p>'}</div></div>
      <div class="busy-panel"><div class="busy-panel-title">${lang()==='el'?'Ανά ώρα':'By hour'}</div><div class="busy-bars busy-bars-scroll">${hourBars||'<p class="muted">—</p>'}</div></div>
    </div>`;

  // ── Weekly chart ───────────────────────────────────────────────────────
  const canvas = document.getElementById('an_chart');
  if (canvas) canvas._weeks = d.weeks || [];
  drawChart(d.weeks || []);
}

// Redraw the chart whenever the theme attribute on <html> changes so its
// colors track the current palette. Idempotent — installs once.
(function installThemeRedraw() {
  if (window._anChartThemeWatcher) return;
  window._anChartThemeWatcher = true;
  const mo = new MutationObserver(() => {
    const c = document.getElementById('an_chart');
    if (c && Array.isArray(c._weeks)) drawChart(c._weeks);
  });
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
})();

// Read a CSS custom property off the document root with a fallback.
function cssVar(name, fallback) {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  } catch (e) { return fallback; }
}

function drawChart(weeks) {
  const canvas = document.getElementById('an_chart');
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.offsetWidth || 600, H = 220;
  canvas.width  = W * dpr; canvas.height = H * dpr;
  canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, W, H);
  const pad = { top: 30, right: 12, bottom: 44, left: 52 };
  const cw = W - pad.left - pad.right, ch = H - pad.top - pad.bottom;
  let maxV = weeks.reduce((m,w) => Math.max(m, (w.completedRev||0)+(w.confirmedRev||0), w.rev||0), 1);
  // Resolve theme colors at draw time so the chart adapts to light/dark.
  const isDark    = document.documentElement.getAttribute('data-theme') === 'dark';
  const gridCol   = isDark ? 'rgba(245,245,242,0.08)' : 'rgba(10,10,13,0.08)';
  const axisCol   = cssVar('--mu', '#6a6a76');
  const labelCol  = cssVar('--ink', '#0a0a0d');
  const doneCol   = isDark ? '#7CD4D4' : '#2D8F8F';                 // aegean
  const fcstFill  = isDark ? 'rgba(124,212,212,0.28)' : 'rgba(45,143,143,0.35)';
  const fcstLine  = isDark ? 'rgba(124,212,212,0.7)'  : 'rgba(45,143,143,0.75)';
  const okSolid   = isDark ? '#5CE6A1' : '#1d7f3e';                 // "completed" bar
  // grid lines
  ctx.strokeStyle = gridCol;
  ctx.fillStyle   = axisCol;
  ctx.font        = '10px Geist Mono, monospace';
  ctx.textAlign   = 'right';
  for (let gi = 0; gi <= 4; gi++) {
    const gy = pad.top + ch - (gi/4)*ch;
    ctx.beginPath(); ctx.moveTo(pad.left, gy); ctx.lineTo(pad.left+cw, gy); ctx.stroke();
    ctx.fillText('€' + Math.round(maxV * gi / 4), pad.left - 6, gy + 3);
  }
  // legend
  const anySplit = weeks.some(w => w.completedRev != null || w.confirmedRev != null);
  if (anySplit) {
    ctx.textAlign = 'left';
    ctx.fillStyle = okSolid; ctx.fillRect(pad.left, 14-9, 12, 10);
    ctx.fillStyle = labelCol; ctx.fillText(lang()==='el'?'Ολοκληρωμένα (έσοδα)':'Completed (accrued)', pad.left+18, 14);
    ctx.fillStyle = fcstFill; ctx.fillRect(pad.left+180, 14-9, 12, 10);
    ctx.strokeStyle = fcstLine; ctx.strokeRect(pad.left+180.5, 14-9+0.5, 11, 9);
    ctx.fillStyle = labelCol; ctx.fillText(lang()==='el'?'Επιβεβ. (πρόβλεψη)':'Confirmed (forecast)', pad.left+180+18, 14);
  }
  const barW = Math.max(6, cw / weeks.length - 6);
  canvas._bars = [];
  weeks.forEach((w, i) => {
    const bx = pad.left + i * (cw/weeks.length) + (cw/weeks.length - barW)/2;
    if (anySplit) {
      const done = w.completedRev || 0;
      const fcst = w.confirmedRev || 0;
      const doneH = ch * (done / maxV);
      const fcstH = ch * (fcst / maxV);
      const baseY = pad.top + ch;
      if (doneH > 0) { ctx.fillStyle = okSolid; ctx.fillRect(bx, baseY - doneH, barW, doneH); }
      if (fcstH > 0) { ctx.fillStyle = fcstFill; ctx.fillRect(bx, baseY - doneH - fcstH, barW, fcstH); ctx.strokeStyle = fcstLine; ctx.strokeRect(bx+0.5, baseY - doneH - fcstH + 0.5, barW-1, fcstH-1); }
      canvas._bars.push({ x:bx, y:baseY - doneH - fcstH, w:barW, h:doneH+fcstH, data:w, done, fcst });
    } else {
      const bh = ch * ((w.rev||0) / maxV);
      const by = pad.top + ch - bh;
      ctx.fillStyle = doneCol; ctx.fillRect(bx, by, barW, bh);
      canvas._bars.push({ x:bx, y:by, w:barW, h:bh, data:w });
    }
    ctx.fillStyle = axisCol; ctx.font = '9px Geist Mono, monospace'; ctx.textAlign = 'center';
    if (i % 2 === 0 || weeks.length <= 8) ctx.fillText(w.label, bx+barW/2, pad.top+ch+16);
  });
  // tooltip
  canvas.onmousemove = canvas.onclick = (e) => {
    const rect = canvas.getBoundingClientRect();
    const mx = (e.clientX - rect.left) * (canvas.width/dpr / rect.width);
    const my = (e.clientY - rect.top)  * (canvas.height/dpr / rect.height);
    const tip = document.getElementById('an_tooltip');
    const hit = (canvas._bars || []).find(b => mx >= b.x && mx <= b.x+b.w && my >= b.y && my <= b.y+b.h);
    if (hit) {
      tip.style.display = 'block';
      if (hit.done != null) {
        tip.innerHTML = `<div style="font-weight:500;margin-bottom:2px">${escapeHtml(hit.data.label)}</div>
          <div>${lang()==='el'?'Ολοκλ.':'Done'}: €${(hit.done||0).toFixed(0)}</div>
          <div>${lang()==='el'?'Επιβεβ.':'Conf.'}: €${(hit.fcst||0).toFixed(0)}</div>
          <div style="opacity:0.7;margin-top:2px">${hit.data.count||0} ${lang()==='el'?'κρατ.':'bookings'}</div>`;
      } else {
        tip.textContent = `${hit.data.label}: €${(hit.data.rev||0).toFixed(0)} (${hit.data.count||0})`;
      }
      tip.style.left = Math.min(e.clientX - rect.left + 8, rect.width - 140) + 'px';
      tip.style.top  = (e.clientY - rect.top - 50) + 'px';
    } else {
      tip.style.display = 'none';
    }
  };
  canvas.onmouseleave = () => { document.getElementById('an_tooltip').style.display = 'none'; };
}
