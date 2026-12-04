const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const router = express.Router();
const { db, audit, people, DIR } = require('../db');
const { layout, esc, opts, nowLocal, fmt, INCIDENT_TYPES } = require('../ui');
const { need } = require('../auth');
const STATUS = ['Open', 'Referred', 'Closed'];
const mins = i => i.arrived_at ? Math.round((new Date(i.arrived_at) - new Date(i.called_at)) / 60000) : null;

const fields = (i, req) => `<label>Type</label><select name="type">${opts(INCIDENT_TYPES, i.type)}</select>
<div class="row"><div><label>Call received</label><input type="datetime-local" name="called_at" value="${i.called_at || nowLocal()}" required></div><div><label>Responders arrived (optional)</label><input type="datetime-local" name="arrived_at" value="${i.arrived_at || ''}"></div></div>
<label>Location</label><input name="location" value="${esc(i.location)}" style="width:100%" required><label>Person(s) involved</label><input name="parties" value="${esc(i.parties)}" style="width:100%">
<label>Injury classification</label><input name="injury" list="inj" value="${esc(i.injury)}"><datalist id="inj"><option>None<option>Minor injury<option>Serious injury<option>Fatal</datalist>
<label>Initial information (what was reported; not yet findings)</label><textarea name="info" rows="5" required>${esc(i.info)}</textarea>`;

router.get('/incidents', (req, res) => {
  const rows = db.prepare('SELECT * FROM incidents ORDER BY called_at DESC LIMIT 200').all();
  res.send(layout(req, 'Incidents', `<p><a class="btn" href="/incidents/new">New incident report</a></p><table><tr><th>No.</th><th>When</th><th>Type</th><th>Location</th><th>Status</th><th>Response (min)</th></tr>${rows.map(i => `<tr><td><a href="/incidents/${i.id}">${i.id}</a></td><td>${fmt(i.called_at)}</td><td>${esc(i.type)}</td><td>${esc(i.location)}</td><td>${esc(i.status)}</td><td>${mins(i) ?? ''}</td></tr>`).join('')}</table>`));
});
router.get('/incidents/new', (req, res) => res.send(layout(req, 'New incident report', `<form method="post" action="/incidents" class="card">${fields({}, req)}<label>Prepared by</label><select name="prepared_by" required>${opts(people(req).map(p => [p.id, p.name]))}</select><br><button>Save report</button></form>`)));
router.post('/incidents', (req, res) => {
  const b = req.body, r = db.prepare('INSERT INTO incidents(type,called_at,arrived_at,location,parties,injury,info,prepared_by,team,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(b.type, b.called_at, b.arrived_at || null, b.location, b.parties, b.injury, b.info, b.prepared_by, req.user.team, new Date().toISOString());
  audit(req, 'add', 'incident', r.lastInsertRowid, b); res.redirect('/incidents/' + r.lastInsertRowid + '?ok=Report saved');
});
router.get('/incidents/:id', (req, res) => {
  const i = db.prepare('SELECT i.*,p.name prep FROM incidents i LEFT JOIN personnel p ON p.id=i.prepared_by WHERE i.id=?').get(req.params.id);
  if (!i) return res.status(404).send(layout(req, 'Not found', ''));
  const cs = db.prepare('SELECT * FROM inc_contacts WHERE incident_id=? ORDER BY at').all(i.id), fs_ = db.prepare('SELECT * FROM inc_files WHERE incident_id=?').all(i.id);
  const review = req.user.role === 'team' ? '' : `<form method="post" action="/incidents/${i.id}/review" class="card"><h2>Review</h2><label>Findings / follow-up</label><textarea name="findings" rows="4">${esc(i.findings)}</textarea><label>Status</label><select name="status">${opts(STATUS, i.status)}</select><br><button>Save review</button></form>`;
  res.send(layout(req, `Incident ${i.id}: ${i.type}`, `<p class="noprint"><a class="btn" href="/incidents/${i.id}/print">Print view</a> <a class="btn" href="/maps?place=incident&id=${i.id}">${i.lat == null ? 'Place on map' : 'Move on map'}</a></p>
<p>Status: <b>${esc(i.status)}</b> · Prepared by ${esc(i.prep)} · Reviewed by ${esc(i.reviewed_by || 'not yet reviewed')} ${fmt(i.reviewed_at)} · Response: ${mins(i) ?? 'not recorded'} min</p>
<form method="post" action="/incidents/${i.id}/edit" class="card"><h2>Details</h2>${fields(i, req)}<button>Save changes</button></form>${review}
<div class="card"><h2>Stakeholders contacted</h2><table><tr><th>Who</th><th>When</th><th>Outcome</th></tr>${cs.map(c => `<tr><td>${esc(c.who)}</td><td>${fmt(c.at)}</td><td>${esc(c.outcome)}</td></tr>`).join('')}</table>
<form method="post" action="/incidents/${i.id}/contact" class="row"><input name="who" placeholder="Who was called" required><input type="datetime-local" name="at" value="${nowLocal()}"><input name="outcome" placeholder="Outcome"><button>Add</button></form></div>
<div class="card"><h2>Photos / attachments (accident, police blotter)</h2>${fs_.map(f => /\.(jpe?g|png|gif|webp)$/i.test(f.name) ? `<a href="/files/${f.id}"><img class="th" src="/files/${f.id}"></a>` : `<a href="/files/${f.id}">${esc(f.name)}</a>`).join('')}
<p><input type="file" id="f" multiple> <button type="button" onclick="up()">Upload</button></p></div>
<script>async function up(){for(const f of document.getElementById('f').files){await fetch('/incidents/${i.id}/file',{method:'POST',headers:{'x-name':encodeURIComponent(f.name)},body:f})}location.reload()}</script>`));
});
router.post('/incidents/:id/edit', (req, res) => {
  const b = req.body, before = db.prepare('SELECT * FROM incidents WHERE id=?').get(req.params.id);
  db.prepare('UPDATE incidents SET type=?,called_at=?,arrived_at=?,location=?,parties=?,injury=?,info=? WHERE id=?').run(b.type, b.called_at, b.arrived_at || null, b.location, b.parties, b.injury, b.info, req.params.id);
  audit(req, 'edit', 'incident', req.params.id, { before }); res.redirect('/incidents/' + req.params.id + '?ok=Saved');
});
router.post('/incidents/:id/review', need('admin', 'head'), (req, res) => {
  const before = db.prepare('SELECT findings,status,reviewed_by FROM incidents WHERE id=?').get(req.params.id);
  db.prepare('UPDATE incidents SET findings=?,status=?,reviewed_by=?,reviewed_at=? WHERE id=?').run(req.body.findings, req.body.status, req.user.username, nowLocal(), req.params.id);
  audit(req, 'review', 'incident', req.params.id, { before }); res.redirect('/incidents/' + req.params.id + '?ok=Saved');
});
router.post('/incidents/:id/contact', (req, res) => {
  const b = req.body; db.prepare('INSERT INTO inc_contacts(incident_id,who,at,outcome) VALUES(?,?,?,?)').run(req.params.id, b.who, b.at, b.outcome);
  audit(req, 'add', 'incident-contact', req.params.id, b); res.redirect('/incidents/' + req.params.id + '?ok=Saved');
});
router.post('/incidents/:id/file', express.raw({ type: () => true, limit: '20mb' }), (req, res) => {
  const name = decodeURIComponent(req.headers['x-name'] || 'file').replace(/[^\w.\- ]/g, '_'), p = path.join(DIR, 'uploads', crypto.randomBytes(6).toString('hex') + '_' + name);
  fs.writeFileSync(p, req.body);
  const r = db.prepare('INSERT INTO inc_files(incident_id,name,path,uploaded_at) VALUES(?,?,?,?)').run(req.params.id, name, p, new Date().toISOString());
  audit(req, 'upload', 'incident-file', req.params.id, { name }); res.json({ id: r.lastInsertRowid });
});
router.get('/files/:id', (req, res) => { const f = db.prepare('SELECT * FROM inc_files WHERE id=?').get(req.params.id); f ? res.sendFile(path.resolve(f.path)) : res.sendStatus(404); });
// Print view follows the layout of the office's sample report: narrative, then a summary block.
router.get('/incidents/:id/print', (req, res) => {
  const i = db.prepare('SELECT i.*,p.name prep FROM incidents i LEFT JOIN personnel p ON p.id=i.prepared_by WHERE i.id=?').get(req.params.id);
  if (!i) return res.sendStatus(404);
  res.send(`<!doctype html><meta charset="utf-8"><title>Incident ${i.id}</title><body style="font:16px Arial;max-width:750px;margin:30px auto"><h2>${esc(i.type.toUpperCase())} INCIDENT REPORT</h2>
<p style="white-space:pre-wrap">${esc(i.info)}</p><p><b>Location:</b> ${esc(i.location)}<br><b>Time:</b> ${fmt(i.called_at)}<br><b>Person(s) involved:</b> ${esc(i.parties)}<br><b>Incident:</b> ${esc(i.type)}<br><b>Injury Classification:</b> ${esc(i.injury)}</p>
${i.findings ? `<p><b>Findings / follow-up:</b><br><span style="white-space:pre-wrap">${esc(i.findings)}</span></p>` : ''}<p>Prepared by: ${esc(i.prep)}<br>Reviewed by: ${esc(i.reviewed_by)}</p></body>`);
});
module.exports = router;
