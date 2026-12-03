const router = require('express').Router();
const { db, audit } = require('../db');
const { layout, esc, opts, today } = require('../ui');
const { panel } = require('./files');
const TYPES = ['Capacity development / training', 'Coastal cleanup', 'Municipal event support', 'Other']; // matches the IPCR activity groups
const longDate = d => new Date(d + 'T00:00:00').toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
const form = a => `<label>Type</label><select name="type">${opts(TYPES, a.type)}</select><label>Topic / activity</label><input name="topic" value="${esc(a.topic)}" style="width:100%" required>
<div class="row"><div><label>Date</label><input type="date" name="date" value="${a.date || today()}" required></div><div><label>Venue</label><input name="venue" value="${esc(a.venue)}"></div><div><label>School / barangay / group</label><input name="group_name" value="${esc(a.group_name)}"></div></div>
<label>Conducted by</label><input name="conducted_by" value="${esc(a.conducted_by)}" style="width:100%"><label>Notes</label><textarea name="notes" rows="3">${esc(a.notes)}</textarea>`;
const F = ['type', 'topic', 'date', 'venue', 'group_name', 'conducted_by', 'notes'];

router.get('/activities', (req, res) => {
  const rows = db.prepare('SELECT a.*,(SELECT COUNT(*) FROM attendees WHERE activity_id=a.id AND void=0) n FROM activities a ORDER BY date DESC LIMIT 200').all();
  res.send(layout(req, 'Trainings and activities', `<p><a class="btn" href="/activities/new">New activity</a></p><table><tr><th>Date</th><th>Type</th><th>Topic</th><th>Venue</th><th>Group</th><th>Attendees</th></tr>${rows.map(r => `<tr><td>${r.date}</td><td>${esc(r.type)}</td><td><a href="/activities/${r.id}">${esc(r.topic)}</a></td><td>${esc(r.venue)}</td><td>${esc(r.group_name)}</td><td>${r.n}</td></tr>`).join('')}</table>`));
});
router.get('/activities/new', (req, res) => res.send(layout(req, 'New activity', `<form method="post" action="/activities" class="card">${form({})}<button>Save</button></form>`)));
router.post('/activities', (req, res) => {
  const b = req.body, r = db.prepare(`INSERT INTO activities(${F.join(',')},team,created_at) VALUES(${F.map(() => '?').join(',')},?,?)`).run(...F.map(f => b[f] ?? ''), req.user.team, new Date().toISOString());
  audit(req, 'add', 'activity', r.lastInsertRowid, b); res.redirect('/activities/' + r.lastInsertRowid + '?ok=Saved');
});
router.get('/activities/:id', (req, res) => {
  const a = db.prepare('SELECT * FROM activities WHERE id=?').get(req.params.id); if (!a) return res.sendStatus(404);
  const at = db.prepare('SELECT * FROM attendees WHERE activity_id=? ORDER BY id').all(a.id);
  res.send(layout(req, a.topic, `<p><a class="btn" href="/activities/${a.id}/print">Print attendance sheet</a></p><form method="post" action="/activities/${a.id}" class="card">${form(a)}<button>Save changes</button></form>
<div class="card"><h2>Attendees (${at.filter(x => !x.void).length})</h2><table><tr><th>Name</th><th>Agency</th><th></th></tr>${at.map(x => `<tr><td>${x.void ? '<s>' : ''}${esc(x.name)}${x.void ? '</s>' : ''}</td><td>${esc(x.agency)}</td><td><form method="post" action="/activities/${a.id}/void/${x.id}"><button>${x.void ? 'Restore' : 'Remove'}</button></form></td></tr>`).join('')}</table>
<form method="post" action="/activities/${a.id}/attendees"><label>Add attendees from the signed sheet: one per line as Name, Agency</label><textarea name="lines" rows="5"></textarea><button>Add attendees</button></form></div>${panel('activity', a.id, true)}`));
});
router.post('/activities/:id', (req, res) => {
  const b = req.body, before = db.prepare('SELECT * FROM activities WHERE id=?').get(req.params.id);
  db.prepare(`UPDATE activities SET ${F.map(f => f + '=?').join(',')} WHERE id=?`).run(...F.map(f => b[f] ?? ''), req.params.id);
  audit(req, 'edit', 'activity', req.params.id, { before }); res.redirect('/activities/' + req.params.id + '?ok=Saved');
});
router.post('/activities/:id/attendees', (req, res) => {
  const ins = db.prepare('INSERT INTO attendees(activity_id,name,agency) VALUES(?,?,?)');
  String(req.body.lines || '').split('\n').map(l => l.trim()).filter(Boolean).forEach(l => { const i = l.indexOf(','); ins.run(req.params.id, (i < 0 ? l : l.slice(0, i)).trim(), i < 0 ? '' : l.slice(i + 1).trim()); });
  audit(req, 'add', 'attendees', req.params.id, req.body.lines); res.redirect('/activities/' + req.params.id + '?ok=Attendees added');
});
router.post('/activities/:id/void/:aid', (req, res) => { // "remove" only hides a typo; the row and its history stay
  db.prepare('UPDATE attendees SET void=1-void WHERE id=?').run(req.params.aid); audit(req, 'toggle-void', 'attendee', req.params.aid); res.redirect('/activities/' + req.params.id);
});
// Printed in the layout of the office's BFA-FST attendance sheet (31 rows minimum, signatures by hand).
router.get('/activities/:id/print', (req, res) => {
  const a = db.prepare('SELECT * FROM activities WHERE id=?').get(req.params.id); if (!a) return res.sendStatus(404);
  const at = db.prepare('SELECT * FROM attendees WHERE activity_id=? AND void=0 ORDER BY id').all(a.id), n = Math.max(31, at.length);
  res.send(`<!doctype html><meta charset="utf-8"><title>Attendance sheet</title><body style="font:15px Arial;max-width:760px;margin:20px auto;text-align:center"><p>REPUBLIC OF THE PHILIPPINES<br>REGION X<br>PROVINCE OF LANAO DEL NORTE<br><b>MUNICIPALITY OF KAUSWAGAN</b><br><b>Municipal Disaster Risk Reduction and Management Office</b></p>
<h3>ATTENDANCE SHEET</h3><p><b>${esc(a.topic.toUpperCase())}<br>${longDate(a.date)}<br>${esc(a.venue)}</b></p>
<table border="1" cellpadding="6" style="width:100%;border-collapse:collapse"><tr><th>NO</th><th>NAME</th><th>AGENCY</th><th>SIGNATURE</th></tr>${Array.from({ length: n }, (_, i) => `<tr style="height:26px"><td>${i + 1}</td><td>${at[i] ? esc(at[i].name) : ''}</td><td>${at[i] ? esc(at[i].agency) : ''}</td><td></td></tr>`).join('')}</table></body>`);
});
module.exports = router;
