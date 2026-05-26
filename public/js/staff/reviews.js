// reviews.js — admin "Reviews" pane.
//
// Shop-wide aggregate ratings. Numbers only, no comment text. Non-admin
// staff don't reach this pane (the tab is hidden by .adm), but if they
// somehow do, the server returns scope:'self' and we just show their
// personal stats.
import { lang, api, escapeHtml } from './core.js';

// Arc length for the semicircle path used in the speedometer gauge.
// path = "M22 110 A78 78 0 0 1 178 110" → π * r = π * 78 ≈ 245.04
const GAUGE_ARC_LEN = 245;

function updateGauge(avg) {
  const arc = document.getElementById('rv_gauge_arc');
  if (!arc) return;
  const ratio  = avg == null ? 0 : Math.max(0, Math.min(1, avg / 5));
  const offset = GAUGE_ARC_LEN * (1 - ratio);
  arc.setAttribute('stroke-dashoffset', String(offset.toFixed(2)));
}

export async function loadReviewsOverview() {
  const shopDist  = document.getElementById('rv_shopDist');
  const staffBox  = document.getElementById('rv_staffCards');
  const avgEl     = document.getElementById('rv_shopAvg');
  const countEl   = document.getElementById('rv_shopCount');
  if (staffBox) staffBox.innerHTML = '<div class="spinner"></div>';

  const r = await api('GET', '/staff/api/reviews-overview');
  if (r.status === 401) { location.href = '/staff/login'; return; }
  if (!r.ok) {
    if (staffBox) staffBox.innerHTML = `<p class="muted" style="color:var(--er)">${r.data?.error || 'Failed.'}</p>`;
    return;
  }

  const d = r.data || {};

  // Self-scope fallback (non-admin who somehow lands here).
  if (d.scope === 'self') {
    if (avgEl)   avgEl.textContent   = d.stats?.avg != null ? d.stats.avg.toFixed(2) : '—';
    if (countEl) countEl.textContent = d.stats?.count || 0;
    updateGauge(d.stats?.avg);
    if (shopDist) shopDist.innerHTML = renderDistribution(d.stats?.distribution || [0,0,0,0,0], d.stats?.count || 0);
    if (staffBox) staffBox.innerHTML = `<p class="muted">${lang()==='el'?'Δεν υπάρχει συγκεντρωτική προβολή.':'No shop-wide view available.'}</p>`;
    return;
  }

  // Admin (shop) scope.
  if (avgEl)   avgEl.textContent   = d.shopAvg != null ? d.shopAvg.toFixed(2) : '—';
  if (countEl) countEl.textContent = d.shopCount || 0;
  updateGauge(d.shopAvg);
  if (shopDist) shopDist.innerHTML = renderDistribution(d.shopDistribution || [0,0,0,0,0], d.shopCount || 0);

  const perStaff = Array.isArray(d.perStaff) ? d.perStaff : [];
  if (!perStaff.length) {
    if (staffBox) staffBox.innerHTML = `<p class="muted">${lang()==='el'?'Καμία κριτική ακόμη.':'No reviews yet.'}</p>`;
    return;
  }
  if (staffBox) {
    staffBox.innerHTML = perStaff.map(s => `
      <div class="rv-staff-card">
        <div class="rv-staff-head">
          <div class="rv-staff-name">${escapeHtml(s.name)}
            <span class="rv-staff-count">· ${s.count} ${lang()==='el'?'κριτικές':'reviews'}</span>
          </div>
          <div class="rv-staff-avg">
            ${s.avg != null ? s.avg.toFixed(2) : '—'}
            <span class="rv-stars" style="font-size:0.85rem;margin-left:0.3rem">${starString(s.avg)}</span>
          </div>
        </div>
        ${renderDistribution(s.distribution || [0,0,0,0,0], s.count || 0)}
      </div>
    `).join('');
  }
}

// "My stats" widget for the analytics pane (self-scope).
export async function loadMyReviewStats() {
  const block   = document.getElementById('an_myReviews');
  const avgEl   = document.getElementById('an_myAvg');
  const starsEl = document.getElementById('an_myStars');
  const countEl = document.getElementById('an_myCount');
  const distEl  = document.getElementById('an_myDist');
  if (!block) return;

  const r = await api('GET', '/staff/api/my-review-stats');
  if (!r.ok) {
    block.style.display = 'none';
    return;
  }
  const stats = r.data || {};
  block.style.display = '';
  if (avgEl)   avgEl.textContent   = stats.avg != null ? stats.avg.toFixed(2) : '—';
  if (starsEl) starsEl.textContent = starString(stats.avg);
  if (countEl) countEl.textContent = stats.count || 0;
  if (distEl)  distEl.innerHTML    = renderDistribution(stats.distribution || [0,0,0,0,0], stats.count || 0);
}

// ── Helpers ──────────────────────────────────────────────────────────────
// distribution is [1★ count, 2★ count, ..., 5★ count]. Render highest stars
// at the top, since that's the order people expect to read.
function renderDistribution(distribution, total) {
  const safe = Array.isArray(distribution) && distribution.length === 5
    ? distribution : [0,0,0,0,0];
  let html = '';
  for (let stars = 5; stars >= 1; stars--) {
    const n = safe[stars - 1] || 0;
    const pct = total > 0 ? (n / total) * 100 : 0;
    html += `<div class="rv-dist-row">
      <span class="rv-stars">${'★'.repeat(stars)}</span>
      <div class="rv-dist-bar"><div class="rv-dist-fill" style="width:${pct.toFixed(1)}%"></div></div>
      <span class="muted" style="text-align:right;font-size:0.78rem">${n} · ${pct.toFixed(0)}%</span>
    </div>`;
  }
  return html;
}

function starString(avg) {
  if (avg == null) return '';
  const n = Math.round(avg);
  return '★'.repeat(n) + '☆'.repeat(5 - n);
}
