// customers.js — customer list pane.
//
// Now renders an A-Z "dictionary" with a sticky search box and a letter
// jump-bar. The list is fetched once on tab open; filtering and grouping
// happen entirely client-side so typing is instant.
import { lang, api, escapeHtml, escapeAttr, isPlaceholderEmail } from './core.js';

// Cached full list (untouched after fetch). Filter/group derive from this.
let _allCustomers = [];

export async function loadCustomers() {
  const box = document.getElementById('custList');
  box.innerHTML = '<div class="spinner"></div>';
  const r = await api('GET', '/staff/api/customers');
  if (r.status === 401) { location.href = '/staff/login'; return; }
  if (!r.ok) {
    box.innerHTML = `<p class="muted" style="color:var(--er)">${r.data?.error || 'Failed to load.'}</p>`;
    return;
  }
  _allCustomers = Array.isArray(r.data) ? r.data : [];
  // Localize the search placeholder to match current language.
  const searchEl = document.getElementById('custSearch');
  if (searchEl) {
    const ph = lang() === 'el'
      ? 'Αναζήτηση με όνομα, email ή τηλέφωνο…'
      : 'Search by name, email or phone…';
    searchEl.placeholder = ph;
    // Bind once; re-binding on every load would double up handlers.
    if (!searchEl.dataset.bound) {
      searchEl.dataset.bound = '1';
      let t;
      searchEl.addEventListener('input', () => {
        clearTimeout(t);
        // Small debounce so a fast typist doesn't redraw on every keypress
        t = setTimeout(() => render(searchEl.value), 80);
      });
    }
    // Render with whatever query is currently in the box (preserves state
    // across tab switches).
    render(searchEl.value || '');
  } else {
    render('');
  }
}

// ── Internal: filter + group + render ────────────────────────────────────
function render(query) {
  const box = document.getElementById('custList');
  const azBar = document.getElementById('custAzBar');
  if (!box) return;

  const q = (query || '').trim().toLowerCase();
  // Filter — but skip placeholder walk-in emails in the search match so
  // typing "walkin" doesn't surface every emailless customer.
  const filtered = !q ? _allCustomers : _allCustomers.filter(c => {
    const realEmail = c.email && !isPlaceholderEmail(c.email) ? c.email : '';
    return (c.name  && c.name.toLowerCase().includes(q))  ||
           (realEmail && realEmail.toLowerCase().includes(q)) ||
           (c.phone && String(c.phone).toLowerCase().includes(q));
  });

  if (!_allCustomers.length) {
    if (azBar) azBar.innerHTML = '';
    box.innerHTML = `<p class="cust-empty">${lang() === 'el' ? 'Δεν υπάρχουν πελάτες ακόμα.' : 'No customers yet.'}</p>`;
    return;
  }
  if (!filtered.length) {
    if (azBar) azBar.innerHTML = '';
    box.innerHTML = `<p class="cust-empty">${lang() === 'el' ? 'Κανένα αποτέλεσμα.' : 'No matches.'}</p>`;
    return;
  }

  // Group by first letter of name (A-Z, then '#' for digits / other).
  // Sort each group by name.
  const groups = {};
  for (const c of filtered) {
    const ch0 = (c.name || '').trim().charAt(0).toUpperCase();
    const key = (ch0 && ch0.match(/[A-ZΑ-Ω]/)) ? ch0 : '#';
    if (!groups[key]) groups[key] = [];
    groups[key].push(c);
  }
  // Sort group keys: letters alphabetically, '#' at the end.
  const keys = Object.keys(groups).sort((a, b) => {
    if (a === '#') return 1;
    if (b === '#') return -1;
    return a.localeCompare(b);
  });
  for (const k of keys) {
    groups[k].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  }

  // Render the A-Z bar — every letter shown, only present ones are active.
  if (azBar) {
    const alphabet = lang() === 'el'
      ? ['Α','Β','Γ','Δ','Ε','Ζ','Η','Θ','Ι','Κ','Λ','Μ','Ν','Ξ','Ο','Π','Ρ','Σ','Τ','Υ','Φ','Χ','Ψ','Ω']
      : ['A','B','C','D','E','F','G','H','I','J','K','L','M','N','O','P','Q','R','S','T','U','V','W','X','Y','Z'];
    const allLetters = [...alphabet, '#'];
    azBar.innerHTML = allLetters.map(l => {
      const present = !!groups[l];
      const cls = present ? 'cust-az-on' : 'cust-az-off';
      return `<button type="button" class="${cls}" data-letter="${escapeAttr(l)}"${present ? '' : ' disabled'}>${escapeHtml(l)}</button>`;
    }).join('');
    azBar.querySelectorAll('button[data-letter]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        const target = document.getElementById('cust-letter-' + btn.dataset.letter);
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
  }

  // Build the grouped list. Each letter gets a header and its cards.
  const html = keys.map(letter => {
    const headerText = letter === '#'
      ? (lang() === 'el' ? '0-9 / άλλο' : '0-9 / other')
      : letter;
    const cards = groups[letter].map(c => {
      const phoneHtml = c.phone
        ? `<div class="card-sub" style="margin-top:2px"><a href="tel:${escapeAttr(c.phone)}" style="color:var(--purple)">${escapeHtml(c.phone)}</a></div>`
        : '';
      const hasRealEmail = c.email && !isPlaceholderEmail(c.email);
      const emailHtml = hasRealEmail
        ? `<div class="card-sub">${escapeHtml(c.email)}</div>`
        : (!c.phone ? `<div class="card-sub" style="color:var(--mu);font-style:italic">${lang() === 'el' ? 'walk-in (χωρίς στοιχεία)' : 'walk-in (no contact)'}</div>` : '');
      return `<div class="card"><div class="card-row"><div>
        <div class="card-title">${escapeHtml(c.name || '—')}</div>
        ${emailHtml}${phoneHtml}</div>
        <div style="text-align:right">
          <div class="card-price" style="font-size:1.2rem">${c.count || 0}</div>
          <div class="card-sub">${lang() === 'el' ? 'τελευταίο' : 'last'} ${escapeHtml(c.last || '')}</div>
        </div>
      </div></div>`;
    }).join('');
    return `<h4 class="cust-letter-header" id="cust-letter-${escapeAttr(letter)}">${escapeHtml(headerText)}</h4>${cards}`;
  }).join('');

  box.innerHTML = html;
}
