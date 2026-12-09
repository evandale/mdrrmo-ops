const router = require('express').Router();
const { db, audit } = require('../db');
const { layout, esc, opts, today } = require('../ui');
const { need } = require('../auth');
const HOURS = { day: [8, 20], night: [20, 32], full: [8, 32] }; // shift start/end hour (full = 24h, ends 8am next day)
const SHIFT_NAME = { day: 'Day shift', night: 'Night shift', full: '24-hour duty' };
const SHIFT_TIME = { day: '8:00 AM to 8:00 PM', night: '8:00 PM to 8:00 AM next day', full: '8:00 AM to 8:00 AM next day' };
const STATUS = [['present', 'Present'], ['off', 'Day off'], ['leave', 'On leave'], ['absent', 'Absent']];
const DAYS = [['mon', 'Mon'], ['tue', 'Tue'], ['wed', 'Wed'], ['thu', 'Thu'], ['fri', 'Fri'], ['sat', 'Sat'], ['sun', 'Sun']];
const WD = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const cap = k => k.charAt(0).toUpperCase() + k.slice(1);
const addDays = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const dow = d => new Date(d + 'T00:00:00Z').getUTCDay();
const weekStart = d => addDays(d, -((dow(d) + 6) % 7)); // weeks run Monday to Sunday
const longDate = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
const hm = h => { const m = Math.round(h * 60) % 1440; return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };
const other = t => t === 'A' ? 'B' : 'A';

// ---------- Team schedule ----------
// One team is the morning team for a whole week (Monday to Sunday) and the teams switch every Monday.
// The morning team works the day shift Monday to Saturday and the 24-hour duty on Sunday; the other team works the nights.
if (!db.prepare('SELECT 1 FROM team_anchors').get()) db.prepare('INSERT INTO team_anchors VALUES(?,?)').run(weekStart(today()), 'A'); // for now Team A; admin can switch
function morningTeam(d) {
  const w = weekStart(d), a = db.prepare('SELECT * FROM team_anchors WHERE week_start<=? ORDER BY week_start DESC LIMIT 1').get(w) || db.prepare('SELECT * FROM team_anchors ORDER BY week_start LIMIT 1').get();
  const weeks = Math.round((Date.parse(w) - Date.parse(a.week_start)) / 604800000);
  return Math.abs(weeks) % 2 === 0 ? a.morning_team : other(a.morning_team);
}
const duty = d => { const m = morningTeam(d); return dow(d) === 0 ? [{ shift: 'full', team: m }] : [{ shift: 'day', team: m }, { shift: 'night', team: other(m) }]; };
function currentDuty(now = new Date()) { // a shift belongs to the date it started on, so 3am Monday is still Sunday's 24-hour duty
  const h = now.getHours(), x = new Date(now); x.setMinutes(x.getMinutes() - x.getTimezoneOffset());
  let d = x.toISOString().slice(0, 10); if (h < 8) d = addDays(d, -1);
  const s = duty(d); return { day: d, ...(s.length === 1 ? s[0] : h >= 8 && h < 20 ? s[0] : s[1]) };
}
const currentShift = () => currentDuty().shift;

// ---------- Roster plan ----------
const us = d => { const [y, m, dd] = d.split('-'); return `${m}/${dd}/${y}`; };
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const versionFor = (team, day) => db.prepare('SELECT * FROM order_versions WHERE team=? AND effective<=? ORDER BY effective DESC LIMIT 1').get(team, day);
// The order saved on its start date is used as written; every calendar day after it moves one step (last name to the top)
// until a newer order starts. People added later go to the end of the saved order; people no longer listed are skipped.
function resolveOrder(ver, day, monitors) {
  const ok = new Set(monitors.map(p => p.id)), base = JSON.parse(ver.seq).filter(id => ok.has(id));
  monitors.forEach(p => { if (!base.includes(p.id)) base.push(p.id); });
  const n = base.length; if (n < 2) return base;
  const k = ((daysBetween(ver.effective, day) % n) + n) % n;
  return k ? base.slice(n - k).concat(base.slice(0, n - k)) : base;
}
// Statuses: designated days off are marked automatically; a saved roster always wins. Order: the saved order for that date
// (see above); before any order has been saved the older proposal is used (last roster's cycle, last person moved to the front).
function plan(team, day, shift) {
  const ppl = db.prepare('SELECT id,name,role,duty,days_off,is_leader FROM personnel WHERE team=? AND active=1 ORDER BY id').all(team), wd = WD[dow(day)];
  const driver = p => p.duty === 'driver', dflt = p => (p.days_off || '').split(',').includes(wd) ? 'off' : 'present';
  const saved = db.prepare('SELECT person_id,status,ord FROM roster WHERE team=? AND day=? AND shift=?').all(team, day, shift);
  const mon = ppl.filter(p => !driver(p)), ver = versionFor(team, day), vord = ver ? resolveOrder(ver, day, mon) : null;
  let rows;
  if (saved.length) {
    const m = Object.fromEntries(saved.map(r => [r.person_id, r])), keep = isLocked(day) ? ppl.filter(p => m[p.id]) : ppl; // a locked roster keeps only the people it was saved with
    rows = keep.map((p, i) => ({ ...p, driver: driver(p), status: m[p.id]?.status || dflt(p), ord: driver(p) ? 900 + i : vord ? vord.indexOf(p.id) + 1 : m[p.id]?.ord ?? 900 + i }));
  } else {
    let order = [];
    if (!vord) {
      for (const back of [1, 2]) { const r = db.prepare('SELECT person_id FROM roster WHERE team=? AND day=? ORDER BY ord').all(team, addDays(day, -back)); if (r.length) { order = r.map(x => x.person_id); break; } }
      order = order.filter(id => mon.some(p => p.id === id));
      if (order.length > 1) order.unshift(order.pop());
      mon.forEach(p => { if (!order.includes(p.id)) order.push(p.id); });
    } else order = vord;
    rows = ppl.map((p, i) => ({ ...p, driver: driver(p), status: dflt(p), ord: driver(p) ? 900 + i : order.indexOf(p.id) + 1 }));
  }
  rows.sort((a, b) => (a.driver - b.driver) || a.ord - b.ord);
  const on = rows.filter(r => r.status === 'present' && !r.driver), [a, b] = HOURS[shift], len = (b - a) / (on.length || 1);
  const by = ver ? (ver.set_by ? (db.prepare('SELECT name FROM personnel WHERE id=?').get(ver.set_by) || {}).name : ver.user) : null;
  return { rows, saved: saved.length > 0, order: ver ? { effective: ver.effective, by } : null, slots: on.map((r, i) => ({ name: r.name, from: hm(a + i * len), to: hm(a + (i + 1) * len) })), drivers: rows.filter(r => r.driver && r.status === 'present').map(r => r.name) };
}

// ---------- Rules, saving and the change log ----------
const bad = (req, res, m) => res.status(400).send(layout(req, 'Not saved', `<p class="bad">${esc(m)}</p><p><a class="btn" href="javascript:history.back()">Back</a></p>`));
const LABEL = { present: 'Present', off: 'Day off', leave: 'On leave', absent: 'Absent' };
// A roster can be changed for N days after its date (default 7, set by admin). 0 means never lock.
const getLockDays = () => { const r = db.prepare("SELECT value FROM settings WHERE key='roster_lock_days'").get(), v = parseInt(r ? r.value : process.env.ROSTER_LOCK_DAYS ?? '7'); return Number.isFinite(v) && v >= 0 ? v : 7; };
const isLocked = day => { const n = getLockDays(); return n > 0 && (Date.parse(today()) - Date.parse(day)) / 86400000 > n; };
const leadersOf = team => db.prepare('SELECT id,name FROM personnel WHERE team=? AND active=1 AND is_leader=1 ORDER BY name').all(team);
// Statuses and the monitoring order are kept in the same roster rows; each save changes only what its tab owns,
// and every difference is written to roster_log (who, when, old, new).
function applyRoster(req, o) {
  const p = plan(o.team, o.day, o.shift), was = p.saved;
  const note0 = (db.prepare('SELECT note FROM handover WHERE team=? AND day=? AND shift=?').get(o.team, o.day, o.shift) || {}).note || '';
  const next = p.rows.map(r => ({ ...r, ns: o.status && LABEL[o.status[r.id]] ? o.status[r.id] : r.status, no: o.ord && Number.isFinite(o.ord[r.id]) ? o.ord[r.id] : r.ord }));
  const seq = (rows, f) => rows.filter(r => !r.driver).sort((a, b) => f(a) - f(b)).map(r => r.name);
  const oldSeq = seq(p.rows, r => r.ord).join(' > '), newSeq = seq(next, r => r.no).join(' > '), note1 = o.note === undefined ? note0 : String(o.note || '');
  const ch = [];
  if (!was) ch.push({ kind: 'created', new: Object.keys(LABEL).map(k => { const n = next.filter(r => r.ns === k).map(r => r.name); return n.length ? `${LABEL[k]}: ${n.join(', ')}` : ''; }).filter(Boolean).join('; ') + (newSeq ? `. Order: ${newSeq}` : '') });
  else {
    next.forEach(r => { if (r.ns !== r.status) ch.push({ kind: 'status', person: r.id, old: r.status, new: r.ns }); });
    if (oldSeq !== newSeq) ch.push({ kind: 'order', old: oldSeq, new: newSeq });
    if (note1 !== note0) ch.push({ kind: 'note', old: note0, new: note1 });
  }
  if (was && !ch.length) return false;
  const before = db.prepare('SELECT * FROM roster WHERE team=? AND day=? AND shift=?').all(o.team, o.day, o.shift), at = new Date().toISOString();
  db.transaction(() => {
    db.prepare('DELETE FROM roster WHERE team=? AND day=? AND shift=?').run(o.team, o.day, o.shift);
    next.forEach(r => db.prepare('INSERT INTO roster VALUES(?,?,?,?,?,?)').run(o.team, o.day, o.shift, r.id, r.ns, r.no));
    if (o.note !== undefined) db.prepare('INSERT OR REPLACE INTO handover VALUES(?,?,?,?,?)').run(o.team, o.day, o.shift, note1, o.by || null);
    ch.forEach(c => db.prepare('INSERT INTO roster_log(at,team,day,shift,kind,person_id,old,new,by_person,user) VALUES(?,?,?,?,?,?,?,?,?,?)').run(at, o.team, o.day, o.shift, c.kind, c.person || null, c.old || '', c.new || '', o.by || null, req.user.username));
  })();
  audit(req, 'save', 'roster', `${o.team} ${o.day} ${o.shift}`, { before });
  return true;
}
const logRows = (where, ...a) => db.prepare(`SELECT g.*,p.name pname,b.name bname FROM roster_log g LEFT JOIN personnel p ON p.id=g.person_id LEFT JOIN personnel b ON b.id=g.by_person ${where} ORDER BY g.id DESC LIMIT 300`).all(...a);
const describe = g => g.kind === 'created' ? `Roster created. ${esc(g.new)}` : g.kind === 'status' ? `<b>${esc(g.pname)}</b>: ${LABEL[g.old] || esc(g.old)} &rarr; <b>${LABEL[g.new] || esc(g.new)}</b>` : g.kind === 'order' ? `Monitoring order saved, starting ${us(g.day)}:<br><span class="muted">${esc(g.old)}</span><br>&rarr; <b>${esc(g.new)}</b>` : `Handover note edited${g.new ? `: &ldquo;${esc(g.new.slice(0, 120))}&rdquo;` : ' (cleared)'}`;
const logTable = (rows, withRoster) => `<table><tr><th>When</th>${withRoster ? '<th>Roster</th>' : ''}<th>What changed</th><th>By</th></tr>${rows.map(g => `<tr><td style="white-space:nowrap">${g.at.slice(0, 16).replace('T', ' ')}</td>${withRoster ? `<td><a href="/roster?day=${g.day}&shift=${g.shift}&team=${g.team}&tab=log">Team ${g.team} ${g.day} ${SHIFT_NAME[g.shift]}</a></td>` : ''}<td>${describe(g)}</td><td style="white-space:nowrap">${esc(g.bname || g.user)}<br><span class="muted">login: ${esc(g.user)}</span></td></tr>`).join('')}</table>`;
function save(kind) {
  return (req, res) => {
    const b = req.body, team = req.user.team || b.team;
    if (!HOURS[b.shift] || !/^\d{4}-\d\d-\d\d$/.test(b.day || '') || !['A', 'B'].includes(team)) return bad(req, res, 'This roster could not be found.');
    if (isLocked(b.day)) return bad(req, res, `This roster is locked: it is more than ${getLockDays()} days old and can no longer be changed.`);
    const by = db.prepare('SELECT id FROM personnel WHERE id=? AND team=? AND active=1').get(b.by, team);
    if (kind !== 'all' && !by) return bad(req, res, 'Choose who is saving this.');
    const status = {}, ord = {};
    db.prepare('SELECT id FROM personnel WHERE team=? AND active=1').all(team).forEach(r => { if (b['st_' + r.id] !== undefined) status[r.id] = b['st_' + r.id]; if (b['ord_' + r.id] !== undefined && b['ord_' + r.id] !== '') ord[r.id] = parseInt(b['ord_' + r.id]); });
    const done = applyRoster(req, { team, day: b.day, shift: b.shift, by: by && by.id, status, ord: kind === 'attendance' ? undefined : ord, note: b.note });
    res.redirect(`/roster?team=${team}&day=${b.day}&shift=${b.shift}&tab=attendance&ok=${done ? 'Attendance saved' : 'Nothing was changed'}`);
  };
}
router.post('/roster', save('all')); router.post('/roster/attendance', save('attendance'));
// The monitoring order is saved once and starts on the date being viewed. Later dates follow it (one step a day) until another order starts.
router.post('/roster/order', (req, res) => {
  const b = req.body, own = !!req.user.team, team = req.user.team || b.team;
  if (!HOURS[b.shift] || !/^\d{4}-\d\d-\d\d$/.test(b.day || '') || !['A', 'B'].includes(team)) return bad(req, res, 'This roster could not be found.');
  if (isLocked(b.day)) return bad(req, res, `This date is locked: it is more than ${getLockDays()} days old, so an order can no longer start on it.`);
  const by = db.prepare('SELECT id FROM personnel WHERE id=? AND team=? AND active=1').get(b.by, team);
  if (own) { if (!by) return bad(req, res, 'Choose who is saving this.'); const L = leadersOf(team); if (L.length && !L.some(x => x.id === by.id)) return bad(req, res, "Only the team leader can set the monitoring order. Choose the team leader's name."); }
  else if (b.by && !by) return bad(req, res, 'Choose a member of this team, or leave it as admin.');
  const mon = db.prepare("SELECT id,name FROM personnel WHERE team=? AND active=1 AND duty!='driver' ORDER BY id").all(team);
  const given = mon.map(p => [p.id, parseInt(b['ord_' + p.id])]).filter(x => Number.isFinite(x[1])).sort((x, y) => x[1] - y[1]).map(x => x[0]);
  if (!given.length) return bad(req, res, 'No order was sent.');
  mon.forEach(p => { if (!given.includes(p.id)) given.push(p.id); });
  const name = Object.fromEntries(mon.map(p => [p.id, p.name])), p0 = plan(team, b.day, b.shift), had = versionFor(team, b.day);
  const oldSeq = p0.rows.filter(r => !r.driver).map(r => r.name).join(' > '), newSeq = given.map(id => name[id]).join(' > ');
  if (had && oldSeq === newSeq) return res.redirect(`/roster?team=${team}&day=${b.day}&shift=${b.shift}&tab=order&ok=Nothing was changed`);
  const at = new Date().toISOString(), before = db.prepare('SELECT * FROM order_versions WHERE team=? AND effective=?').get(team, b.day) || null;
  db.transaction(() => {
    db.prepare('INSERT OR REPLACE INTO order_versions VALUES(?,?,?,?,?,?)').run(team, b.day, JSON.stringify(given), by ? by.id : null, at, req.user.username);
    db.prepare('INSERT INTO roster_log(at,team,day,shift,kind,person_id,old,new,by_person,user) VALUES(?,?,?,?,?,?,?,?,?,?)').run(at, team, b.day, b.shift, 'order', null, oldSeq, newSeq, by ? by.id : null, req.user.username);
  })();
  audit(req, 'save-order', 'monitoring-order', `${team} ${b.day}`, { before });
  res.redirect(`/roster?team=${team}&day=${b.day}&shift=${b.shift}&tab=order&ok=Order saved. It starts on ${us(b.day)}`);
});
router.post('/roster/settings', need('admin', 'head'), (req, res) => {
  const raw = String(req.body.lock_days || '').trim(), v = parseInt(raw);
  if (!/^\d{1,4}$/.test(raw) || !(v >= 0)) return bad(req, res, 'Enter a whole number of days (0 means never lock).');
  const before = getLockDays(); db.prepare("INSERT OR REPLACE INTO settings VALUES('roster_lock_days',?)").run(String(v));
  audit(req, 'setting', 'roster-lock-days', v, { before, now: v }); res.redirect(`/roster?ok=${v ? 'Rosters now lock after ' + v + ' days' : 'Roster locking is switched off'}`);
});
router.post('/roster/morning', need('admin', 'head'), (req, res) => {
  const team = req.body.team === 'B' ? 'B' : 'A', w = weekStart(today()), before = db.prepare('SELECT * FROM team_anchors ORDER BY week_start').all();
  db.prepare('INSERT OR REPLACE INTO team_anchors VALUES(?,?)').run(w, team);
  audit(req, 'switch-morning-team', 'team-schedule', w, { before, now: team }); res.redirect(`/roster?ok=Team ${team} is now the morning team this week`);
});
router.get('/roster/log', (req, res) => {
  const rows = req.user.team ? logRows('WHERE g.team=?', req.user.team) : logRows('');
  res.send(layout(req, 'Roster change log', `<p class="muted">Every change to attendance, the monitoring order and handover notes, newest first (last 300).</p>${logTable(rows, true)}<p><a class="btn sec" href="/roster">Back to the roster</a></p>`));
});

// ---------- Roster page ----------
const weekTable = (day, sel) => {
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart(day), i)), t = today();
  const head = days.map(d => `<th class="${d === t ? 'now' : ''}">${cap(WD[dow(d)])}<br><span style="font-weight:400">${d.slice(5)}</span></th>`).join('');
  const cell = (d, shift) => { const s = duty(d).find(x => x.shift === shift); return s ? `<td class="t${s.team}${sel && sel.day === d && sel.shift === s.shift ? ' sel' : ''}"><a href="/roster?day=${d}&shift=${s.shift}&team=${s.team}">Team ${s.team}</a></td>` : ''; };
  const sundayFull = d => `<td rowspan="2" class="full t${duty(d)[0].team}${sel && sel.day === d ? ' sel' : ''}"><a href="/roster?day=${d}&shift=full&team=${duty(d)[0].team}">Team ${duty(d)[0].team}<br>24 hours</a></td>`;
  const rowOf = shift => days.map(d => dow(d) === 0 ? (shift === 'day' ? sundayFull(d) : '') : cell(d, shift)).join('');
  return `<table class="week"><tr><th></th>${head}</tr><tr><th>Day<br>8am-8pm</th>${rowOf('day')}</tr><tr><th>Night<br>8pm-8am</th>${rowOf('night')}</tr></table>`;
};
const pillFor = st => `<span class="pill ${st === 'present' ? 'green' : st === 'absent' ? 'red' : ''}">${LABEL[st]}</span>`;
const slotsPanel = (p, shift, note) => `<aside class="card stick"><h2>Who monitors CCTV, and when</h2><p class="muted"><span id="np">${p.slots.length}</span> monitors present. ${shift === 'full' ? 'The 24 hours are' : 'The shift is'} divided equally.</p><ol id="slots" class="slots">${p.slots.map(s => `<li><b>${s.from} - ${s.to}</b> ${esc(s.name)}</li>`).join('')}</ol><p style="margin-bottom:0"><b>Drivers on duty:</b> <span id="drv">${p.drivers.map(esc).join(', ') || 'none'}</span></p>${note || ''}</aside>`;
const slotsJs = `const hm=h=>{const m=Math.round(h*60)%1440;return String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0')};
function render(){const rs=[...document.querySelectorAll('tr[data-n]')].filter(r=>(r.dataset.s||r.querySelector('select').value)==='present'),on=rs.filter(r=>r.dataset.d==='0'),L=(B-A)/(on.length||1),ul=document.getElementById('slots');ul.innerHTML='';
on.forEach((r,i)=>{const li=document.createElement('li'),b=document.createElement('b');b.textContent=hm(A+i*L)+' - '+hm(A+(i+1)*L);li.append(b,' '+r.dataset.n);ul.append(li)});
document.getElementById('np').textContent=on.length;document.getElementById('drv').textContent=rs.filter(r=>r.dataset.d==='1').map(r=>r.dataset.n).join(', ')||'none'}`;

router.get('/roster', (req, res) => {
  const q = req.query, cd = currentDuty(), own = req.user.team, isStaff = !own;
  const day = /^\d{4}-\d\d-\d\d$/.test(q.day || '') ? q.day : cd.day, slots = duty(day);
  let slot = slots.find(s => s.shift === q.shift && (!q.team || s.team === q.team));
  if (!slot && HOURS[q.shift] && (q.team === 'A' || q.team === 'B')) slot = { shift: q.shift, team: q.team, unscheduled: true };
  if (!slot) slot = own ? slots.find(s => s.team === own) : (day === cd.day ? slots.find(s => s.shift === cd.shift) : slots[0]);
  const mine = slot && (!own || slot.team === own), mt = morningTeam(today());
  const cards = slots.map(s => `<a class="duty${slot && s.shift === slot.shift && s.team === slot.team ? ' sel' : ''}${!own || s.team === own ? '' : ' off'}" href="/roster?day=${day}&shift=${s.shift}&team=${s.team}"><span class="pill team${s.team}">Team ${s.team}</span> <b>${SHIFT_NAME[s.shift]}</b><br><span class="muted">${SHIFT_TIME[s.shift]}</span></a>`).join('');
  let main = '';
  if (!slot) main = `<p class="info">Team ${esc(own)} has no duty on ${longDate(day)}.</p>`;
  else if (!mine) main = `<p class="info">This is Team ${slot.team}'s duty. You can only change your own team's roster.</p>`;
  else {
    const tab = ['attendance', 'order', 'log', 'month'].includes(q.tab) ? q.tab : 'attendance', team = slot.team, locked = isLocked(day), lockDays = getLockDays();
    const p = plan(team, day, slot.shift), [a, b] = HOURS[slot.shift], sched = slots.find(s => s.shift === slot.shift);
    const h = db.prepare('SELECT * FROM handover WHERE team=? AND day=? AND shift=?').get(team, day, slot.shift) || {};
    const base = `/roster?day=${day}&shift=${slot.shift}&team=${team}`, mons = p.rows.filter(r => !r.driver), drv = p.rows.filter(r => r.driver);
    const hidden = `<input type="hidden" name="team" value="${team}"><input type="hidden" name="day" value="${day}"><input type="hidden" name="shift" value="${slot.shift}">`;
    const offTxt = r => r.days_off ? ` · day off: ${r.days_off.split(',').map(cap).join(', ')}` : '';
    const who = r => `<td><b>${esc(r.name)}</b>${r.is_leader ? ' <span class="pill">Team leader</span>' : ''}<br><span class="muted">${esc(r.role)}${offTxt(r)}</span></td>`;
    const chips = `${p.saved ? '<span class="pill green">Saved</span>' : '<span class="pill amber">Not saved yet</span>'} ${p.order ? `<span class="pill">Order saved on ${us(p.order.effective)}</span>` : '<span class="pill amber">No order saved yet</span>'} ${lockDays ? (locked ? '<span class="pill red">Locked: can no longer be changed</span>' : `<span class="pill">Can be changed until ${addDays(day, lockDays)}</span>`) : ''}`;
    const lockNote = locked ? `<p class="warn">This roster is more than ${lockDays} days old, so it is locked. It is kept as the attendance record and can no longer be changed. (Admin sets the number of days at the bottom of this page.)</p>` : '';
    const tabs = [['attendance', 'Attendance'], ['order', 'Monitoring order'], ['log', 'Change log'], ['month', 'Month attendance']];
    let body = '';
    if (tab === 'attendance') {
      const sel = r => locked ? `<td>${pillFor(r.status)}</td>` : `<td><select name="st_${r.id}" onchange="col(this)">${opts(STATUS, r.status)}</select></td>`;
      body = `${p.saved || locked ? '' : '<p class="warn">Not saved yet. Days off are filled in from each person\'s schedule. Check them, then press Save attendance.</p>'}
<div class="cols"><form method="post" action="/roster/attendance" id="rf" class="card">${hidden}<h2>Attendance and status</h2>
<p class="legend"><span style="background:#dcf3e3">Present</span><span style="background:#e4e7ec">Day off / On leave</span><span style="background:#fde8e6">Absent</span></p>
<table class="big"><tr><th>#</th><th>CCTV monitors</th><th>Status today</th></tr>${[...mons, ...(drv.length ? ['hdr'] : []), ...drv].map((r, i) => r === 'hdr' ? '<tr><th colspan="3">Drivers (not on CCTV monitoring)</th></tr>' : `<tr class="st-${r.status}" data-n="${esc(r.name)}" data-d="${r.driver ? 1 : 0}"><td>${r.driver ? '' : i + 1}</td>${who(r)}${sel(r)}</tr>`).join('')}</table>
<p class="muted">${p.order ? `Order for this day: saved on <b>${us(p.order.effective)}</b>.` : 'No order has been saved for this team yet.'} It is set on the <a href="${base}&tab=order">Monitoring order</a> tab, not here. Drivers are not on CCTV monitoring.</p>
${locked ? `<p><b>Handover note:</b> ${esc(h.note) || '<span class="muted">none</span>'}</p>` : `<label>Handover note (open incidents, who is absent, pending items)</label><textarea name="note" rows="3">${esc(h.note)}</textarea><label>Recorded by</label><select name="by">${opts(p.rows.map(r => [r.id, r.name]))}</select><div class="savebar"><button>Save attendance</button><span class="muted">Every change is written to the change log.</span></div>`}</form>
${slotsPanel(p, slot.shift)}</div>${locked ? '' : `<script>(function(){const A=${a},B=${b};${slotsJs}window.col=function(s){s.closest('tr').className='st-'+s.value;render();markDirty()}})()</script>`}`;
    } else if (tab === 'order') {
      const L = leadersOf(team), vers = db.prepare('SELECT v.*,p.name pname FROM order_versions v LEFT JOIN personnel p ON p.id=v.set_by WHERE v.team=? ORDER BY v.effective DESC').all(team);
      const nm = Object.fromEntries(db.prepare('SELECT id,name FROM personnel WHERE team=?').all(team).map(r => [r.id, r.name])), nextV = db.prepare('SELECT effective FROM order_versions WHERE team=? AND effective>? ORDER BY effective LIMIT 1').get(team, day);
      const byOpts = (L.length ? L : mons).map(r => [r.id, r.name]), pre = isStaff ? [['', 'Admin (not a team member)']] : [];
      body = `<div class="cols"><form method="post" action="/roster/order" id="of" class="card">${hidden}<h2>Monitoring order for ${us(day)}</h2>
<p><b>Order in effect:</b> ${p.order ? `saved on <b>${us(p.order.effective)}</b> by <b>${esc(p.order.by)}</b>` : 'none saved yet. The names are in the Personnel list order. Save the order to start it.'}</p>
<p class="muted">The team leader or admin saves the order once. It starts on <b>${us(day)}</b>; after that each day moves one step (the last name goes to the top) until a new order is saved. Earlier dates keep the order saved for them.${nextV ? ` A different order was saved for <b>${us(nextV.effective)}</b>; from that date it keeps its own order.` : ''}</p>
<table class="big"><tr><th>#</th><th>Name</th><th>Today</th>${locked ? '' : '<th>Move</th>'}</tr>${mons.map((r, i) => `<tr data-n="${esc(r.name)}" data-d="0" data-s="${r.status}"><td class="pos">${i + 1}</td>${who(r)}<td>${pillFor(r.status)}</td>${locked ? '' : `<td style="white-space:nowrap"><input type="hidden" class="o" name="ord_${r.id}" value="${r.ord}"><button type="button" class="sec" onclick="mv(this,-1)" title="Move up">&#9650;</button> <button type="button" class="sec" onclick="mv(this,1)" title="Move down">&#9660;</button></td>`}</tr>`).join('')}</table>
${drv.length ? `<p class="muted">Not in the order (drivers): ${drv.map(r => esc(r.name)).join(', ')}</p>` : ''}
${locked ? '' : `${L.length ? '' : '<p class="warn">No team leader is marked for this team yet. Admin can mark one on the Personnel page; until then any team member can set the order.</p>'}<label>Set by${L.length ? ' (team leader)' : ''}</label><select name="by"${isStaff ? ' data-optional="1"' : ''}>${opts([...pre, ...byOpts])}</select><div class="savebar"><button>Save order from ${us(day)} onward</button><span class="muted">Saved orders are listed below and in the change log.</span></div>`}</form>
${slotsPanel(p, slot.shift)}</div>
<div class="card"><h2>Order history &middot; Team ${team}</h2>${vers.length ? `<table><tr><th>Starts on</th><th>Saved by</th><th>Order as saved (day one)</th><th>Saved at</th></tr>${vers.map(v => `<tr class="${p.order && v.effective === p.order.effective ? 'st-present' : ''}"><td><b>${us(v.effective)}</b></td><td>${esc(v.pname || v.user)}</td><td>${JSON.parse(v.seq).map(id => esc(nm[id] || '?')).join(' &gt; ')}</td><td class="muted">${v.at.slice(0, 16).replace('T', ' ')}</td></tr>`).join('')}</table><p class="muted" style="margin-bottom:0">The highlighted line is the order in effect on ${us(day)}.</p>` : '<p class="muted" style="margin:0">No order has been saved yet.</p>'}</div>
${locked ? '' : `<script>(function(){const A=${a},B=${b};${slotsJs}window.mv=function(b,d){const r=b.closest('tr'),t=r.parentNode,o=d<0?r.previousElementSibling:r.nextElementSibling;if(o&&o.querySelector('input.o')){d<0?t.insertBefore(r,o):t.insertBefore(o,r);[...t.querySelectorAll('tr')].filter(x=>x.querySelector('input.o')).forEach((x,n)=>{x.querySelector('input.o').value=n+1;x.querySelector('.pos').textContent=n+1});render();markDirty()}}})()</script>`}`;
    } else if (tab === 'log') {
      const rows = logRows("WHERE g.team=? AND ((g.day=? AND g.shift=?) OR (g.kind='order' AND g.day=?))", team, day, slot.shift, day);
      body = `<div class="card"><h2>Change log for this roster</h2>${rows.length ? logTable(rows, false) : '<p class="muted">No changes recorded yet.</p>'}<p style="margin-bottom:0"><a href="/roster/log">See the changes to all rosters</a></p></div>`;
    } else {
      const ym = /^\d{4}-\d\d$/.test(q.month || '') ? q.month : day.slice(0, 7), [yy, mm] = ym.split('-').map(Number), n = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
      const people = db.prepare('SELECT id,name,duty FROM personnel WHERE team=? AND active=1 ORDER BY duty,name').all(team);
      const got = {}; db.prepare('SELECT person_id,day,status FROM roster WHERE team=? AND day BETWEEN ? AND ?').all(team, `${ym}-01`, `${ym}-${String(n).padStart(2, '0')}`).forEach(r => { got[r.person_id + '|' + +r.day.slice(8)] = r.status; });
      const L1 = { present: 'P', off: 'O', leave: 'L', absent: 'A' }, prev = addDays(`${ym}-01`, -1).slice(0, 7), next = addDays(`${ym}-${String(n).padStart(2, '0')}`, 1).slice(0, 7);
      body = `<div class="card"><h2>Attendance for ${new Date(Date.UTC(yy, mm - 1, 1)).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })} &middot; Team ${team}</h2>
<p><a class="btn sec" href="${base}&tab=month&month=${prev}">&larr; Earlier month</a> <a class="btn sec" href="${base}&tab=month&month=${next}">Later month &rarr;</a> <button type="button" class="sec noprint" onclick="print()">Print</button></p>
<p class="legend"><span class="cP">P Present</span><span class="cO">O Day off</span><span class="cL">L On leave</span><span class="cA">A Absent</span></p>
<div style="overflow-x:auto"><table class="mgrid"><tr><th class="nm">Name</th>${Array.from({ length: n }, (_, i) => `<th>${i + 1}</th>`).join('')}<th>P</th><th>O</th><th>L</th><th>A</th></tr>${people.map(x => { const cnt = { present: 0, off: 0, leave: 0, absent: 0 }; const cells = Array.from({ length: n }, (_, i) => { const st = got[x.id + '|' + (i + 1)]; if (st) cnt[st]++; return `<td class="${st ? 'c' + L1[st] : ''}" title="${st ? LABEL[st] : 'no roster saved'}">${st ? L1[st] : ''}</td>`; }).join(''); return `<tr><td class="nm">${esc(x.name)}${x.duty === 'driver' ? ' <span class="muted">(driver)</span>' : ''}</td>${cells}<td>${cnt.present}</td><td>${cnt.off}</td><td>${cnt.leave}</td><td>${cnt.absent}</td></tr>`; }).join('')}</table></div>
<p class="muted" style="margin-bottom:0">Built from the saved rosters. A blank box means no roster was saved for that day.</p></div>`;
    }
    main = `${slot.unscheduled ? `<p class="warn">Team ${team} is not the scheduled team for this shift (Team ${sched ? sched.team : '?'} is). You can still save if the teams swapped duty.</p>` : ''}${p.rows.length ? '' : '<p class="warn">No personnel in this team yet. Ask admin to add them under Personnel.</p>'}
<h2 style="margin-top:0">Team ${team} &middot; ${SHIFT_NAME[slot.shift]} &middot; ${longDate(day)} <span style="font-size:.8rem;font-weight:400">${chips}</span></h2>${lockNote}
<div class="tabs">${tabs.map(([k, l]) => `<a href="${base}&tab=${k}" class="${tab === k ? 'on' : ''}">${l}</a>`).join('')}</div>${body}`;
  }
  res.send(layout(req, 'Roster and monitoring', `<p class="info">Right now: <b>Team ${cd.team} &middot; ${SHIFT_NAME[cd.shift]}</b> (${SHIFT_TIME[cd.shift]})</p>
<form class="card row"><div><label>Date</label><input type="date" name="day" value="${day}"></div><div><label>&nbsp;</label><button>Show this date</button></div><div><label>&nbsp;</label><a class="btn sec" href="/roster?day=${addDays(day, -1)}">&larr; Day before</a> <a class="btn sec" href="/roster?day=${addDays(day, 1)}">Day after &rarr;</a> <a class="btn sec" href="/roster">Today</a></div></form>
<h2 style="margin-top:0">${longDate(day)}: who is on duty</h2><div class="duties">${cards}</div>${main}
<div class="card"><h2>This week at a glance</h2>${weekTable(day, slot ? { day, shift: slot.shift } : null)}<p class="muted" style="margin-bottom:0">The morning team works days Monday to Saturday and the 24-hour duty on Sunday. The teams switch every Monday.</p></div>
${isStaff ? `<div class="card"><h2>Morning team</h2><p>This week's morning team is <span class="pill team${mt}">Team ${mt}</span>. If the teams need to switch, change it here.</p><form method="post" action="/roster/morning" onsubmit="return confirm('Make Team ${other(mt)} the morning team this week? The following weeks will continue from this.')"><input type="hidden" name="team" value="${other(mt)}"><button class="sec">Make Team ${other(mt)} the morning team this week</button></form></div>
<div class="card"><h2>Locking old rosters</h2><form method="post" action="/roster/settings" class="row"><div><label>Rosters cannot be changed after this many days</label><input name="lock_days" value="${getLockDays()}" inputmode="numeric"></div><div><label>&nbsp;</label><button class="sec">Save setting</button></div></form><p class="muted" style="margin-bottom:0">Now: ${getLockDays() ? 'a roster is locked ' + getLockDays() + ' days after its date.' : 'locking is off.'} Use 0 to switch locking off. Changing this setting is recorded.</p></div>` : ''}`, { wide: true }));
});

// ---------- Personnel (admin/head): team, type, assignment, designated days off. People are deactivated, never deleted. ----------
const ASSIGN = [['monitor', 'CCTV monitor'], ['driver', 'Driver only (no CCTV monitoring)']];
const parseOff = b => DAYS.map(d => d[0]).filter(k => b['off_' + k]);
router.get('/people', need('admin', 'head'), (req, res) => {
  const rows = db.prepare('SELECT * FROM personnel ORDER BY active DESC,team,name').all();
  const chips = (p, f) => DAYS.map(([k, l]) => `<label class="chip"><input type="checkbox" name="off_${k}" value="1" ${(p.days_off || '').split(',').includes(k) ? 'checked' : ''} ${f ? `form="${f}"` : ''} onchange="two(this)"> ${l}</label>`).join('');
  res.send(layout(req, 'Personnel', `<form method="post" action="/people" class="card"><h2>Add a person</h2><div class="row"><div><label>Full name</label><input name="name" required></div><div><label>Team</label><select name="team">${opts(['A', 'B'])}</select></div><div><label>Type</label><select name="emp_type">${opts([['regular', 'Regular'], ['job order', 'Job order']])}</select></div><div><label>Role (team leader, radio operator...)</label><input name="role"></div><div><label>Assignment</label><select name="duty">${opts(ASSIGN)}</select></div><div><label>&nbsp;</label><label class="chip"><input type="checkbox" name="is_leader" value="1"> Team leader</label></div></div>
<label>Designated days off (up to two, they stay until changed)</label><div>${chips({})}</div><br><button>Add person</button></form>
<table class="big"><tr><th>Name</th><th>Team</th><th>Type</th><th>Role</th><th>Assignment</th><th>Team leader</th><th>Designated days off</th><th>Listed</th><th></th></tr>${rows.map(r => `<tr><td><input name="name" form="pf${r.id}" value="${esc(r.name)}"></td><td><select name="team" form="pf${r.id}">${opts(['A', 'B'], r.team)}</select></td><td><select name="emp_type" form="pf${r.id}">${opts([['regular', 'Regular'], ['job order', 'Job order']], r.emp_type)}</select></td><td><input name="role" form="pf${r.id}" value="${esc(r.role)}"></td><td><select name="duty" form="pf${r.id}">${opts(ASSIGN, r.duty)}</select></td><td><label class="chip"><input type="checkbox" name="is_leader" value="1" form="pf${r.id}" ${r.is_leader ? 'checked' : ''}> Leader</label></td><td style="min-width:300px">${chips(r, 'pf' + r.id)}</td><td><select name="active" form="pf${r.id}">${opts([[1, 'Yes'], [0, 'No']], r.active)}</select></td><td><button form="pf${r.id}">Save</button></td></tr>`).join('')}</table>
${rows.map(r => `<form id="pf${r.id}" method="post" action="/people/${r.id}"></form>`).join('')}
<script>function two(el){if([...el.form.elements].filter(x=>x.name&&x.name.indexOf('off_')===0&&x.checked).length>2){el.checked=false;alert('Choose at most two days off.')}}</script>`, { wide: true }));
});
router.post('/people', need('admin', 'head'), (req, res) => {
  const b = req.body, off = parseOff(b); if (off.length > 2) return bad(req, res, 'Choose at most two designated days off.');
  const r = db.prepare('INSERT INTO personnel(name,team,emp_type,role,duty,days_off,is_leader) VALUES(?,?,?,?,?,?,?)').run(b.name, b.team, b.emp_type, b.role, b.duty === 'driver' ? 'driver' : 'monitor', off.join(','), b.is_leader ? 1 : 0);
  audit(req, 'add', 'personnel', r.lastInsertRowid, b); res.redirect('/people');
});
router.post('/people/:id', need('admin', 'head'), (req, res) => {
  const b = req.body, off = parseOff(b); if (off.length > 2) return bad(req, res, 'Choose at most two designated days off.');
  const before = db.prepare('SELECT * FROM personnel WHERE id=?').get(req.params.id);
  db.prepare('UPDATE personnel SET name=?,team=?,emp_type=?,role=?,active=?,duty=?,days_off=?,is_leader=? WHERE id=?').run(b.name, b.team, b.emp_type, b.role, b.active, b.duty === 'driver' ? 'driver' : 'monitor', off.join(','), b.is_leader ? 1 : 0, req.params.id);
  audit(req, 'edit', 'personnel', req.params.id, { before }); res.redirect('/people');
});
module.exports = Object.assign(router, { versionFor, resolveOrder, isLocked, getLockDays, applyRoster, plan, currentShift, currentDuty, duty, morningTeam, weekStart, addDays, HOURS, SHIFT_NAME, SHIFT_TIME });
