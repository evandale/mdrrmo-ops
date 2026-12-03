const router = require('express').Router();
const { db } = require('../db');
const { layout, esc, today, fmt } = require('../ui');
const addDays = require('./roster').addDays;
const range = q => [q.from || addDays(today(), -30), q.to || today()];

router.get('/reports', (req, res) => {
  const [from, to] = range(req.query), D = 'substr(called_at,1,10) BETWEEN ? AND ?';
  const inc = db.prepare(`SELECT type,COUNT(*) n,SUM(CASE WHEN arrived_at IS NOT NULL AND (julianday(arrived_at)-julianday(called_at))*1440<=10 THEN 1 ELSE 0 END) fast,ROUND(AVG((julianday(arrived_at)-julianday(called_at))*1440),1) avg FROM incidents WHERE ${D} GROUP BY type`).all(from, to);
  const rc = db.prepare(`SELECT COUNT(*) n FROM rollcalls WHERE substr(at,1,10) BETWEEN ? AND ?`).get(from, to).n;
  const rr = db.prepare(`SELECT COALESCE(SUM(status='Answered'),0) a,COALESCE(SUM(status='No answer'),0) m FROM rc_results WHERE rollcall_id IN (SELECT id FROM rollcalls WHERE substr(at,1,10) BETWEEN ? AND ?)`).get(from, to);
  const duty = db.prepare(`SELECT COALESCE(NULLIF(duty,''),'(none tagged)') d,COUNT(*) n FROM logs WHERE substr(at,1,10) BETWEEN ? AND ? GROUP BY d`).all(from, to);
  const act = db.prepare('SELECT type,COUNT(*) n FROM activities WHERE date BETWEEN ? AND ? GROUP BY type').all(from, to);
  const cc = db.prepare('SELECT status,COUNT(*) n FROM cctv_requests WHERE substr(received_at,1,10) BETWEEN ? AND ? GROUP BY status').all(from, to);
  const list = db.prepare(`SELECT * FROM incidents WHERE ${D} ORDER BY called_at`).all(from, to);
  res.send(layout(req, 'Reports', `<form class="row card"><label>From <input type="date" name="from" value="${from}"></label><label>To <input type="date" name="to" value="${to}"></label><button>Show</button> <a class="btn noprint" href="/reports/incidents.csv?from=${from}&to=${to}">Download incidents (CSV)</a> <button type="button" onclick="print()">Print</button></form>
<h2>Incidents</h2><table><tr><th>Type</th><th>Count</th><th>Responded within 10 min</th><th>Avg response (min)</th></tr>${inc.map(r => `<tr><td>${esc(r.type)}</td><td>${r.n}</td><td>${r.fast}</td><td>${r.avg ?? ''}</td></tr>`).join('')}</table>
<h2>Radio roll calls</h2><p>${rc} roll calls recorded · ${rr.a} answered · ${rr.m} no answer</p>
<h2>Trainings and activities</h2><table><tr><th>Type</th><th>Count</th></tr>${act.map(r => `<tr><td>${esc(r.type)}</td><td>${r.n}</td></tr>`).join('')}</table>
<h2>CCTV requests</h2><table><tr><th>Status</th><th>Count</th></tr>${cc.map(r => `<tr><td>${esc(r.status)}</td><td>${r.n}</td></tr>`).join('')}</table>
<h2>Logbook entries by duty</h2><table><tr><th>Duty</th><th>Entries</th></tr>${duty.map(r => `<tr><td>${esc(r.d)}</td><td>${r.n}</td></tr>`).join('')}</table>
<h2>Incident list</h2><table><tr><th>No.</th><th>When</th><th>Type</th><th>Location</th><th>Status</th></tr>${list.map(i => `<tr><td>${i.id}</td><td>${fmt(i.called_at)}</td><td>${esc(i.type)}</td><td>${esc(i.location)}</td><td>${esc(i.status)}</td></tr>`).join('')}</table>
<p class="muted">Counts only. Ratings (Q, E, T, A) are decided by the office head.</p>`));
});
router.get('/reports/incidents.csv', (req, res) => {
  const [from, to] = range(req.query), q = s => '"' + String(s ?? '').replace(/"/g, '""') + '"';
  const rows = db.prepare('SELECT * FROM incidents WHERE substr(called_at,1,10) BETWEEN ? AND ? ORDER BY called_at').all(from, to);
  res.type('text/csv').set('Content-Disposition', 'attachment; filename=incidents.csv')
    .send(['No,Type,Call received,Arrived,Location,Parties,Injury,Initial information,Findings,Status'].concat(rows.map(i => [i.id, i.type, i.called_at, i.arrived_at, i.location, i.parties, i.injury, i.info, i.findings, i.status].map(q).join(','))).join('\n'));
});
module.exports = router;
