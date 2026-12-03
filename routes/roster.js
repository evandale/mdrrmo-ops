const router = require('express').Router();
const { db, audit } = require('../db');
const { layout, esc, opts, today } = require('../ui');
const { need } = require('../auth');
const HOURS = { day: [8, 20], night: [20, 32], full: [8, 32] }; // shift start/end hour (full = 24h)
const SHIFTS = [['day', 'Day 8am-8pm'], ['night', 'Night 8pm-8am'], ['full', '24-hour 8am-8am']];
const STATUS = [['present', 'Present'], ['off', 'Day off'], ['leave', 'On leave'], ['absent', 'Absent']];
const addDays = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const hm = h => { const m = Math.round(h * 60) % 1440; return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };
const currentShift = () => { const h = new Date().getHours(); return h >= 8 && h < 20 ? 'day' : 'night'; };

// Proposed order: yesterday's full cycle with the last person moved to the front.
// Saved rosters (edited by the team leader) always win over the proposal.
function plan(team, day, shift) {
  const ppl = db.prepare('SELECT id,name,role FROM personnel WHERE team=? AND active=1 ORDER BY id').all(team);
  const saved = db.prepare('SELECT person_id,status,ord FROM roster WHERE team=? AND day=? AND shift=?').all(team, day, shift);
  let rows;
  if (saved.length) {
    const m = Object.fromEntries(saved.map(r => [r.person_id, r]));
    rows = ppl.map((p, i) => ({ ...p, status: m[p.id]?.status || 'present', ord: m[p.id]?.ord ?? 900 + i }));
  } else {
    const order = db.prepare('SELECT person_id FROM roster WHERE team=? AND day=? AND shift=? ORDER BY ord').all(team, addDays(day, -1), shift)
      .map(r => r.person_id).filter(id => ppl.some(p => p.id === id));
    if (order.length > 1) order.unshift(order.pop());
    ppl.forEach(p => { if (!order.includes(p.id)) order.push(p.id); });
    rows = ppl.map(p => ({ ...p, status: 'present', ord: order.indexOf(p.id) + 1 }));
  }
  rows.sort((a, b) => a.ord - b.ord);
  const on = rows.filter(r => r.status === 'present'), [a, b] = HOURS[shift], len = (b - a) / (on.length || 1);
  return { rows, saved: saved.length > 0, slots: on.map((r, i) => ({ name: r.name, from: hm(a + i * len), to: hm(a + (i + 1) * len) })) };
}

router.get('/roster', (req, res) => {
  const team = req.user.team || req.query.team || 'A', day = req.query.day || today(), shift = req.query.shift || currentShift();
  const p = plan(team, day, shift), h = db.prepare('SELECT * FROM handover WHERE team=? AND day=? AND shift=?').get(team, day, shift) || {};
  const tsel = req.user.team ? `<input value="Team ${esc(team)}" disabled>` : `<select name="team">${opts([['A', 'Team A'], ['B', 'Team B']], team)}</select>`;
  res.send(layout(req, 'Roster and monitoring', `
<form class="row card">${tsel}<input type="date" name="day" value="${day}"><select name="shift">${opts(SHIFTS, shift)}</select><button>Show</button></form>
${p.rows.length ? '' : '<p class="warn">No personnel in this team yet. Ask admin to add them under Personnel.</p>'}
${p.saved ? '' : '<p class="warn">Proposed order, not saved yet. Adjust if needed, then press Save.</p>'}
<form method="post" class="card"><input type="hidden" name="team" value="${team}"><input type="hidden" name="day" value="${day}"><input type="hidden" name="shift" value="${shift}">
<table><tr><th>Name</th><th>Status</th><th>Move</th></tr>${p.rows.map(r => `<tr class="st-${r.status}"><td>${esc(r.name)}<br><span class="muted">${esc(r.role)}</span></td><td><select name="st_${r.id}" onchange="col(this)">${opts(STATUS, r.status)}</select></td><td><input type="hidden" class="o" name="ord_${r.id}" value="${r.ord}"><button type="button" onclick="mv(this,-1)">&#9650;</button> <button type="button" onclick="mv(this,1)">&#9660;</button></td></tr>`).join('')}</table>
<label>Handover note (open incidents, who is absent, pending items)</label><textarea name="note" rows="3">${esc(h.note)}</textarea>
<label>Written by</label><select name="by">${opts(p.rows.map(r => [r.id, r.name]), h.by_person)}</select><br><button>Save roster</button></form>
<script>function mv(b,d){const r=b.closest('tr'),t=r.parentNode,o=d<0?r.previousElementSibling:r.nextElementSibling;if(o&&o.querySelector('input.o')){d<0?t.insertBefore(r,o):t.insertBefore(o,r);[...t.querySelectorAll('input.o')].forEach((i,n)=>i.value=n+1)}}function col(s){s.closest('tr').className='st-'+s.value}</script>
<h2>CCTV monitoring slots (present members)</h2><table><tr><th>From</th><th>To</th><th>Monitor</th></tr>${p.slots.map(s => `<tr><td>${s.from}</td><td>${s.to}</td><td>${esc(s.name)}</td></tr>`).join('')}</table>`));
});
router.post('/roster', (req, res) => {
  const b = req.body, team = req.user.team || b.team, ins = db.prepare('INSERT INTO roster VALUES(?,?,?,?,?,?)');
  const ids = db.prepare('SELECT id FROM personnel WHERE team=? AND active=1').all(team).map(r => r.id);
  const before = db.prepare('SELECT * FROM roster WHERE team=? AND day=? AND shift=?').all(team, b.day, b.shift);
  db.transaction(() => {
    db.prepare('DELETE FROM roster WHERE team=? AND day=? AND shift=?').run(team, b.day, b.shift);
    ids.forEach(id => ins.run(team, b.day, b.shift, id, b['st_' + id] || 'present', parseInt(b['ord_' + id]) || 900));
    db.prepare('INSERT OR REPLACE INTO handover VALUES(?,?,?,?,?)').run(team, b.day, b.shift, b.note, b.by || null);
  })();
  audit(req, 'save', 'roster', `${team} ${b.day} ${b.shift}`, { before });
  res.redirect(`/roster?team=${team}&day=${b.day}&shift=${b.shift}&ok=Roster saved`);
});

// Personnel list (admin/head). People are deactivated, never deleted.
router.get('/people', need('admin', 'head'), (req, res) => {
  const rows = db.prepare('SELECT * FROM personnel ORDER BY active DESC,team,name').all();
  res.send(layout(req, 'Personnel', `<form method="post" action="/people" class="row card"><input name="name" placeholder="Full name" required><select name="team">${opts(['A', 'B'])}</select><select name="emp_type">${opts([['regular', 'Regular'], ['job order', 'Job order']])}</select><input name="role" placeholder="Role (e.g. team leader, radio operator)"><button>Add</button></form>
<table><tr><th>Name</th><th>Team</th><th>Type</th><th>Role</th><th>Active</th><th></th></tr>${rows.map(r => `<form method="post" action="/people/${r.id}"><tr><td><input name="name" value="${esc(r.name)}"></td><td><select name="team">${opts(['A', 'B'], r.team)}</select></td><td><select name="emp_type">${opts([['regular', 'Regular'], ['job order', 'Job order']], r.emp_type)}</select></td><td><input name="role" value="${esc(r.role)}"></td><td><select name="active">${opts([[1, 'Yes'], [0, 'No']], r.active)}</select></td><td><button>Save</button></td></tr></form>`).join('')}</table>`));
});
router.post('/people', need('admin', 'head'), (req, res) => {
  const b = req.body, r = db.prepare('INSERT INTO personnel(name,team,emp_type,role) VALUES(?,?,?,?)').run(b.name, b.team, b.emp_type, b.role);
  audit(req, 'add', 'personnel', r.lastInsertRowid, b); res.redirect('/people');
});
router.post('/people/:id', need('admin', 'head'), (req, res) => {
  const b = req.body, before = db.prepare('SELECT * FROM personnel WHERE id=?').get(req.params.id);
  db.prepare('UPDATE personnel SET name=?,team=?,emp_type=?,role=?,active=? WHERE id=?').run(b.name, b.team, b.emp_type, b.role, b.active, req.params.id);
  audit(req, 'edit', 'personnel', req.params.id, { before }); res.redirect('/people');
});
module.exports = Object.assign(router, { plan, currentShift, addDays, HOURS });
