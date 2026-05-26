// theme.js — site-wide light/dark switch.
// Two responsibilities:
//   1) Read the saved preference (or pick a sensible default by page) and
//      stamp `<html data-theme="light|dark">` BEFORE the first paint, so the
//      CSS variable swap (app.css, staff.css) takes effect with no FOUC.
//   2) Inject a floating toggle button on DOMContentLoaded that flips the
//      attribute and persists the choice to localStorage.
//
// Storage key: `gtbook_theme` → 'light' | 'dark' | (absent = auto).
// Auto rule: staff dashboard defaults to dark, everything else to light.
(function () {
  var STORAGE_KEY = 'gtbook_theme';

  function pageDefault() {
    var p = (typeof location !== 'undefined' && location.pathname) || '';
    // Staff dashboard pages default to dark (cockpit aesthetic). Login pages
    // and the customer surface default to light (paper aesthetic).
    if (/^\/staff(\/|$)/.test(p) && !/login/i.test(p)) return 'dark';
    return 'light';
  }

  function readPref() {
    try { return localStorage.getItem(STORAGE_KEY); } catch (e) { return null; }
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

  // ── Init: applied synchronously while <head> is parsed. ────────────────
  setTheme(readPref() || pageDefault());

  // ── Button injection on DOM ready. ─────────────────────────────────────
  function injectButton() {
    if (document.getElementById('themeToggleBtn')) return;
    var btn = document.createElement('button');
    btn.id = 'themeToggleBtn';
    btn.type = 'button';
    btn.setAttribute('aria-label', 'Toggle dark mode');
    btn.title = 'Toggle dark mode';
    btn.innerHTML = svgFor(currentTheme());
    btn.addEventListener('click', function () {
      var next = currentTheme() === 'dark' ? 'light' : 'dark';
      setTheme(next);
      writePref(next);
      btn.innerHTML = svgFor(next);
    });
    // If the page provides a docked spot (e.g. staff header), attach there
    // inline; otherwise place a floating pill in the top-right corner.
    var host = document.querySelector('[data-theme-host]');
    if (host) {
      btn.className = 'theme-toggle theme-toggle-inline';
      host.appendChild(btn);
    } else {
      btn.className = 'theme-toggle';
      document.body.appendChild(btn);
    }
  }

  function svgFor(theme) {
    // Show the icon for the theme the user would switch TO (so it's the
    // affordance, not the current state).
    if (theme === 'dark') {
      // currently dark → show sun (click for light)
      return '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>';
    }
    // currently light → show moon (click for dark)
    return '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79z"/></svg>';
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', injectButton);
  } else {
    injectButton();
  }
})();
