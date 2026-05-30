// Change-key modal handlers. Kept inline (not in a module) because all DOM
// is right here and there's no shared state needed. The endpoint already
// exists: POST /staff/api/rotate-key with { currentKey, newKey }.
(function () {
  var bg      = document.getElementById('ckModalBg');
  var link    = document.getElementById('changeKeyLink');
  var cancel  = document.getElementById('ck_cancel');
  var submit  = document.getElementById('ck_submit');
  var curInp  = document.getElementById('ck_current');
  var newInp  = document.getElementById('ck_new');
  var conInp  = document.getElementById('ck_confirm');
  var errBox  = document.getElementById('ck_err');
  var okBox   = document.getElementById('ck_ok');

  var _release = null;
  function open() {
    curInp.value = ''; newInp.value = ''; conInp.value = '';
    errBox.style.display = 'none'; okBox.style.display = 'none';
    bg.classList.add('on');
    if (window.openModalA11y) _release = window.openModalA11y(bg, { onEscape: close });
  }
  function close() {
    bg.classList.remove('on');
    if (_release) { _release(); _release = null; }
  }
  function showErr(en, el) {
    errBox.textContent = (window.LANG === 'el' ? el : en);
    errBox.style.display = 'flex'; okBox.style.display = 'none';
  }
  function showOk(en, el) {
    okBox.textContent = (window.LANG === 'el' ? el : en);
    okBox.style.display = 'flex'; errBox.style.display = 'none';
  }

  link.addEventListener('click', function (e) { e.preventDefault(); open(); });
  cancel.addEventListener('click', close);
  bg.addEventListener('click', function (e) { if (e.target === bg) close(); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && bg.classList.contains('on')) close();
  });

  submit.addEventListener('click', function () {
    var cur = curInp.value, nu = newInp.value, cf = conInp.value;
    if (!cur)             return showErr('Enter your current key.', 'Εισάγετε το τρέχον κλειδί.');
    if (nu.length < 12)   return showErr('New key must be at least 12 characters.', 'Το νέο κλειδί πρέπει να έχει τουλάχιστον 12 χαρακτήρες.');
    if (nu !== cf)        return showErr('New keys do not match.', 'Τα νέα κλειδιά δεν ταιριάζουν.');
    if (nu === cur)       return showErr('New key must differ from the current one.', 'Το νέο κλειδί πρέπει να διαφέρει.');
    submit.disabled = true;
    var orig = submit.textContent;
    submit.textContent = (window.LANG === 'el' ? 'Αποθήκευση…' : 'Saving…');
    window.api('POST', '/staff/api/rotate-key', { currentKey: cur, newKey: nu }).then(function (r) {
      submit.disabled = false; submit.textContent = orig;
      if (r.ok) {
        showOk('Key changed ✓  You will need the new key next time you sign in.',
               'Το κλειδί άλλαξε ✓  Θα το χρειαστείτε στην επόμενη σύνδεση.');
        setTimeout(close, 2200);
      } else {
        showErr((r.data && r.data.error) || 'Could not change key.',
                (r.data && r.data.error) || 'Αποτυχία αλλαγής κλειδιού.');
      }
    });
  });
})();
