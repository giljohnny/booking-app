(function () {
  'use strict';

  /* ── 1. Count-up ticker on KPI / stat numbers ──────────────────── */
  const TICK_TARGETS = ['ov_k_bookings','ov_k_revenue','ov_k_waitlist','ov_k_rating',
    'an_totalRev','an_totalBk','an_avgRev','an_cancelled','an_noshow','an_newcust',
    'rv_shopAvg','rv_shopCount'];
  const lastText = new Map();

  function tickerize(el, finalText) {
    // Pull out numeric portion (handles "€486", "4.8", "12", "€8.4k")
    const match = String(finalText).match(/-?[\d.,]+/);
    if (!match) return;
    const numStr = match[0];
    const isFloat = numStr.includes('.');
    const target = parseFloat(numStr.replace(/,/g, ''));
    if (!isFinite(target)) return;
    const prefix = finalText.slice(0, match.index);
    const suffix = finalText.slice(match.index + numStr.length);
    const duration = 850;
    const start = performance.now();
    const easeOut = t => 1 - Math.pow(1 - t, 3);
    el.classList.remove('sp-tick'); void el.offsetWidth; el.classList.add('sp-tick');
    function step(now) {
      const t = Math.min(1, (now - start) / duration);
      const val = target * easeOut(t);
      const out = isFloat ? val.toFixed(1) : Math.round(val).toLocaleString();
      el.textContent = prefix + out + suffix;
      if (t < 1) requestAnimationFrame(step);
      else el.textContent = finalText;
    }
    requestAnimationFrame(step);
  }

  function watchTicker(el) {
    if (!el) return;
    const obs = new MutationObserver(() => {
      const txt = (el.textContent || '').trim();
      if (!txt || txt === '—' || txt === lastText.get(el)) return;
      lastText.set(el, txt);
      tickerize(el, txt);
    });
    obs.observe(el, { childList: true, characterData: true, subtree: true });
  }
  TICK_TARGETS.forEach(id => watchTicker(document.getElementById(id)));

  /* ── 2. Field-lock glow on manual booking form ─────────────────── */
  const lockFields = ['mb_name','mb_email','mb_phone','mb_svc','mb_stf','mb_date','mb_time'];
  lockFields.forEach(id => {
    const el = document.getElementById(id); if (!el) return;
    function lock() {
      if (!el.value) return;
      const wrap = el.closest('.field'); if (!wrap) return;
      wrap.classList.remove('sp-locked'); void wrap.offsetWidth; wrap.classList.add('sp-locked');
    }
    el.addEventListener('change', lock);
    el.addEventListener('blur', lock);
  });

  /* ── 3. Live time tag in overview eyebrow ──────────────────────── */
  const ovSub = document.getElementById('ov_date');
  if (ovSub) {
    let originalText = '';
    function liveTime() {
      const d = new Date();
      const pad = n => String(n).padStart(2,'0');
      const hhmm = pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
      if (!originalText || originalText === '—') originalText = ovSub.textContent.replace(/\s·\s\d{2}:\d{2}:\d{2}$/, '');
      // Don't overwrite if the date string hasn't been populated by app.js yet
      if (ovSub.textContent && ovSub.textContent !== '—') {
        const base = ovSub.textContent.replace(/\s·\s\d{2}:\d{2}:\d{2}$/, '');
        ovSub.textContent = base + ' · ' + hhmm;
      }
    }
    setInterval(liveTime, 1000);
    setTimeout(liveTime, 1200); // let app.js populate first
  }
})();
