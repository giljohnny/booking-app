// email-config.js — admin email-provider config (SMTP / Gmail / Resend).
import { lang, api, toast } from './core.js';

let _emInited = false;

export async function loadEmailConfig() {
  const r = await api('GET', '/staff/api/email-config');
  if (r.status === 401) { location.href = '/staff/login'; return; }
  if (!r.ok) { toast(r.data?.error || 'Failed to load email config.', 'err'); return; }
  const c = r.data || {};
  document.getElementById('em_provider').value = c.provider || '';
  document.getElementById('em_host').value     = c.host || '';
  document.getElementById('em_port').value     = c.port || '';
  document.getElementById('em_secure').value   = (c.secure === false) ? 'false' : 'true';
  document.getElementById('em_user').value     = c.user || '';
  document.getElementById('em_from').value     = c.from || '';
  document.getElementById('em_pass_set').style.display      = c.hasPass      ? 'inline' : 'none';
  document.getElementById('em_resendKey_set').style.display = c.hasResendKey ? 'inline' : 'none';
  updateEmailFields();

  if (!_emInited) {
    _emInited = true;
    const prov = document.getElementById('em_provider');
    if (prov) prov.addEventListener('change', updateEmailFields);
    const saveBtn = document.getElementById('saveEmailBtn');
    if (saveBtn) saveBtn.addEventListener('click', saveEmailConfig);
    const testBtn = document.getElementById('testEmailBtn');
    if (testBtn) testBtn.addEventListener('click', testEmail);
  }
}

function updateEmailFields() {
  const p = document.getElementById('em_provider').value;
  document.getElementById('em_smtp_fields').style.display   = (p === 'smtp' || p === 'gmail') ? 'block' : 'none';
  document.getElementById('em_resend_fields').style.display = (p === 'resend') ? 'block' : 'none';
  document.getElementById('em_from_field').style.display    = p ? 'block' : 'none';
  document.getElementById('em_host_field').style.display    = (p === 'smtp') ? 'block' : 'none';
  document.getElementById('em_port_field').style.display    = (p === 'smtp') ? 'block' : 'none';
}

async function saveEmailConfig() {
  const btn = document.getElementById('saveEmailBtn');
  btn.disabled = true;
  const p = document.getElementById('em_provider').value;
  const body = {
    provider:  p || null,
    host:      document.getElementById('em_host').value.trim() || null,
    port:      parseInt(document.getElementById('em_port').value) || null,
    secure:    document.getElementById('em_secure').value === 'true',
    user:      document.getElementById('em_user').value.trim() || null,
    pass:      document.getElementById('em_pass').value || null,
    resendKey: document.getElementById('em_resendKey').value || null,
    from:      document.getElementById('em_from').value.trim() || null,
  };
  const r = await api('PUT', '/staff/api/email-config', body);
  btn.disabled = false;
  if (r.ok) {
    toast(lang() === 'el' ? 'Αποθηκεύτηκε' : 'Saved', 'ok');
    document.getElementById('em_pass').value      = '';
    document.getElementById('em_resendKey').value = '';
    loadEmailConfig();
  } else {
    toast(r.data.error || 'Failed', 'err');
  }
}

async function testEmail() {
  const btn = document.getElementById('testEmailBtn');
  const to  = document.getElementById('em_test_to').value.trim();
  if (!to) return toast(lang() === 'el' ? 'Δώστε διεύθυνση' : 'Enter an address', 'err');
  btn.disabled = true;
  const r = await api('POST', '/staff/api/email-test', { to });
  btn.disabled = false;
  if (r.ok) toast(lang() === 'el' ? 'Στάλθηκε ✓' : 'Sent ✓', 'ok');
  else      toast(r.data.error || 'Failed', 'err');
}
