// Lead form handler for the funnel pages. Posts to /api/contact and sends the
// visitor to /thanks on success. Falls back to email if delivery fails.
(function () {
  var form = document.getElementById('lead-form');
  if (!form) return;
  var btn = form.querySelector('button[type="submit"]');
  var status = document.getElementById('lf-status');
  var label = btn.textContent;
  var EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;
  var fallback = 'Something went wrong sending that. Please email <a href="mailto:support@helmtechlab.com">support@helmtechlab.com</a> and we\'ll get right back to you.';

  // Preselect the package when arriving from /pricing?interest=...
  try {
    var want = new URLSearchParams(location.search).get('interest');
    var sel = form.elements.interest;
    if (want && sel && [].some.call(sel.options, function (o) { return o.value === want; })) sel.value = want;
  } catch (e) { /* old browser: ignore */ }

  function setErr(name, text) {
    var el = document.getElementById('err-' + name);
    if (el) el.textContent = text || '';
  }
  function val(name) { var el = form.elements[name]; return el ? String(el.value || '').trim() : ''; }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    ['name', 'email', 'phone', 'business_type', 'message', 'company', 'city'].forEach(function (f) { setErr(f, ''); });
    status.className = 'form-status'; status.innerHTML = '';

    var payload = {
      form: form.getAttribute('data-form') || 'shop-check',
      name: val('name'), email: val('email'), phone: val('phone'), company: val('company'),
      city: val('city'), business_type: val('business_type'), interest: val('interest'),
      message: val('message'), consent: !!(form.elements.consent && form.elements.consent.checked),
      website: form.elements.website ? form.elements.website.value : ''
    };

    var problems = {};
    if (!payload.name) problems.name = 'Enter your name.';
    if (payload.phone.replace(/\D/g, '').length < 10) problems.phone = 'Enter a phone number with area code.';
    if (!EMAIL_RE.test(payload.email)) problems.email = 'Enter a valid email address.';
    if (!payload.business_type) problems.business_type = 'Pick the kind of business.';
    var keys = Object.keys(problems);
    if (keys.length) {
      keys.forEach(function (k) { setErr(k, problems[k]); });
      form.elements[keys[0]].focus();
      return;
    }

    btn.disabled = true; btn.textContent = 'Sending…';
    fetch('/api/contact', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) { return { status: res.status, data: data }; });
    }).then(function (r) {
      if (r.data && r.data.ok) { window.location.href = '/thanks'; return; }
      if (r.status === 422 && r.data.fields) {
        Object.keys(r.data.fields).forEach(function (k) { setErr(k, r.data.fields[k]); });
      } else {
        status.className = 'form-status err'; status.innerHTML = fallback;
      }
      btn.disabled = false; btn.textContent = label;
    }).catch(function () {
      status.className = 'form-status err'; status.innerHTML = fallback;
      btn.disabled = false; btn.textContent = label;
    });
  });
})();
