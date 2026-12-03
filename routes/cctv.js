const router = require('express').Router();
const { db, audit, people } = require('../db');
const { layout, esc, opts, nowLocal, fmt } = require('../ui');
const { panel } = require('./files');
const addDays = require('./roster').addDays;
const RETENTION_DAYS = 30; // recorders overwrite after about 30 days (from the office)
const STATUS = ['Received', 'Viewed in office', 'Copy released', 'Closed'];
const FIELDS = ['received_at', 'requester', 'contact', 'blotter_no', 'incident_from', 'incident_to', 'cameras', 'status', 'viewed_on', 'copy_format', 'released_on', 'officer_name', 'dp_form', 'copied_files', 'notes', 'handled_by'];
const isOpen = r => ['Received', 'Viewed in office'].includes(r.status);
const left = r => Math.ceil((new Date(addDays(r.incident_from.slice(0, 10), RETENTION_DAYS)) - new Date(nowLocal().slice(0, 10))) / 86400000);
const badge = r => { if (!isOpen(r) || !r.incident_from) return ''; const d = left(r); return d < 0 ? '<b class="bad">footage may already be overwritten</b>' : d <= 7 ? `<b class="bad">${d} day(s) left</b>` : `${d} days left`; };
const dt = (n, l, v) => `<div><label>${l}</label><input type="datetime-local" name="${n}" value="${esc(v)}"></div>`;
const tx = (n, l, v, w = '') => `<div><label>${l}</label><input name="${n}" value="${esc(v)}" ${w}></div>`;
const form = (r, req) => `<p class="warn">Retrieval needs the police blotter, and a police officer must sign the data privacy form. Copies go only on the requester's flash drive (.dav or .mp4).</p>
<div class="row">${dt('received_at', 'Request received', r.received_at || nowLocal())}${tx('requester', 'Requester name', r.requester, 'required')}${tx('contact', 'Contact', r.contact)}${tx('blotter_no', 'Police blotter no.', r.blotter_no)}</div>
<div class="row">${dt('incident_from', 'Footage from', r.incident_from)}${dt('incident_to', 'Footage to', r.incident_to)}${tx('cameras', 'Camera(s) / place', r.cameras)}<div><label>Handled by</label><select name="handled_by" required>${opts(people(req).map(p => [p.id, p.name]), r.handled_by)}</select></div></div>
<div class="row"><div><label>Status</label><select name="status">${opts(STATUS, r.status)}</select></div>${dt('viewed_on', 'Viewed in office on', r.viewed_on)}<div><label>Copy format</label><select name="copy_format">${opts(['', '.dav', '.mp4'], r.copy_format)}</select></div>${dt('released_on', 'Copy released on', r.released_on)}</div>
<div class="row">${tx('officer_name', 'Police officer who signed', r.officer_name)}<div><label>Data privacy form signed</label><select name="dp_form">${opts([['0', 'No'], ['1', 'Yes']], String(r.dp_form || 0))}</select></div>${tx('copied_files', 'Files copied (names)', r.copied_files)}</div>
<label>Notes</label><textarea name="notes" rows="3">${esc(r.notes)}</textarea>`;
const problem = b => ['Viewed in office', 'Copy released'].includes(b.status) && !b.blotter_no ? 'A police blotter number is required before viewing or releasing footage.'
  : b.status === 'Copy released' && !(b.officer_name && b.dp_form === '1' && b.copy_format) ? 'To release a copy: officer name, signed data privacy form = Yes, and the copy format are required.' : '';
const bad = (req, res, m) => res.status(400).send(layout(req, 'Not saved', `<p class="bad">${esc(m)}</p><p><a class="btn" href="javascript:history.back()">Back</a></p>`));

router.get('/cctv', (req, res) => {
  const q = '%' + (req.query.q || '') + '%', rows = db.prepare('SELECT * FROM cctv_requests WHERE requester LIKE ? OR blotter_no LIKE ? ORDER BY received_at DESC LIMIT 200').all(q, q);
  res.send(layout(req, 'CCTV footage requests', `<p><a class="btn" href="/cctv/new">New request</a></p><form class="row"><input name="q" placeholder="Search requester or blotter no." value="${esc(req.query.q)}"><button>Search</button></form>
<table><tr><th>No.</th><th>Received</th><th>Requester</th><th>Blotter</th><th>Footage from</th><th>Status</th><th>Overwrite deadline</th></tr>${rows.map(r => `<tr><td><a href="/cctv/${r.id}">${r.id}</a></td><td>${fmt(r.received_at)}</td><td>${esc(r.requester)}</td><td>${esc(r.blotter_no)}</td><td>${fmt(r.incident_from)}</td><td>${esc(r.status)}</td><td>${badge(r)}</td></tr>`).join('')}</table>`));
});
router.get('/cctv/new', (req, res) => res.send(layout(req, 'New CCTV request', `<form method="post" action="/cctv" class="card">${form({}, req)}<button>Save request</button></form>`)));
router.post('/cctv', (req, res) => {
  const b = req.body, m = problem(b); if (m) return bad(req, res, m);
  const r = db.prepare(`INSERT INTO cctv_requests(${FIELDS.join(',')},team,created_at) VALUES(${FIELDS.map(() => '?').join(',')},?,?)`).run(...FIELDS.map(f => f === 'dp_form' ? (b.dp_form === '1' ? 1 : 0) : b[f] ?? ''), req.user.team, new Date().toISOString());
  audit(req, 'add', 'cctv-request', r.lastInsertRowid, b); res.redirect('/cctv/' + r.lastInsertRowid + '?ok=Saved');
});
router.get('/cctv/:id', (req, res) => {
  const r = db.prepare('SELECT * FROM cctv_requests WHERE id=?').get(req.params.id); if (!r) return res.sendStatus(404);
  res.send(layout(req, `CCTV request ${r.id}`, `<p>${badge(r)}</p><form method="post" action="/cctv/${r.id}" class="card">${form(r, req)}<button>Save changes</button></form>${panel('cctv', r.id, true)}<p class="muted">Attach the photo of the police blotter and the scanned data privacy form.</p>`));
});
router.post('/cctv/:id', (req, res) => {
  const b = req.body, m = problem(b); if (m) return bad(req, res, m);
  const before = db.prepare('SELECT * FROM cctv_requests WHERE id=?').get(req.params.id);
  db.prepare(`UPDATE cctv_requests SET ${FIELDS.map(f => f + '=?').join(',')} WHERE id=?`).run(...FIELDS.map(f => f === 'dp_form' ? (b.dp_form === '1' ? 1 : 0) : b[f] ?? ''), req.params.id);
  audit(req, 'edit', 'cctv-request', req.params.id, { before }); res.redirect('/cctv/' + req.params.id + '?ok=Saved');
});
module.exports = router;
