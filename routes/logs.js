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
  res.send(layout(req, 'Radio roll call', `<p class="warn">${due}</p>
${st.length ? '' : '<p class="warn">No stakeholders yet. Admin adds them under Stakeholders.</p>'}
<form method="post" class="card"><div class="row"><div><label>Date and time</label><input type="datetime-local" name="at" value="${nowLocal()}" required></div><div><label>Radio operator</label><select name="operator_id" required>${opts(people(req).map(p => [p.id, p.name]))}</select></div></div>
<table><tr><th>Stakeholder</th><th>Answered</th><th>No answer</th><th>Follow-up</th></tr>${st.map(s => `<tr><td>${esc(s.name)}<br><span class="muted">${esc(s.agency)}</span></td><td><input type="radio" name="s_${s.id}" value="Answered" required></td><td><input type="radio" name="s_${s.id}" value="No answer" required></td><td><input name="n_${s.id}"></td></tr>`).join('')}</table><button>Save roll call</button></form>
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
