// theme.js — site-wide light/dark switch.
// Two responsibilities:
//   1) Read the saved preference and stamp `<html data-theme="light|dark">`
//      BEFORE the first paint, so the CSS variable swap takes effect with
//      no flash-of-wrong-theme.
//   2) On DOMContentLoaded, inject a toggle button that flips the attribute
//      and persists the choice.
//
// Storage key: `gtbook_theme` → 'light' | 'dark' | (absent → follow OS preference).
//
// Convention: the icon shown is the CURRENT state, not the affordance.
//   sun  → "you are in light mode"   (click switches to dark)
//   moon → "you are in dark mode"    (click switches to light)
// This matches what most users (and macOS, iOS, GitHub, etc.) expect, and
// avoids the "I see a sun but the page is dark, what?" confusion.
(function () {
  var STORAGE_KEY = 'gtbook_theme';

  function readPref() {
    try {
      var v = localStorage.getItem(STORAGE_KEY);
      return v === 'dark' || v === 'light' ? v : null;
    } catch (e) { return null; }
  }
  function writePref(v) {
    try { localStorage.setItem(STORAGE_KEY, v); } catch (e) { /* ignore */ }
  }
  function currentTheme() {
    return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  }
  function setTheme(t) {
    document.documentElement.setAttribute('data-theme', t === 'dark' ? 'dark' : 'light');
  }

  // ── Init synchronously while <head> is parsed.
  // Default to OS preference when there's no saved choice — removes the
  // "why is the site light when my whole system is dark?" surprise. The
  // user's explicit toggle override is persisted in localStorage and wins.
  function osPref() {
    try {
      return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark' : 'light';
    } catch (e) { return 'light'; }
  }
  setTheme(readPref() || osPref());

  // Track OS changes for users who never set an override — keeps the page
  // in sync if they flip their system theme.
  try {
    var mq = window.matchMedia('(prefers-color-scheme: dark)');
    var onChange = function () {
      if (!readPref()) setTheme(osPref());
    };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq.addListener) mq.addListener(onChange);
  } catch (e) { /* ignore */ }

  // ── Sun / moon — current-state convention. ──────────────────────────
  var SUN  = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>';
  var MOON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79z"/></svg>';
  function iconFor(theme) { return theme === 'dark' ? MOON : SUN; }
  function labelFor(theme) { return theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'; }

  function injectButton() {
    if (document.getElementById('themeToggleBtn')) return;
    var btn = document.createElement('button');
    btn.id = 'themeToggleBtn';
    btn.type = 'button';
    btn.innerHTML = iconFor(currentTheme());
    btn.setAttribute('aria-label', labelFor(currentTheme()));
    btn.title = labelFor(currentTheme());
    btn.addEventListener('click', function () {
      var next = currentTheme() === 'dark' ? 'light' : 'dark';
      setTheme(next);
      writePref(next);
      btn.innerHTML = iconFor(next);
      btn.setAttribute('aria-label', labelFor(next));
      btn.title = labelFor(next);
    });
    var host = document.querySelector('[data-theme-host]');
    if (host) {
      btn.className = 'theme-toggle theme-toggle-inline';
      host.appendChild(btn);
    } else {
      btn.className = 'theme-toggle';
      document.body.appendChild(btn);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', injectButton);
  } else {
    injectButton();
  }
})();
