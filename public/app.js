/* =============================================================================
   app.js — Shared utilities for the booking app shell
   Provides: LANG, FLAG_GR, FLAG_GB, setLang(), api(), toast(),
             renderTopbar(), renderTabnav()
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
  localStorage.setItem('lang', lang);
  // Update all elements with data-en / data-el text
  document.querySelectorAll('[data-en]').forEach(function (el) {
    var val = lang === 'el' ? el.getAttribute('data-el') : el.getAttribute('data-en');
    if (val !== null) el.textContent = val;
  });
  // Update elements with data-en-html / data-el-html (allow HTML content)
  document.querySelectorAll('[data-en-html]').forEach(function (el) {
    var val = lang === 'el' ? el.getAttribute('data-el-html') : el.getAttribute('data-en-html');
    if (val !== null) el.innerHTML = val;
  });
  // Update lang buttons
  document.querySelectorAll('.lang-btn').forEach(function (btn) {
    btn.innerHTML = lang === 'en' ? FLAG_GR : FLAG_GB;
  });
}

// Run on load to apply saved language
(function () { if (LANG === 'el') setLang('el'); })();

// ── API helper ────────────────────────────────────────────────────────────────
// Returns { ok: bool, status: int, data: obj }
function api(method, url, body) {
  var opts = {
    method:      method,
    credentials: 'same-origin',
    headers:     { 'Content-Type': 'application/json' },
  };
  if (body !== undefined) opts.body = JSON.stringify(body);
  return fetch(url, opts).then(function (res) {
    return res.json().then(function (data) {
      return { ok: res.ok, status: res.status, data: data };
    });
  }).catch(function (err) {
    console.error('api error:', method, url, err);
    return { ok: false, status: 0, data: { error: 'Network error. Please check your connection.' } };
  });
}

// ── Toast notifications ───────────────────────────────────────────────────────
function toast(msg, kind) {
  kind = kind || 'ok';
  var el = document.createElement('div');
  el.className = 'banner banner-' + kind;
  el.style.cssText = [
    'position:fixed',
    'bottom:calc(64px + env(safe-area-inset-bottom) + 12px)',
    'left:50%',
    'transform:translateX(-50%)',
    'z-index:200',
    'min-width:200px',
    'max-width:calc(100vw - 2rem)',
    'text-align:center',
    'pointer-events:none',
    'transition:opacity 0.3s',
    'margin:0',
  ].join(';');
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(function () { el.style.opacity = '0'; }, 2200);
  setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 2600);
}

// ── Top bar ───────────────────────────────────────────────────────────────────
window.renderTopbar = function (bizName, subtitle) {
  var bar = document.createElement('nav');
  bar.className = 'topbar';

  var titleEl = document.createElement('span');
  titleEl.className = 'topbar-title';
  titleEl.textContent = (bizName || 'YOUR BUSINESS').toUpperCase();

  var actions = document.createElement('div');
  actions.className = 'topbar-actions';

  // Language toggle
  var langBtn = document.createElement('button');
  langBtn.className = 'lang-btn';
  langBtn.setAttribute('aria-label', 'Switch language');
  langBtn.innerHTML = LANG === 'en' ? FLAG_GR : FLAG_GB;
  langBtn.addEventListener('click', function () {
    setLang(LANG === 'en' ? 'el' : 'en');
    // Refresh flag on all topbar lang buttons
    document.querySelectorAll('.topbar .lang-btn').forEach(function (b) {
      b.innerHTML = LANG === 'en' ? FLAG_GR : FLAG_GB;
    });
  });
  actions.appendChild(langBtn);

  bar.appendChild(titleEl);
  bar.appendChild(actions);

  // Prepend before body content
  var firstChild = document.body.firstChild;
  document.body.insertBefore(bar, firstChild);

  // Also update document title
  if (bizName && bizName !== 'YOUR BUSINESS') {
    document.title = bizName;
  }

  // Load real business name from API (unless caller passed a real name)
  if (!bizName || bizName === 'YOUR BUSINESS') {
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
    {
      id:   'home',
      href: '/',
      en:   'Home',
      el:   'Αρχική',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" xmlns="http://www.w3.org/2000/svg"><path d="M3 12L12 3l9 9"/><path d="M9 21V12h6v9"/><path d="M3 12v9h18V12"/></svg>',
    },
    {
      id:   'book',
      href: '/book',
      en:   'Book',
      el:   'Κράτηση',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" xmlns="http://www.w3.org/2000/svg"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/><path d="M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01"/></svg>',
    },
    {
      id:   'mine',
      href: '/my-bookings',
      en:   'My Bookings',
      el:   'Κρατήσεις',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" xmlns="http://www.w3.org/2000/svg"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/></svg>',
    },
    {
      id:   'account',
      href: '/account',
      en:   'Account',
      el:   'Λογαριασμός',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" xmlns="http://www.w3.org/2000/svg"><circle cx="12" cy="8" r="4"/><path d="M4 20c0-4 3.6-7 8-7s8 3 8 7"/></svg>',
    },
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
