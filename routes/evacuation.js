const router = require('express').Router();
const { db, audit, people } = require('../db');
const { layout, esc, opts, today, fmt } = require('../ui');
const { need } = require('../auth');
const { panel } = require('./files');
const C = require('../config');
const addDays = require('./roster').addDays;
const staff = need('admin', 'head');
const KINDS = ['Barangay evacuation center', 'Municipal evacuation center', 'MOU facility (school / other)'];
const STATUS = ['Not activated', 'Ready', 'Open', 'Full', 'Not usable']; // proposed: please confirm the wording
const bad = (req, res, m) => res.status(400).send(layout(req, 'Not saved', `<p class="bad">${esc(m)}</p><p><a class="btn" href="javascript:history.back()">Back</a></p>`));
const mou = c => !c.mou_valid_until ? '' : c.mou_valid_until < today() ? '<b class="bad">MOU expired</b>' : c.mou_valid_until <= addDays(today(), C.mouWarnDays) ? '<b class="bad">MOU ending soon</b>' : '';
const numOrNull = v => { const s = String(v ?? '').trim(); return s === '' ? null : Number(s); };
const F = ['name', 'kind', 'barangay', 'address', 'capacity', 'contact_name', 'contact_number', 'facilities', 'mou_date', 'mou_valid_until', 'lat', 'lng', 'verified_on', 'notes', 'active'];
function clean(b) { // capacity, lat and lng are optional numbers; anything else is refused with a message
  const v = { ...b, capacity: numOrNull(b.capacity), lat: numOrNull(b.lat), lng: numOrNull(b.lng), active: b.active === '0' ? 0 : 1 };
  if (!String(b.name || '').trim()) return { err: 'Enter the name of the center.' };
  if (v.capacity !== null && !(Number.isInteger(v.capacity) && v.capacity >= 0)) return { err: 'Capacity must be a whole number, or left blank if not yet known.' };
  if (v.lat !== null && !(v.lat >= -90 && v.lat <= 90) || v.lng !== null && !(v.lng >= -180 && v.lng <= 180) || (v.lat === null) !== (v.lng === null)) return { err: 'Latitude and longitude must both be valid numbers, or both left blank.' };
  return { v };
}
const form = c => `<div class="row"><div><label>Name</label><input name="name" value="${esc(c.name)}" required></div><div><label>Kind</label><select name="kind">${opts(KINDS, c.kind)}</select></div><div><label>Barangay</label><input name="barangay" value="${esc(c.barangay)}"></div></div>
<label>Address / how to find it</label><input name="address" value="${esc(c.address)}" style="width:100%">
<div class="row"><div><label>Capacity (blank = not yet gathered)</label><input name="capacity" value="${c.capacity ?? ''}" style="width:8em"></div><div><label>Contact person</label><input name="contact_name" value="${esc(c.contact_name)}"></div><div><label>Contact number</label><input name="contact_number" value="${esc(c.contact_number)}"></div></div>
<label>Facilities (water, toilets, kitchen, power...)</label><input name="facilities" value="${esc(c.facilities)}" style="width:100%">
<div class="row"><div><label>MOU date</label><input type="date" name="mou_date" value="${esc(c.mou_date)}"></div><div><label>MOU valid until</label><input type="date" name="mou_valid_until" value="${esc(c.mou_valid_until)}"></div><div><label>Last verified on (visit date)</label><input type="date" name="verified_on" value="${esc(c.verified_on)}"></div></div>
<div class="row"><div><label>Latitude (for the pin map later)</label><input name="lat" value="${c.lat ?? ''}"></div><div><label>Longitude</label><input name="lng" value="${c.lng ?? ''}"></div><div><label>Listed</label><select name="active">${opts([[1, 'Yes'], [0, 'No (no longer used)']], c.active ?? 1)}</select></div></div><label>Notes</label><input name="notes" value="${esc(c.notes)}" style="width:100%">`;

router.get('/evacuation', (req, res) => {
  const { kind = '', barangay = '', status = '' } = req.query;
  const rows = db.prepare("SELECT * FROM evac_centers WHERE active=1 AND (?='' OR kind=?) AND (?='' OR barangay LIKE ?) AND (?='' OR status=?) ORDER BY barangay,name").all(kind, kind, barangay, '%' + barangay + '%', status, status);
  res.send(layout(req, 'Evacuation centers', `<p>${req.user.role === 'team' ? '' : '<a class="btn" href="/evacuation/new">New center</a> '}<a class="btn" href="/evacuation.csv">Download list (CSV)</a></p>
<form class="row"><select name="kind"><option value="">All kinds</option>${opts(KINDS, kind)}</select><input name="barangay" placeholder="Barangay" value="${esc(barangay)}"><select name="status"><option value="">Any status</option>${opts(STATUS, status)}</select><button>Filter</button></form>
<table><tr><th>Center</th><th>Kind</th><th>Barangay</th><th>Capacity</th><th>Status</th><th>Last verified</th><th></th></tr>${rows.map(c => `<tr><td><a href="/evacuation/${c.id}">${esc(c.name)}</a></td><td>${esc(c.kind)}</td><td>${esc(c.barangay)}</td><td>${c.capacity ?? '<span class="muted">not yet gathered</span>'}</td><td><b>${esc(c.status)}</b></td><td>${c.verified_on || '<span class="muted">never</span>'}</td><td>${mou(c)}</td></tr>`).join('')}</table>
${req.user.role === 'team' ? '' : `<form method="post" action="/evacuation/bulk" class="card"><h2>Quick add</h2><p class="muted">One center per line: Name, Barangay. Fill in the other details later after your visit.</p><select name="kind">${opts(KINDS)}</select><textarea name="lines" rows="4"></textarea><button>Add centers</button></form>`}`));
});
router.get('/evacuation.csv', (req, res) => {
  const q = s => '"' + String(s ?? '').replace(/"/g, '""') + '"', rows = db.prepare('SELECT * FROM evac_centers WHERE active=1 ORDER BY barangay,name').all();
  res.type('text/csv').set('Content-Disposition', 'attachment; filename=evacuation-centers.csv').send(['Name,Kind,Barangay,Address,Capacity,Contact,Number,Facilities,MOU valid until,Status,Last verified'].concat(rows.map(c => [c.name, c.kind, c.barangay, c.address, c.capacity, c.contact_name, c.contact_number, c.facilities, c.mou_valid_until, c.status, c.verified_on].map(q).join(','))).join('\n'));
});
router.post('/evacuation/bulk', staff, (req, res) => {
  const ins = db.prepare('INSERT INTO evac_centers(name,kind,barangay) VALUES(?,?,?)'); let k = 0;
  String(req.body.lines || '').split('\n').map(l => l.trim()).filter(Boolean).forEach(l => { const i = l.indexOf(','); ins.run((i < 0 ? l : l.slice(0, i)).trim(), KINDS.includes(req.body.kind) ? req.body.kind : KINDS[0], i < 0 ? '' : l.slice(i + 1).trim()); k++; });
  audit(req, 'bulk-add', 'evac-center', k, req.body.lines); res.redirect(`/evacuation?ok=${k} centers added`);
});
router.get('/evacuation/new', staff, (req, res) => res.send(layout(req, 'New evacuation center', `<form method="post" action="/evacuation" class="card">${form({})}<button>Save</button></form>`)));
router.post('/evacuation', staff, (req, res) => {
  const { v, err } = clean(req.body); if (err) return bad(req, res, err);
  const r = db.prepare(`INSERT INTO evac_centers(${F.join(',')}) VALUES(${F.map(() => '?').join(',')})`).run(...F.map(f => v[f] ?? (['capacity', 'lat', 'lng'].includes(f) ? null : '')));
  audit(req, 'add', 'evac-center', r.lastInsertRowid, req.body); res.redirect('/evacuation/' + r.lastInsertRowid + '?ok=Saved');
});
router.get('/evacuation/:id', (req, res) => {
  const c = db.prepare('SELECT * FROM evac_centers WHERE id=?').get(req.params.id); if (!c) return res.sendStatus(404);
  const log = db.prepare('SELECT g.*,p.name pname FROM evac_status_log g LEFT JOIN personnel p ON p.id=g.person_id WHERE center_id=? ORDER BY g.id DESC LIMIT 20').all(c.id), isStaff = req.user.role !== 'team';
  res.send(layout(req, c.name, `<p>Status: <b>${esc(c.status)}</b> ${mou(c)}</p>
<form method="post" action="/evacuation/${c.id}/status" class="card"><h2>Update status</h2><div class="row"><div><label>New status</label><select name="status">${opts(STATUS, c.status)}</select></div><div><label>Note</label><input name="note"></div><div><label>Recorded by</label><select name="person_id" required>${opts(people(req).map(p => [p.id, p.name]))}</select></div></div><button>Update</button></form>
${isStaff ? `<form method="post" action="/evacuation/${c.id}" class="card"><h2>Details</h2>${form(c)}<button>Save changes</button></form>` : `<div class="card"><p>${esc(c.kind)} · ${esc(c.barangay)}<br>${esc(c.address)}<br>Capacity: ${c.capacity ?? 'not yet gathered'} · Contact: ${esc(c.contact_name)} ${esc(c.contact_number)}<br>Facilities: ${esc(c.facilities)}</p></div>`}
${isStaff ? `<p><a class="btn" href="/maps?place=center&id=${c.id}">${c.lat == null ? 'Place on map' : 'Move on map'}</a></p>` : ''}${panel('evac', c.id, isStaff)}<p class="muted">Attach the signed MOU and photos here.</p>
<h2>Status history</h2><table><tr><th>When</th><th>Status</th><th>Note</th><th>By</th></tr>${log.map(g => `<tr><td>${fmt(g.at.slice(0, 16))}</td><td>${esc(g.status)}</td><td>${esc(g.note)}</td><td>${esc(g.pname || g.user)}</td></tr>`).join('')}</table>`));
});
router.post('/evacuation/:id', staff, (req, res) => {
  const { v, err } = clean(req.body); if (err) return bad(req, res, err);
  const before = db.prepare('SELECT * FROM evac_centers WHERE id=?').get(req.params.id);
  db.prepare(`UPDATE evac_centers SET ${F.map(f => f + '=?').join(',')} WHERE id=?`).run(...F.map(f => v[f] ?? (['capacity', 'lat', 'lng'].includes(f) ? null : '')), req.params.id);
  audit(req, 'edit', 'evac-center', req.params.id, { before }); res.redirect('/evacuation/' + req.params.id + '?ok=Saved');
});
router.post('/evacuation/:id/status', (req, res) => {
  const c = db.prepare('SELECT * FROM evac_centers WHERE id=?').get(req.params.id); if (!c || !STATUS.includes(req.body.status)) return bad(req, res, 'Choose a status.');
  db.transaction(() => {
    db.prepare('UPDATE evac_centers SET status=? WHERE id=?').run(req.body.status, c.id);
    db.prepare('INSERT INTO evac_status_log(center_id,at,status,note,person_id,user) VALUES(?,?,?,?,?,?)').run(c.id, new Date().toISOString(), req.body.status, req.body.note || '', req.body.person_id || null, req.user.username);
  })();
  audit(req, 'status', 'evac-center', c.id, { before: c.status }); res.redirect('/evacuation/' + c.id + '?ok=Status updated');
});
module.exports = router;
