const express = require('express');
const { db } = require('./db');
const { router: auth, mw, need, seed } = require('./auth');
const { css, layout, esc, today, fmt } = require('./ui');
const roster = require('./routes/roster');
seed();
const app = express();
app.use(express.urlencoded({ extended: false }));
app.use(mw);
app.get('/s.css', (req, res) => res.type('css').send(css));
app.use(auth);
app.get('/', need(), (req, res) => {
  const shift = roster.currentShift(), h = new Date().getHours(), day = h < 8 ? roster.addDays(today(), -1) : today();
  const now = String(h).padStart(2, '0') + ':' + String(new Date().getMinutes()).padStart(2, '0');
  const teams = ['A', 'B'].map(t => ({ t, p: roster.plan(t, day, shift) })).filter(x => x.p.saved);
  const open = db.prepare("SELECT id,type,location,called_at FROM incidents WHERE status!='Closed' ORDER BY called_at DESC").all();
  const last = db.prepare('SELECT at FROM rollcalls ORDER BY at DESC LIMIT 1').get(), mins = last ? Math.round((Date.now() - new Date(last.at)) / 60000) : null;
  res.send(layout(req, 'MDRRMO Kauswagan', `<p class="${mins === null || mins >= 120 ? 'warn' : 'card'}">Radio roll call: ${mins === null ? 'none recorded yet' : `last ${mins} min ago${mins >= 120 ? ' - OVERDUE' : ''}`}. <a href="/rollcall">Open roll call</a></p>
<div class="card"><h2>Current shift (${shift}, ${day})</h2>${teams.length ? teams.map(x => `<b>Team ${x.t}</b><table><tr><th>From</th><th>To</th><th>Monitor</th></tr>${x.p.slots.map(s => `<tr><td>${s.from}</td><td>${s.to}</td><td>${esc(s.name)}${s.from <= now && now < s.to ? ' &larr; now' : ''}</td></tr>`).join('')}</table>`).join('') : '<p>No roster saved for this shift yet. <a href="/roster">Set it up</a></p>'}</div>
<div class="card"><h2>Open incidents (${open.length})</h2>${open.map(i => `<p><a href="/incidents/${i.id}">#${i.id} ${esc(i.type)}</a> - ${esc(i.location)} (${fmt(i.called_at)})</p>`).join('') || '<p>None.</p>'}</div>`));
});
app.use(need(), require('./routes/roster'), require('./routes/logs'), require('./routes/incidents'), require('./routes/reports'));
app.listen(process.env.PORT || 8080, '0.0.0.0', () => console.log('MDRRMO system on port ' + (process.env.PORT || 8080)));
