// Small helpers used on every page: no libraries, works offline.
(function () {
  const $$ = (s, r) => [...(r || document).querySelectorAll(s)];
  let dirty = false;
  window.addEventListener('beforeunload', e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });
  window.markDirty = () => { dirty = true; };
  if (document.body.dataset.auth === '1') { // log out after 15 idle minutes
    let t; const r = () => { clearTimeout(t); t = setTimeout(() => { dirty = false; location = '/logout'; }, 15 * 60000); };
    ['click', 'keydown', 'mousemove'].forEach(e => addEventListener(e, r)); r();
  }
  $$('.ok').forEach(n => setTimeout(() => { n.style.transition = 'opacity .6s'; n.style.opacity = 0; setTimeout(() => n.remove(), 700); }, 5000));
  const mb = $$('.menubtn')[0]; if (mb) mb.onclick = () => document.getElementById('side').classList.toggle('open');
  // Shared team PCs: remember who is typing, and never default to the first name in the list.
  const WHO = ['person_id', 'by', 'prepared_by', 'operator_id', 'handled_by'], KEY = 'mdrrmo.whoami';
  $$('select').filter(s => WHO.includes(s.name)).forEach(s => {
    s.addEventListener('change', () => { if (s.value) localStorage.setItem(KEY, s.value); });
    if (s.dataset.optional || s.querySelector('option[selected]')) return;
    s.insertBefore(new Option('Choose your name', ''), s.firstChild); s.required = true;
    const me = localStorage.getItem(KEY); s.value = me && [...s.options].some(o => o.value === me) ? me : '';
  });
  // "Now" button beside every date-and-time box in a form.
  $$('form[method="post" i] input[type=datetime-local]').forEach(i => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'btn sec tiny'; b.textContent = 'Now';
    b.onclick = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); i.value = d.toISOString().slice(0, 16); markDirty(); }; b.style.margin = '0';
    const w = document.createElement('div'); w.style.cssText = 'display:flex;gap:6px;align-items:center'; i.parentNode.insertBefore(w, i); w.append(i, b);
  });
  // Big forms: warn before leaving with unsaved typing; block double-clicks on Save.
  $$('form[method="post" i]').forEach(f => { if ($$('input:not([type=hidden]):not([type=file]),select,textarea', f).length > 3) { f.addEventListener('input', markDirty); f.addEventListener('change', markDirty); } });
  document.addEventListener('submit', e => { const f = e.target; setTimeout(() => { if (e.defaultPrevented) return; dirty = false; $$('button:not([type=button])', f).forEach(b => { b.disabled = true; }); }, 0); }, true);
  addEventListener('pageshow', () => $$('button').forEach(b => { b.disabled = false; }));
  $$('table').forEach(t => { if (t.rows.length === 1 && t.rows[0].querySelector('th')) { const c = t.insertRow().insertCell(); c.colSpan = 20; c.className = 'muted'; c.textContent = 'Nothing here yet.'; } });
})();
