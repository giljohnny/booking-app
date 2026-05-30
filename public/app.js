/* =============================================================================
   app.js — Shared utilities for the booking app shell
   v2: toast queue, in-app notification bell, modern animations, desktop fix
   ============================================================================= */

// ── Language ──────────────────────────────────────────────────────────────────
var LANG = localStorage.getItem('lang') || 'en';

var FLAG_GB = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 30">' +
  '<clipPath id="t"><path d="M30 15h30v15zv15H0zH0V0zV0h30z"/></clipPath>' +
  '<path d="M0 0v30h60V0z" fill="#012169"/>' +
  '<path d="M0 0l60 30m0-30L0 30" stroke="#fff" stroke-width="6"/>' +
  '<path d="M0 0l60 30m0-30L0 30" clip-path="url(#t)" stroke="#C8102E" stroke-width="4"/>' +
  '<path d="M30 0v30M0 15h60" stroke="#fff" stroke-width="10"/>' +
  '<path d="M30 0v30M0 15h60" stroke="#C8102E" stroke-width="6"/>' +
  '</svg>';

var FLAG_GR = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 27 18">' +
  '<rect width="27" height="18" fill="#0D5EAF"/>' +
  '<rect width="27" height="2" y="2" fill="#fff"/>' +
  '<rect width="27" height="2" y="6" fill="#fff"/>' +
  '<rect width="27" height="2" y="10" fill="#fff"/>' +
  '<rect width="27" height="2" y="14" fill="#fff"/>' +
  '<rect width="10" height="10" fill="#0D5EAF"/>' +
  '<rect width="10" height="2" y="4" fill="#fff"/>' +
  '<rect x="4" width="2" height="10" fill="#fff"/>' +
  '</svg>';

function setLang(lang) {
  LANG = lang;
  window.LANG = lang;          // keep ES-module consumers in sync
  localStorage.setItem('lang', lang);
  document.querySelectorAll('[data-en]').forEach(function (el) {
    var val = lang === 'el' ? el.getAttribute('data-el') : el.getAttribute('data-en');
    if (val !== null) el.textContent = val;
  });
  document.querySelectorAll('[data-en-html]').forEach(function (el) {
    var val = lang === 'el' ? el.getAttribute('data-el-html') : el.getAttribute('data-en-html');
    if (val !== null) el.innerHTML = val;
  });
  // Localise attribute-based text (placeholder, aria-label, title)
  ['placeholder', 'aria-label', 'title'].forEach(function (attr) {
    document.querySelectorAll('[data-en-' + attr + ']').forEach(function (el) {
      var val = el.getAttribute('data-' + lang + '-' + attr);
      if (val !== null) el.setAttribute(attr, val);
    });
  });
  document.querySelectorAll('.lang-btn').forEach(function (btn) {
    btn.innerHTML = lang === 'en' ? FLAG_GR : FLAG_GB;
  });
  document.documentElement.setAttribute('lang', lang);
  document.dispatchEvent(new Event('langchanged'));
}
(function () {
  // Always run setLang on init so any bilingual default text in the HTML
  // gets normalised to a single language right away — even for EN visitors.
  setLang(LANG);
})();

// ── i18n helper ───────────────────────────────────────────────────────────
// t(en, el) — returns the right string for the current language.
// Logs a warning if a translation is missing so devs can find gaps.
function t(en, el) {
  if (LANG === 'el' && (el === undefined || el === null || el === '')) {
    console.warn('[i18n] Missing EL translation for:', en);
    return en; // fallback to EN
  }
  if (LANG === 'en' && (en === undefined || en === null || en === '')) {
    console.warn('[i18n] Missing EN translation for:', el);
    return el; // fallback to EL
  }
  return LANG === 'el' ? el : en;
}

// setLangText(el, en, el_) — set both textContent AND data-en/data-el so
// the global DOM walker in setLang() can re-translate this element on
// future language toggles without the page needing its own listener.
function setLangText(el, en, el_) {
  if (!el) return;
  el.setAttribute('data-en', en);
  el.setAttribute('data-el', el_);
  el.textContent = LANG === 'el' ? el_ : en;
}
window.t = t;
window.setLangText = setLangText;
// Explicit exports for ES modules — top-level `var`/`function` in a classic
// script become globals implicitly, but explicit is safer (strict-mode hosts,
// future migrations, IDE tooling, etc.).
window.setLang = setLang;
window.LANG    = LANG;          // initial value; setLang() updates window.LANG
window.FLAG_GB = FLAG_GB;
window.FLAG_GR = FLAG_GR;

// ── API helper ─────────────────────────────────────────────────────────────
// 15-second timeout so the UI never spins forever on a hung request.
// Sends an x-csrf-token header (read from the csrf_token cookie set by the
// server) on every state-changing request. The server enforces double-submit.
// Parses document.cookie by splitting on `;` and trimming, which is robust to
// whether browsers/proxies separate pairs with `; ` (the usual form) or just
// `;`. Avoids constructing a RegExp from the cookie name entirely.
function _readCookie(name) {
  var raw = document.cookie || '';
  if (!raw) return '';
  var parts = raw.split(';');
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i];
    var eq = p.indexOf('=');
    if (eq < 0) continue;
    var k = p.slice(0, eq).trim();
    if (k === name) {
      try { return decodeURIComponent(p.slice(eq + 1).trim()); }
      catch (_e) { return p.slice(eq + 1).trim(); }
    }
  }
  return '';
}
function api(method, url, body) {
  var opts = { method: method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' } };
  // Attach CSRF token on writes; cheap to send unconditionally.
  if (method && method.toUpperCase() !== 'GET' && method.toUpperCase() !== 'HEAD') {
    var tok = _readCookie('csrf_token');
    if (tok) opts.headers['x-csrf-token'] = tok;
  }
  if (body !== undefined) opts.body = JSON.stringify(body);

  var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  if (ctrl) opts.signal = ctrl.signal;
  var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 15000) : null;

  return fetch(url, opts).then(function (res) {
    if (timer) clearTimeout(timer);
    return res.text().then(function (txt) {
      var data;
      try { data = txt ? JSON.parse(txt) : {}; }
      catch (e) { data = { error: 'Server error (invalid response).' }; }
      return { ok: res.ok, status: res.status, data: data };
    });
  }).catch(function (err) {
    if (timer) clearTimeout(timer);
    console.error('api error:', method, url, err);
    var msg = (err && err.name === 'AbortError')
      ? 'Request timed out. Please try again.'
      : 'Network error. Please check your connection.';
    return { ok: false, status: 0, data: { error: msg } };
  });
}
window.api = api;             // expose for ES-module consumers

// ── Toast queue (prevents stacking) ───────────────────────────────────────
var _toastQueue = [];
var _toastActive = false;
function toast(msg, kind) {
  _toastQueue.push({ msg: msg, kind: kind || 'ok' });
  if (!_toastActive) _nextToast();
}
window.toast = toast;         // expose for ES-module consumers
function _nextToast() {
  if (!_toastQueue.length) { _toastActive = false; return; }
  _toastActive = true;
  var item = _toastQueue.shift();
  var el = document.createElement('div');
  el.className = 'banner banner-' + item.kind;
  el.style.cssText = [
    'position:fixed',
    'bottom:calc(64px + env(safe-area-inset-bottom) + 14px)',
    'left:50%',
    'transform:translateX(-50%) translateY(8px)',
    'z-index:9999',
    'min-width:220px',
    'max-width:calc(100vw - 2rem)',
    'text-align:center',
    'pointer-events:none',
    'opacity:0',
    'transition:opacity 0.22s ease, transform 0.22s ease',
    'margin:0',
    'box-shadow:0 4px 20px rgba(0,0,0,0.12)',
  ].join(';');
  el.textContent = item.msg;
  document.body.appendChild(el);
  requestAnimationFrame(function () {
    requestAnimationFrame(function () {
      el.style.opacity = '1';
      el.style.transform = 'translateX(-50%) translateY(0)';
    });
  });
  setTimeout(function () {
    el.style.opacity = '0';
    el.style.transform = 'translateX(-50%) translateY(8px)';
    setTimeout(function () {
      if (el.parentNode) el.parentNode.removeChild(el);
      _nextToast();
    }, 260);
  }, 2400);
}

// ── In-app notification system ─────────────────────────────────────────────
var _notifStore = JSON.parse(localStorage.getItem('app_notifs') || '[]');
var _notifListeners = [];

function _saveNotifs() { localStorage.setItem('app_notifs', JSON.stringify(_notifStore.slice(-40))); }

function pushNotif(opts) {
  // opts: { title, body, kind:'ok'|'info'|'warn'|'err', url? }
  var n = { id: Date.now() + Math.random(), ts: Date.now(), read: false,
    title: opts.title || '', body: opts.body || '', kind: opts.kind || 'info', url: opts.url || null };
  _notifStore.unshift(n);
  _saveNotifs();
  _notifListeners.forEach(function (fn) { fn(); });
  _updateBell();
}
window.pushNotif = pushNotif;

function _unreadCount() { return _notifStore.filter(function (n) { return !n.read; }).length; }

function _updateBell() {
  var badge = document.getElementById('_notifBadge');
  if (!badge) return;
  var count = _unreadCount();
  badge.textContent = count > 9 ? '9+' : count;
  badge.style.display = count > 0 ? 'flex' : 'none';
}

function _buildNotifPanel() {
  var existing = document.getElementById('_notifPanel');
  if (existing) { existing.remove(); return; }

  // Mark all read
  _notifStore.forEach(function (n) { n.read = true; });
  _saveNotifs();
  _updateBell();

  var panel = document.createElement('div');
  panel.id = '_notifPanel';
  panel.style.cssText = [
    'position:fixed', 'top:calc(var(--top-h, 60px) + env(safe-area-inset-top) + 4px)',
    'right:8px', 'width:min(340px, calc(100vw - 16px))',
    'background:#f3f1ec', 'border-radius:0',
    'border:1px solid #b8893d',
    'box-shadow:0 12px 40px rgba(28,20,50,0.25)',
    'z-index:200', 'overflow:hidden',
    'animation:_notifSlide 0.2s ease-out',
  ].join(';');

  var style = document.createElement('style');
  style.textContent = '@keyframes _notifSlide{from{opacity:0;transform:translateY(-10px)}to{opacity:1;transform:none}}';
  document.head.appendChild(style);

  var hdr = document.createElement('div');
  hdr.style.cssText = 'padding:0.9rem 1rem 0.7rem;border-bottom:1px solid rgba(184,137,61,0.4);display:flex;justify-content:space-between;align-items:center;background:#2c2156;color:#f3f1ec';
  hdr.innerHTML = '<span style="font-family:\'Geist\', sans-serif;font-size:1.15rem;letter-spacing:.14em">' +
    t('Notifications', 'Ειδοποιήσεις') + '</span>' +
    '<button id="_notifClose" style="color:rgba(243,234,212,0.7);font-size:1.1rem;background:none;border:none;cursor:pointer;padding:0 0.2rem">✕</button>';

  var body = document.createElement('div');
  body.style.cssText = 'max-height:380px;overflow-y:auto;overscroll-behavior:contain';

  if (!_notifStore.length) {
    body.innerHTML = '<p style="padding:1.4rem;text-align:center;color:#7b6e8a;font-size:0.85rem">' +
      t('No notifications yet.', 'Δεν υπάρχουν ειδοποιήσεις.') + '</p>';
  } else {
    _notifStore.forEach(function (n) {
      var item = document.createElement('div');
      var kindColors = { ok: '#5b7a3e', info: '#4a3a86', warn: '#b8893d', err: '#a83232' };
      var color = kindColors[n.kind] || '#4a3a86';
      var ago = _timeAgo(n.ts);
      item.style.cssText = 'padding:0.8rem 1rem;border-bottom:1px solid rgba(28,20,50,0.08);cursor:' + (n.url ? 'pointer' : 'default') + ';background:#fafaf6';
      item.innerHTML = '<div style="display:flex;gap:0.6rem;align-items:flex-start">' +
        '<div style="width:8px;height:8px;border-radius:50%;background:' + color + ';margin-top:5px;flex-shrink:0"></div>' +
        '<div style="flex:1;min-width:0">' +
        '<div style="font-family:\'Geist\', sans-serif;font-size:1.05rem;color:#1c1432">' + _escHtml(n.title) + '</div>' +
        (n.body ? '<div style="font-size:0.8rem;color:#7b6e8a;margin-top:2px">' + _escHtml(n.body) + '</div>' : '') +
        '<div style="font-family:\'Geist Mono\',monospace;font-size:0.65rem;color:#a89cb4;margin-top:4px;letter-spacing:0.08em">' + ago + '</div>' +
        '</div></div>';
      if (n.url) item.addEventListener('click', function () { location.href = n.url; });
      body.appendChild(item);
    });

    var clearBtn = document.createElement('button');
    clearBtn.style.cssText = 'width:100%;padding:0.7rem;text-align:center;font-family:\'Geist Mono\',monospace;font-size:0.7rem;letter-spacing:0.18em;text-transform:uppercase;color:#7b6e8a;border:none;background:#f3f1ec;cursor:pointer;border-top:1px solid rgba(28,20,50,0.08)';
    clearBtn.textContent = t('Clear all', 'Εκκαθάριση');
    clearBtn.addEventListener('click', function () {
      _notifStore.length = 0; _saveNotifs(); panel.remove(); _updateBell();
    });
    body.appendChild(clearBtn);
  }

  panel.appendChild(hdr);
  panel.appendChild(body);
  document.body.appendChild(panel);

  document.getElementById('_notifClose').addEventListener('click', function () { panel.remove(); });
  // If the user toggles language while the panel is open, rebuild it.
  var _panelLangHandler = function () {
    if (document.getElementById('_notifPanel')) {
      panel.remove();
      _buildNotifPanel();
    }
    document.removeEventListener('langchanged', _panelLangHandler);
  };
  document.addEventListener('langchanged', _panelLangHandler);
  setTimeout(function () {
    document.addEventListener('click', function _outside(e) {
      if (!panel.contains(e.target) && e.target.id !== '_notifBell') {
        panel.remove();
        document.removeEventListener('click', _outside);
        document.removeEventListener('langchanged', _panelLangHandler);
      }
    });
  }, 100);
}

function _timeAgo(ts) {
  var diff = Math.floor((Date.now() - ts) / 1000);
  if (diff < 60) return t('Just now', 'Μόλις τώρα');
  if (diff < 3600) return Math.floor(diff / 60) + (t(' min ago', ' λεπτά πριν'));
  if (diff < 86400) return Math.floor(diff / 3600) + (t(' h ago', ' ώρες πριν'));
  return Math.floor(diff / 86400) + (t(' d ago', ' μέρες πριν'));
}
function _escHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

// ── Top bar ───────────────────────────────────────────────────────────────────
window.renderTopbar = function (bizName) {
  var bar = document.createElement('nav');
  bar.className = 'topbar';

  var titleEl = document.createElement('span');
  titleEl.className = 'topbar-title';
  titleEl.textContent = (bizName || 'YOUR BUSINESS').toUpperCase();

  var actions = document.createElement('div');
  actions.className = 'topbar-actions';
  /* theme.js looks for this attribute and docks its toggle button inline
     instead of injecting a fixed floating button that would overlap the
     bell and the language flag. */
  actions.setAttribute('data-theme-host', '');

  // Notification bell
  var bellWrap = document.createElement('div');
  bellWrap.style.cssText = 'position:relative;display:flex;align-items:center';
  var bell = document.createElement('button');
  bell.id = '_notifBell';
  bell.setAttribute('aria-label', 'Notifications');
  bell.style.cssText = 'background:none;border:none;color:rgba(255,255,255,0.75);cursor:pointer;padding:4px;display:flex;align-items:center;justify-content:center;border-radius:6px;transition:color 0.15s';
  bell.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M18 8a6 6 0 00-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 01-3.46 0"/></svg>';

  var badge = document.createElement('span');
  badge.id = '_notifBadge';
  badge.style.cssText = [
    'position:absolute', 'top:-4px', 'right:-4px',
    'background:#b8893d', 'color:#1c1432',
    'border-radius:99px', 'min-width:16px', 'height:16px',
    'font-family:"Geist Mono", monospace',
    'font-size:0.6rem', 'font-weight:700',
    'display:none', 'align-items:center', 'justify-content:center',
    'pointer-events:none', 'padding:0 3px',
  ].join(';');
  badge.textContent = '0';
  bellWrap.appendChild(bell);
  bellWrap.appendChild(badge);
  bell.addEventListener('click', function (e) { e.stopPropagation(); _buildNotifPanel(); });
  _notifListeners.push(_updateBell);
  _updateBell();

  // Language toggle
  var langBtn = document.createElement('button');
  langBtn.className = 'lang-btn';
  langBtn.setAttribute('aria-label', 'Switch language');
  langBtn.innerHTML = LANG === 'en' ? FLAG_GR : FLAG_GB;
  langBtn.addEventListener('click', function () {
    setLang(LANG === 'en' ? 'el' : 'en');
  });

  actions.appendChild(bellWrap);
  actions.appendChild(langBtn);
  bar.appendChild(titleEl);
  bar.appendChild(actions);

  var firstChild = document.body.firstChild;
  document.body.insertBefore(bar, firstChild);

  if (!bizName || bizName === 'YOUR BUSINESS' || bizName === '\u00A0') {
    api('GET', '/api/config/public').then(function (r) {
      if (r.ok && r.data && r.data.businessName) {
        titleEl.textContent = r.data.businessName.toUpperCase();
        document.title = r.data.businessName;
      }
    });
  }
};

// ── Bottom tab nav ────────────────────────────────────────────────────────────
window.renderTabnav = function (active) {
  var tabs = [
    { id: 'home', href: '/home', en: 'Home', el: 'Αρχική',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M3 12L12 3l9 9"/><path d="M9 21V12h6v9"/></svg>' },
    { id: 'book', href: '/book', en: 'Book', el: 'Κράτηση',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/><path d="M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01"/></svg>' },
    { id: 'mine', href: '/my-bookings', en: 'Bookings', el: 'Κρατήσεις',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/></svg>' },
    { id: 'rewards', href: '/rewards', en: 'Rewards', el: 'Επαθλα',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>' },
    { id: 'account', href: '/account', en: 'Account', el: 'Λογαριασμός',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><circle cx="12" cy="8" r="4"/><path d="M4 20c0-4 3.6-7 8-7s8 3 8 7"/></svg>' },
  ];

  var nav = document.createElement('nav');
  nav.className = 'tabnav';
  tabs.forEach(function (t) {
    var a = document.createElement('a');
    a.href = t.href;
    a.className = 'tab' + (t.id === active ? ' on' : '');
    var iconWrap = document.createElement('span');
    iconWrap.className = 'tab-icon-wrap';
    iconWrap.innerHTML = t.icon + '<span class="tab-dot"></span>';
    var label = document.createElement('span');
    label.setAttribute('data-en', t.en);
    label.setAttribute('data-el', t.el);
    label.textContent = LANG === 'el' ? t.el : t.en;
    a.appendChild(iconWrap);
    a.appendChild(label);
    nav.appendChild(a);
  });
  document.body.appendChild(nav);
};

/* =============================================================================
   Auth modal — opens when an unauthenticated user clicks any link to /book.
   Lives here (not in book.html) so every page that uses renderTabnav gets it
   for free. Mirrors the standalone /login page (email/password + register +
   Google) without leaving the current page.
   ============================================================================= */
(function () {
  // Cache the user-info check across the session so we don't pummel /api/me
  // on every Book click. null = unknown (not checked yet), false = logged out,
  // object = the user row.
  var _meCache = null;
  var _meInflight = null;
  // Invalidate the session cache whenever the tab regains focus or visibility
  // changes — prevents a stale "logged in" cache from letting a user through
  // protected flows after they signed out in another tab.
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') _meCache = null;
  });
  window.addEventListener('focus', function () { _meCache = null; });
  // Expose an invalidator so other modules can clear it explicitly (logout, etc).
  window.invalidateMeCache = function () { _meCache = null; };

  function checkMe() {
    if (_meCache !== null) return Promise.resolve(_meCache);
    if (_meInflight) return _meInflight;
    _meInflight = window.api('GET', '/api/me').then(function (r) {
      _meInflight = null;
      _meCache = r.ok ? r.data : false;
      return _meCache;
    }).catch(function () {
      _meInflight = null;
      _meCache = false;
      return false;
    });
    return _meInflight;
  }

  // Build the modal lazily — only the first time someone clicks Book while
  // not signed in. Saves on every page load that never opens it.
  function buildModal() {
    if (document.getElementById('authModalBg')) return;
    var html =
      '<div id="authModalBg" class="auth-modal-bg" role="dialog" aria-modal="true" aria-labelledby="authModalTitle">' +
        '<div class="auth-modal">' +
          '<button class="auth-modal-close" id="authModalClose" aria-label="Close">×</button>' +
          '<div class="auth-modal-head">' +
            '<h2 id="authModalTitle" data-en="Sign in to book" data-el="Συνδεθείτε για κράτηση">Sign in to book</h2>' +
            '<p class="muted" data-en="Sign in or create an account to continue." data-el="Συνδεθείτε ή δημιουργήστε λογαριασμό για να συνεχίσετε.">Sign in or create an account to continue.</p>' +
          '</div>' +
          '<div class="auth-tabs">' +
            '<button class="auth-tab on" id="amTabLogin" data-en="Sign In" data-el="Σύνδεση">Sign In</button>' +
            '<button class="auth-tab"    id="amTabReg"   data-en="Register" data-el="Εγγραφή">Register</button>' +
          '</div>' +
          '<div id="amErr" class="banner banner-err" style="display:none"></div>' +
          '<div id="amLoginForm">' +
            '<div class="field"><label data-en="Email" data-el="Email">Email</label>' +
              '<input type="email" id="amLoginEmail" autocomplete="email"></div>' +
            '<div class="field"><label data-en="Password" data-el="Κωδικός">Password</label>' +
              '<input type="password" id="amLoginPass" autocomplete="current-password"></div>' +
            '<button class="btn" id="amLoginBtn" data-en="Sign In" data-el="Σύνδεση">Sign In</button>' +
            '<div style="text-align:center;margin-top:0.7rem">' +
              '<a href="/forgot-password" style="font-family:var(--mono);font-size:0.72rem;color:var(--mu);letter-spacing:0.06em;border-bottom:1px solid var(--line);padding-bottom:1px" ' +
                 'data-en="Forgot password?" data-el="Ξεχάσατε τον κωδικό;">Forgot password?</a>' +
            '</div>' +
          '</div>' +
          '<div id="amRegForm" style="display:none">' +
            '<div class="field"><label data-en="Name" data-el="Όνομα">Name</label>' +
              '<input type="text" id="amRegName" autocomplete="name"></div>' +
            '<div class="field"><label data-en="Email" data-el="Email">Email</label>' +
              '<input type="email" id="amRegEmail" autocomplete="email"></div>' +
            '<div class="field"><label data-en="Phone" data-el="Τηλέφωνο">Phone</label>' +
              '<input type="tel" id="amRegPhone" autocomplete="tel" placeholder="+30 ..."></div>' +
            '<div class="field"><label data-en="Password (8+ characters)" data-el="Κωδικός (8+ χαρακτήρες)">Password (8+ characters)</label>' +
              '<input type="password" id="amRegPass" autocomplete="new-password"></div>' +
            '<label style="display:flex;align-items:flex-start;gap:0.5rem;margin:0.6rem 0 0.2rem;font-size:0.82rem;color:var(--mu);cursor:pointer">' +
              '<input type="checkbox" id="amRegMarketing" style="margin-top:3px;width:18px;height:18px;flex-shrink:0">' +
              '<span data-en="I\'d like to receive offers, coupons, and news via email/SMS" ' +
                    'data-el="Θέλω να λαμβάνω προσφορές, κουπόνια και νέα μέσω email/SMS">' +
              "I'd like to receive offers, coupons, and news via email/SMS</span>" +
            '</label>' +
            '<button class="btn" id="amRegBtn" data-en="Create Account" data-el="Δημιουργία">Create Account</button>' +
          '</div>' +
          '<div class="divider"><span data-en="or" data-el="ή">or</span></div>' +
          '<button class="btn btn-google" id="amGoogleBtn">' +
            '<svg width="16" height="16" viewBox="0 0 24 24"><path fill="#4285F4" d="M21.35 11.1H12v3.8h5.35c-.5 2.4-2.4 3.85-5.35 3.85a6.45 6.45 0 1 1 0-12.9c1.6 0 3.05.6 4.15 1.55l2.85-2.85A10.4 10.4 0 0 0 12 1.5a10.5 10.5 0 1 0 0 21c5.95 0 10-4.2 10-10.2 0-.65-.05-1.25-.15-1.85z"/></svg>' +
            '<span data-en="Continue with Google" data-el="Συνέχεια με Google">Continue with Google</span>' +
          '</button>' +
        '</div>' +
      '</div>';
    var wrap = document.createElement('div');
    wrap.innerHTML = html;
    document.body.appendChild(wrap.firstChild);
    injectAuthModalStyles();
    wireAuthModal();
  }

  // Styles are injected once so book.html doesn't need to import anything new.
  // Reuses the existing auth-tab / btn / field classes from app.css.
  function injectAuthModalStyles() {
    if (document.getElementById('authModalStyles')) return;
    var css =
      '.auth-modal-bg { position: fixed; inset: 0; background: rgba(28,20,50,0.6);' +
        ' z-index: 200; display: none; align-items: flex-start; justify-content: center;' +
        ' padding: 1rem; overflow-y: auto;' +
        ' animation: amFade .18s ease both; }' +
      '.auth-modal-bg.on { display: flex; }' +
      '@keyframes amFade { from { opacity: 0; } to { opacity: 1; } }' +
      '.auth-modal { background: var(--paper); border: 1px solid var(--gold);' +
        ' width: 100%; max-width: 440px; margin-top: 4vh; margin-bottom: 4vh;' +
        ' padding: 1.6rem 1.4rem 1.4rem; box-shadow: 0 24px 80px rgba(0,0,0,0.4);' +
        ' position: relative;' +
        ' animation: amSlide .22s cubic-bezier(.22,.68,0,1.15) both; }' +
      '@keyframes amSlide { from { transform: translateY(20px); opacity: 0; } to { transform: none; opacity: 1; } }' +
      '.auth-modal-close { position: absolute; top: 0.6rem; right: 0.8rem;' +
        ' background: none; border: none; font-size: 1.6rem; color: var(--mu);' +
        ' cursor: pointer; line-height: 1; padding: 0.3rem 0.5rem; }' +
      '.auth-modal-close:hover { color: var(--ink); }' +
      '.auth-modal-head { margin-bottom: 1rem; padding-right: 1.5rem; }' +
      '.auth-modal-head h2 { font-family: var(--serif); font-size: 1.5rem;' +
        ' font-weight: 400; letter-spacing: -0.005em; margin-bottom: 0.3rem; }' +
      '.auth-modal-head p { font-size: 0.88rem; }' +
      '.auth-modal .auth-tabs { display: flex; gap: 0; margin-bottom: 1rem;' +
        ' border-bottom: 1px solid var(--line); }' +
      '.auth-modal .auth-tab { flex: 1; padding: 0.6rem; background: none;' +
        ' border: none; border-bottom: 2px solid transparent; margin-bottom: -1px;' +
        ' font-family: var(--serif); font-size: 1rem; color: var(--mu); cursor: pointer; }' +
      '.auth-modal .auth-tab.on { color: var(--ink); border-bottom-color: var(--gold); font-style: italic; }' +
      '.auth-modal .divider { text-align: center; margin: 1rem 0;' +
        ' font-family: var(--mono); font-size: 0.66rem; letter-spacing: 0.18em;' +
        ' color: var(--mu); text-transform: uppercase; position: relative; }' +
      '.auth-modal .divider::before, .auth-modal .divider::after { content: "";' +
        ' position: absolute; top: 50%; width: 30%; height: 1px; background: var(--line); }' +
      '.auth-modal .divider::before { left: 0; }' +
      '.auth-modal .divider::after  { right: 0; }' +
      '.auth-modal .btn-google { background: var(--cardBg); color: var(--ink);' +
        ' border: 1px solid var(--lineHard); display: flex; align-items: center;' +
        ' justify-content: center; gap: 0.5rem; }' +
      '.auth-modal .btn-google:hover { border-color: var(--ink); }';
    var style = document.createElement('style');
    style.id = 'authModalStyles';
    style.textContent = css;
    document.head.appendChild(style);
  }

  function wireAuthModal() {
    var bg          = document.getElementById('authModalBg');
    var closeBtn    = document.getElementById('authModalClose');
    var tabLogin    = document.getElementById('amTabLogin');
    var tabReg      = document.getElementById('amTabReg');
    var loginForm   = document.getElementById('amLoginForm');
    var regForm     = document.getElementById('amRegForm');
    var errBox      = document.getElementById('amErr');
    var loginBtn    = document.getElementById('amLoginBtn');
    var regBtn      = document.getElementById('amRegBtn');
    var googleBtn   = document.getElementById('amGoogleBtn');

    function showErrLang(en, el) { window.setLangText(errBox, en, el); errBox.style.display = 'flex'; }
    function showErr(msg) { errBox.textContent = msg; errBox.removeAttribute('data-en'); errBox.removeAttribute('data-el'); errBox.style.display = 'flex'; }
    function hideErr() { errBox.style.display = 'none'; }

    tabLogin.addEventListener('click', function () {
      tabLogin.classList.add('on'); tabReg.classList.remove('on');
      loginForm.style.display = 'block'; regForm.style.display = 'none';
      hideErr();
    });
    tabReg.addEventListener('click', function () {
      tabReg.classList.add('on'); tabLogin.classList.remove('on');
      regForm.style.display = 'block'; loginForm.style.display = 'none';
      hideErr();
    });

    closeBtn.addEventListener('click', closeModal);
    bg.addEventListener('click', function (e) { if (e.target === bg) closeModal(); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && bg.classList.contains('on')) closeModal();
    });

    loginBtn.addEventListener('click', function () {
      hideErr();
      var e  = document.getElementById('amLoginEmail').value.trim();
      var pw = document.getElementById('amLoginPass').value;
      if (!e || !pw) return showErrLang('All fields required.', 'Συμπληρώστε όλα τα πεδία.');
      loginBtn.disabled = true;
      window.api('POST', '/auth/login', { email: e, password: pw }).then(function (r) {
        loginBtn.disabled = false;
        if (r.ok) {
          _meCache = null; // force refresh on next checkMe
          location.href = r.data.redirect || '/book';
        } else showErr(r.data.error || 'Sign-in failed');
      });
    });

    regBtn.addEventListener('click', function () {
      hideErr();
      var n  = document.getElementById('amRegName').value.trim();
      var e  = document.getElementById('amRegEmail').value.trim();
      var ph = document.getElementById('amRegPhone').value.trim();
      var pw = document.getElementById('amRegPass').value;
      var mc = document.getElementById('amRegMarketing').checked;
      if (!n || !e || !pw) return showErrLang('All fields required.', 'Συμπληρώστε όλα τα πεδία.');
      if (pw.length < 8)   return showErrLang('Password must be 8+ characters.', 'Ο κωδικός πρέπει να έχει 8+ χαρακτήρες.');
      regBtn.disabled = true;
      window.api('POST', '/auth/register', { name: n, email: e, password: pw, phone: ph, marketingConsent: mc }).then(function (r) {
        regBtn.disabled = false;
        if (r.ok) {
          _meCache = null;
          location.href = r.data.redirect || '/book';
        } else showErr(r.data.error || 'Registration failed');
      });
    });

    googleBtn.addEventListener('click', function () {
      location.href = '/auth/google?redirect=' + encodeURIComponent('/book');
    });
  }

  var _authRelease = null;
  function openModal() {
    buildModal();
    var bg = document.getElementById('authModalBg');
    bg.classList.add('on');
    // Re-run language sync so freshly-injected labels show the right language.
    if (typeof window.setLang === 'function') window.setLang(LANG);
    if (window.openModalA11y) _authRelease = window.openModalA11y(bg, { onEscape: closeModal });
  }

  function closeModal() {
    var bg = document.getElementById('authModalBg');
    if (bg) bg.classList.remove('on');
    if (_authRelease) { _authRelease(); _authRelease = null; }
  }

  // Delegate clicks at the document level so we catch the tabnav link, the
  // homepage hero, AND any future page that links to /book — without each
  // page having to opt in. Only intercepts left-click without modifier keys
  // (so Cmd/Ctrl+click still opens /book in a new tab as expected).
  document.addEventListener('click', function (e) {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target.closest('a');
    if (!a) return;
    var href = a.getAttribute('href');
    if (!href) return;
    // Match `/book` and `/book?...` and `/book#...` but not `/booking-anything-else`.
    if (!/^\/book(?:[/?#]|$)/.test(href)) return;
    // Don't intercept if already on /book (clicking the tab while on it).
    if (location.pathname === '/book') return;
    // Don't intercept opt-outs.
    if (a.hasAttribute('data-no-auth-modal')) return;

    e.preventDefault();
    checkMe().then(function (me) {
      if (me) location.href = href;        // already signed in — just go
      else    openModal();                  // not signed in — open the modal
    });
  });

  // Expose for pages that want to trigger it programmatically.
  window.openAuthModal = openModal;
})();

// ── Modal a11y helper ────────────────────────────────────────────────────────
// Traps Tab focus inside the modal and restores focus to the trigger on close.
// Page code is responsible for show/hide; this only manages focus + Esc.
// Returns a release() function. Call openModalA11y on show, then release() on hide.
(function () {
  // Version marker — lets us verify in the live browser console that the
  // newest app.js is loaded. Hard-refresh + check `window.__modalA11yVersion`.
  window.__modalA11yVersion = '2026-05-30-v4-tabindex-sweep';
  console.log('[a11y] openModalA11y ready —', window.__modalA11yVersion);

  var FOCUSABLE = 'a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),[tabindex]:not([tabindex="-1"])';

  // Bulletproof outer protection: mark all body siblings as `inert` AND
  // strip every focusable outside the modal from the tab order by setting
  // tabindex="-1". inert covers modern browsers; the tabindex sweep covers
  // anything older, weird custom elements, and any inert-not-respected case.
  function lockOutsideTab(modalEl) {
    var prevInert = [];
    var prevTabIdx = [];
    var kids = document.body.children;
    for (var i = 0; i < kids.length; i++) {
      var el = kids[i];
      if (el === modalEl || el.contains(modalEl) || modalEl.contains(el)) continue;
      prevInert.push({ el: el, wasInert: el.hasAttribute('inert') });
      try { el.inert = true; } catch (e) { el.setAttribute('inert', ''); }
    }
    // Sweep every focusable in the document and yank it out of the tab order
    // unless it lives inside the modal. Captures the previous tabindex so we
    // can restore exactly on close.
    var outside = document.querySelectorAll(FOCUSABLE);
    for (var j = 0; j < outside.length; j++) {
      var node = outside[j];
      if (modalEl.contains(node)) continue;
      prevTabIdx.push({ el: node, prev: node.getAttribute('tabindex') });
      node.setAttribute('tabindex', '-1');
    }
    return function restore() {
      prevInert.forEach(function (p) {
        if (p.wasInert) return;
        try { p.el.inert = false; } catch (e) { p.el.removeAttribute('inert'); }
      });
      prevTabIdx.forEach(function (p) {
        if (p.prev === null) p.el.removeAttribute('tabindex');
        else p.el.setAttribute('tabindex', p.prev);
      });
    };
  }

  window.openModalA11y = function (modalEl, opts) {
    if (!modalEl) return function () {};
    opts = opts || {};
    var prevFocus = document.activeElement;
    var releaseInert = lockOutsideTab(modalEl);

    function getNodes() {
      return Array.prototype.slice.call(modalEl.querySelectorAll(FOCUSABLE));
    }
    function onKey(e) {
      if (e.key === 'Escape' && opts.onEscape) {
        e.preventDefault();
        opts.onEscape();
        return;
      }
      if (e.key !== 'Tab') return;
      var nodes = getNodes();
      if (!nodes.length) { e.preventDefault(); return; }
      var first = nodes[0], last = nodes[nodes.length - 1];
      var active = document.activeElement;
      var inside = modalEl.contains(active);
      // If focus is currently outside the modal (could happen if focus drifted
      // to the body before the initial-focus rAF, or browser chrome moved it),
      // pull it back to the boundary instead of letting Tab roam.
      if (!inside) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }
      if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
    }
    document.addEventListener('keydown', onKey, true);
    // Focus the first focusable element on open. Two rAFs ensure the modal
    // has finished its open animation/transition and is actually in the
    // accessibility tree before we try to focus.
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        var nodes = getNodes();
        if (nodes.length) {
          try { nodes[0].focus({ preventScroll: false }); } catch (e) {}
        } else if (typeof modalEl.focus === 'function') {
          try { modalEl.focus(); } catch (e) {}
        }
      });
    });
    return function release() {
      document.removeEventListener('keydown', onKey, true);
      releaseInert();
      if (prevFocus && typeof prevFocus.focus === 'function') {
        try { prevFocus.focus(); } catch (e) {}
      }
    };
  };
})();
