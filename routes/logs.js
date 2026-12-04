const router = require('express').Router();
const { db, audit, people } = require('../db');
const { layout, esc, opts, nowLocal, fmt, DUTIES } = require('../ui');
const { need } = require('../auth');
const TYPES = [['general', 'General'], ['cctv', 'CCTV activity'], ['radio', 'Radio']];

router.get('/logs', (req, res) => {
  const { type = '', from = '' } = req.query;
  const rows = db.prepare(`SELECT l.*,p.name pname FROM logs l LEFT JOIN personnel p ON p.id=l.person_id WHERE (?='' OR l.type=?) AND (?='' OR l.at>=?) ORDER BY l.at DESC LIMIT 200`).all(type, type, from, from);
  res.send(layout(req, 'Logbook', `<form method="post" class="card"><div class="row"><div><label>Type</label><select name="type">${opts(TYPES)}</select></div><div><label>Date and time</label><input type="datetime-local" name="at" value="${nowLocal()}" required></div><div><label>Recorded by</label><select name="person_id" required>${opts(people(req).map(p => [p.id, p.name]))}</select></div><div><label>Duty (optional)</label><select name="duty"><option value=""></option>${opts(DUTIES)}</select></div></div>
<label>Location (for CCTV: which camera or place)</label><input name="location" style="width:100%"><label>What happened / notes</label><textarea name="notes" rows="3" required></textarea><button>Add entry</button></form>
<form class="row"><select name="type"><option value="">All types</option>${opts(TYPES, type)}</select><input type="date" name="from" value="${esc(from)}"><button>Filter</button></form>
<table><tr><th>When</th><th>Type</th><th>Location</th><th>Notes</th><th>Duty</th><th>By</th></tr>${rows.map(r => `<tr><td>${fmt(r.at)}</td><td>${esc(r.type)}</td><td>${esc(r.location)}</td><td>${esc(r.notes)}</td><td>${esc(r.duty)}</td><td>${esc(r.pname)}</td></tr>`).join('')}</table>`));
});
router.post('/logs', (req, res) => {
  const b = req.body, r = db.prepare('INSERT INTO logs(type,at,location,duty,notes,person_id,team,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(b.type, b.at, b.location, b.duty, b.notes, b.person_id, req.user.team, req.user.username, new Date().toISOString());
  audit(req, 'add', 'log', r.lastInsertRowid, b); res.redirect('/logs?ok=Entry saved');
});

// Radio roll call: every stakeholder must be marked, so a blank can never mean "forgot to write it".
router.get('/rollcall', (req, res) => {
  const st = db.prepare('SELECT * FROM stakeholders WHERE active=1 ORDER BY name').all();
  const hist = db.prepare(`SELECT r.at,p.name op,SUM(x.status='Answered') a,SUM(x.status='No answer') m,GROUP_CONCAT(CASE WHEN x.status='No answer' THEN s.name END,', ') missed
    FROM rollcalls r LEFT JOIN personnel p ON p.id=r.operator_id LEFT JOIN rc_results x ON x.rollcall_id=r.id LEFT JOIN stakeholders s ON s.id=x.stakeholder_id GROUP BY r.id ORDER BY r.at DESC LIMIT 12`).all();
  const mins = hist[0] ? Math.round((Date.now() - new Date(hist[0].at)) / 60000) : null;
  const due = mins === null ? 'No roll call recorded yet.' : mins >= 120 ? `Roll call is OVERDUE: last one was ${mins} min ago.` : `Last roll call ${mins} min ago. Next due in ${120 - mins} min.`;
  res.send(layout(req, 'Radio roll call', `<p class="${mins !== null && mins >= 120 ? 'warn' : 'info'}">${due}</p>
${st.length ? '' : '<p class="warn">No stakeholders yet. Admin adds them under Stakeholders.</p>'}
<form method="post" id="rc" class="card"><div class="row"><div><label>Date and time</label><input type="datetime-local" name="at" value="${nowLocal()}" required></div><div><label>Radio operator</label><select name="operator_id" required>${opts(people(req).map(p => [p.id, p.name]))}</select></div></div>
<p class="muted" style="margin:14px 0 4px">Tap one button for each stakeholder as they answer. Write a follow-up only for those who did not.</p>
<div>${st.map(s => `<div class="rcrow" data-id="${s.id}"><div><b>${esc(s.name)}</b><br><span class="muted">${esc(s.agency)}</span></div><div class="seg"><input type="radio" id="a${s.id}" name="s_${s.id}" value="Answered" required><label for="a${s.id}" class="yes">Answered</label><input type="radio" id="n${s.id}" name="s_${s.id}" value="No answer"><label for="n${s.id}" class="no">No answer</label></div><input class="note" name="n_${s.id}" placeholder="Follow-up: who was called, what next" hidden></div>`).join('')}</div>
<div class="savebar"><span id="rcCount" class="pill">0 of ${st.length} marked</span><button type="button" class="sec" id="rcAll">Mark the rest as Answered</button><button type="button" class="sec" id="rcNext">Go to next unmarked</button><button>Save roll call</button><span id="rcDraft" class="muted" hidden>Draft restored</span></div></form>
<script>(function(){const f=document.getElementById('rc'),rows=[...f.querySelectorAll('.rcrow')],K='mdrrmo.rcdraft',$=id=>document.getElementById(id);
function upd(){let n=0;rows.forEach(r=>{const y=r.querySelector('input[value="Answered"]').checked,x=r.querySelector('input[value="No answer"]').checked;r.classList.toggle('done',y||x);r.classList.toggle('miss',x);r.querySelector('.note').hidden=!x;if(y||x)n++});
$('rcCount').textContent=n+' of '+rows.length+' marked';$('rcCount').className='pill'+(n===rows.length&&n?' green':'');
const v={},t={};rows.forEach(r=>{const c=r.querySelector('input:checked');if(c)v[r.dataset.id]=c.value;t[r.dataset.id]=r.querySelector('.note').value});localStorage.setItem(K,JSON.stringify({t:Date.now(),v:v,n:t}))}
try{const d=JSON.parse(localStorage.getItem(K)||'null');if(d&&Date.now()-d.t<3*3600e3&&Object.keys(d.v).length){rows.forEach(r=>{const id=r.dataset.id;if(d.v[id])r.querySelector('input[value="'+d.v[id]+'"]').checked=true;if(d.n[id])r.querySelector('.note').value=d.n[id]});$('rcDraft').hidden=false}}catch(e){}
f.addEventListener('change',upd);f.addEventListener('input',upd);f.addEventListener('submit',()=>localStorage.removeItem(K));
$('rcAll').onclick=()=>{rows.forEach(r=>{if(!r.querySelector('input:checked'))r.querySelector('input[value="Answered"]').checked=true});upd();markDirty()};
$('rcNext').onclick=()=>{const r=rows.find(r=>!r.classList.contains('done'));if(r)r.scrollIntoView({block:'center',behavior:'smooth'})};upd()})()</script>
<h2>Recent roll calls</h2><table><tr><th>When</th><th>Operator</th><th>Answered</th><th>No answer</th><th>Missed</th></tr>${hist.map(h => `<tr><td>${fmt(h.at)}</td><td>${esc(h.op)}</td><td>${h.a ?? 0}</td><td>${h.m ?? 0}</td><td>${esc(h.missed)}</td></tr>`).join('')}</table>`));
});
router.post('/rollcall', (req, res) => {
  const b = req.body, st = db.prepare('SELECT id FROM stakeholders WHERE active=1').all();
  if (st.some(s => !['Answered', 'No answer'].includes(b['s_' + s.id]))) return res.status(400).send(layout(req, 'Roll call not saved', '<p class="bad">Mark every stakeholder as Answered or No answer, then save again.</p><p><a class="btn" href="/rollcall">Back</a></p>'));
  db.transaction(() => {
    const id = db.prepare('INSERT INTO rollcalls(at,team,operator_id,created_by) VALUES(?,?,?,?)').run(b.at, req.user.team, b.operator_id, req.user.username).lastInsertRowid;
    st.forEach(s => db.prepare('INSERT INTO rc_results VALUES(?,?,?,?)').run(id, s.id, b['s_' + s.id] || 'No answer', b['n_' + s.id] || ''));
    audit(req, 'add', 'rollcall', id, { at: b.at });
  })();
  res.redirect('/rollcall?ok=Roll call saved');
});
router.get('/stakeholders', need('admin', 'head'), (req, res) => {
  const rows = db.prepare('SELECT * FROM stakeholders ORDER BY active DESC,name').all();
  res.send(layout(req, 'Roll call stakeholders', `<form method="post" action="/stakeholders" class="row card"><input name="name" placeholder="Name" required><input name="agency" placeholder="Agency / barangay"><button>Add</button></form>
<table><tr><th>Name</th><th>Agency</th><th>Active</th><th></th></tr>${rows.map(r => `<form method="post" action="/stakeholders/${r.id}"><tr><td><input name="name" value="${esc(r.name)}"></td><td><input name="agency" value="${esc(r.agency)}"></td><td><select name="active">${opts([[1, 'Yes'], [0, 'No']], r.active)}</select></td><td><button>Save</button></td></tr></form>`).join('')}</table>`));
});
router.post('/stakeholders', need('admin', 'head'), (req, res) => { const r = db.prepare('INSERT INTO stakeholders(name,agency) VALUES(?,?)').run(req.body.name, req.body.agency); audit(req, 'add', 'stakeholder', r.lastInsertRowid, req.body); res.redirect('/stakeholders'); });
router.post('/stakeholders/:id', need('admin', 'head'), (req, res) => {
  const before = db.prepare('SELECT * FROM stakeholders WHERE id=?').get(req.params.id);
  db.prepare('UPDATE stakeholders SET name=?,agency=?,active=? WHERE id=?').run(req.body.name, req.body.agency, req.body.active, req.params.id);
  audit(req, 'edit', 'stakeholder', req.params.id, { before }); res.redirect('/stakeholders');
});
module.exports = router;
