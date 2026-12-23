/* Progressive enhancement for the enquiry form: same endpoint and rules as the studio form on ebda.app (Ruling CONTACT-FORM-1).
 * Without JavaScript the <form> posts to the API, which redirects back to /contact/#sent or #send-failed. */
(function () {
  var box = document.getElementById('form');
  var form = box && box.querySelector('form');
  if (!form) return;
  var live = box.querySelector('.cf-live');
  var d = box.dataset;
  var errors = {};
  try {
    errors = JSON.parse(d.errors || '{}');
  } catch (e) {}
  var openedAt = Date.now();
  var want = new URLSearchParams(location.search).get('topic');
  var sel = form.elements.topic;
  if (want && sel)
    for (var i = 0; i < sel.options.length; i++)
      if (sel.options[i].value === want && !sel.options[i].disabled) sel.value = want;
  // the other language opens on the same topic (only a value the list really has)
  var others = document.querySelectorAll('a.lang');
  var bases = Array.prototype.map.call(others, function (a) {
    return a.getAttribute('href');
  });
  function keepTopic() {
    others.forEach(function (a, n) {
      a.setAttribute(
        'href',
        sel.value ? bases[n] + '?topic=' + encodeURIComponent(sel.value) + '#form' : bases[n]
      );
    });
  }
  sel.addEventListener('change', keepTopic);
  keepTopic();
  form.noValidate = true;

  function clear() {
    form.querySelectorAll('[aria-invalid]').forEach(function (el) {
      el.removeAttribute('aria-invalid');
    });
    form.querySelectorAll('.cf-err').forEach(function (el) {
      el.remove();
    });
  }
  function show(field, code) {
    var el = form.elements[field];
    if (!el) return;
    el.setAttribute('aria-invalid', 'true');
    var p = document.createElement('p');
    p.className = 'cf-err';
    p.id = 'cf-' + field + '-err';
    p.textContent = errors[code] || errors.required || '';
    el.setAttribute('aria-describedby', p.id);
    el.closest('.cf-row').appendChild(p);
  }
  function localCheck(v) {
    var e = {};
    if (!v.name.trim()) e.name = 'required';
    if (!v.phone.trim()) e.phone = 'required';
    else if (v.phone.replace(/[\s\-().]/g, '').length < 8) e.phone = 'invalid_phone';
    if (!v.email.trim()) e.email = 'required';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email.trim())) e.email = 'invalid_email';
    if (!v.topic) e.topic = 'required';
    if (!v.message.trim()) e.message = 'required';
    else if (v.message.trim().length < 10) e.message = 'too_short';
    if (!form.elements.consent.checked) e.consent = 'consent_required';
    return e;
  }
  function say(text) {
    live.textContent = text;
  }

  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (form.dataset.busy) return;
    clear();
    say('');
    var v = {
      name: form.elements.name.value,
      company: form.elements.company.value,
      phone: form.elements.phone.value,
      email: form.elements.email.value,
      topic: form.elements.topic.value,
      message: form.elements.message.value,
    };
    var local = localCheck(v);
    var keys = Object.keys(local);
    if (keys.length) {
      keys.forEach(function (k) {
        show(k, local[k]);
      });
      form.elements[keys[0]].focus();
      return;
    }
    form.dataset.busy = '1';
    var btn = form.querySelector('button[type=submit]');
    var label = btn.textContent;
    btn.disabled = true;
    btn.textContent = d.sending;
    var body = {
      name: v.name,
      company: v.company,
      phone: v.phone,
      email: v.email,
      topic: v.topic,
      message: v.message,
      consent: true,
      lang: d.lang,
      site: 'company',
      website: form.elements.website.value,
      fillMs: Date.now() - openedAt,
    };
    fetch(d.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    })
      .then(function (res) {
        return res
          .json()
          .catch(function () {
            return null;
          })
          .then(function (j) {
            return { res: res, j: j };
          });
      })
      .then(function (r) {
        // A 2xx is a delivered enquiry: an unreadable body must not read as a failure (that invites a duplicate send).
        if (r.res.ok && !(r.j && r.j.success === false)) {
          form.hidden = true;
          live.innerHTML = '';
          var h = document.createElement('h2');
          h.textContent = d.sentH;
          h.tabIndex = -1;
          var p = document.createElement('p');
          p.textContent = d.sentP;
          live.appendChild(h);
          live.appendChild(p);
          h.focus();
          return;
        }
        var code = r.j && r.j.error && r.j.error.code;
        if (code === 'VALIDATION_ERROR' && r.j.error.fields) {
          var f = Object.keys(r.j.error.fields);
          f.forEach(function (k) {
            show(k, r.j.error.fields[k]);
          });
          if (f[0] && form.elements[f[0]]) form.elements[f[0]].focus();
        } else {
          say(code === 'TOO_FAST' ? d.toofast : r.res.status === 429 ? d.ratelimited : d.failed);
        }
      })
      .catch(function () {
        say(d.failed);
      })
      .then(function () {
        delete form.dataset.busy;
        btn.disabled = false;
        btn.textContent = label;
      });
  });
})();
