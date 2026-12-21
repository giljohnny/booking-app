(() => {
  const de = document.documentElement.lang === "de";
  const form = document.querySelector('#brief');
  const status = document.querySelector('#result');
  const draft = document.querySelector('#draft');
  const submit = form.querySelector('button');
  const topic = form.elements.topic;
  const guide = new URLSearchParams(location.search).get('guide');
  if (guide === 'sap') topic.value = 'SAP consulting';
  if (guide === 'sales') topic.value = 'Software sales';
  document.querySelectorAll('[data-topic]').forEach(link => {
    link.addEventListener('click', () => {
      topic.value = link.dataset.topic;
      status.textContent = '';
      draft.hidden = true;
    });
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const data = Object.fromEntries(new FormData(form));
    data.language = de ? 'de' : 'en';
    data.guide = guide;
    submit.disabled = true;
    draft.hidden = true;
    status.textContent = de ? 'Wird gesendet …' : 'Sending…';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const csrf = document.cookie.match(/(?:^|; *)csrf_token=([^;]+)/)?.[1];
      if (!csrf || !data.message.trim()) throw Error();
      const response = await fetch('/api/enquiry', {
        method: 'POST', signal: controller.signal,
        headers: {'Content-Type': 'application/json', 'X-CSRF-Token': csrf},
        body: JSON.stringify(data)
      });
      if (response.status !== 204) throw Error();
      status.textContent = de ? 'Vielen Dank. Ihre Anfrage wurde an GTREC gesendet.' : 'Thank you. Your enquiry was sent to GTREC.';
      form.reset();
    } catch {
      status.textContent = de ? 'Der Versand konnte nicht bestätigt werden. Bitte senden Sie Ihre Anfrage direkt per E-Mail.' : 'Sending could not be confirmed. Please email your details directly.';
      draft.href = 'mailto:gt@gtrec.de?subject=' + encodeURIComponent(data.topic) +
        '&body=' + encodeURIComponent(data.message + '\n\nContact: ' + data.email);
      draft.hidden = false;
    } finally {
      clearTimeout(timer);
      submit.disabled = false;
    }
  });
  form.hidden = false;
})();
