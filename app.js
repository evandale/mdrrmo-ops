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
  const inUse = db.prepare("SELECT id,name,status FROM evac_centers WHERE active=1 AND status IN ('Open','Full') ORDER BY name").all();
  const evacAlert = inUse.length ? `<p class="warn">Evacuation centers in use: ${inUse.map(r => `<a href="/evacuation/${r.id}">${esc(r.name)} (${r.status})</a>`).join(', ')}</p>` : '';
  const W = `+${require('./config').expiryWarnDays} days`;
  const low = db.prepare('SELECT i.id,i.name,i.unit,i.low_level,COALESCE(SUM(l.qty),0) q FROM stock_items i LEFT JOIN stock_lots l ON l.item_id=i.id WHERE i.active=1 AND i.low_level>0 GROUP BY i.id HAVING q<=i.low_level').all();
  const soon = db.prepare("SELECT i.id,i.name,l.expiry,l.qty,i.unit FROM stock_lots l JOIN stock_items i ON i.id=l.item_id WHERE l.qty>0 AND l.expiry!='' AND l.expiry<=date('now','localtime',?) ORDER BY l.expiry").all(W);
  const late = db.prepare("SELECT l.id,l.borrower,i.name,l.qty-l.returned_qty out,l.due_on FROM stock_loans l JOIN stock_items i ON i.id=l.item_id WHERE l.status!='Returned' AND l.due_on!='' AND l.due_on<date('now','localtime') ORDER BY l.due_on").all();
  const supplyAlerts = (low.length ? `<p class="warn">Low stock: ${low.map(r => `<a href="/supplies/items/${r.id}">${esc(r.name)} (${r.q} ${esc(r.unit)} left)</a>`).join(', ')}</p>` : '') + (soon.length ? `<p class="warn">Expired or expiring soon: ${soon.map(r => `<a href="/supplies/items/${r.id}">${esc(r.name)} ${r.qty} ${esc(r.unit)} (${r.expiry})</a>`).join(', ')}</p>` : '') + (late.length ? `<p class="warn">Overdue borrowed items: ${late.map(r => `<a href="/supplies/loans">${esc(r.name)} x${r.out} with ${esc(r.borrower)} (due ${r.due_on})</a>`).join(', ')}</p>` : '');
  const ex = db.prepare("SELECT id,requester,date(substr(incident_from,1,10),'+30 days') dl FROM cctv_requests WHERE status IN ('Received','Viewed in office') AND incident_from!='' AND date(substr(incident_from,1,10),'+30 days')<=date('now','localtime','+7 days') ORDER BY dl").all();
  const expiring = ex.length ? `<p class="warn">CCTV requests whose footage is about to be overwritten: ${ex.map(r => `<a href="/cctv/${r.id}">#${r.id} ${esc(r.requester)} (until ${r.dl})</a>`).join(', ')}</p>` : '';
  res.send(layout(req, 'MDRRMO Kauswagan', `<div class="quick"><a class="btn" href="/logs">New log entry</a><a class="btn" href="/rollcall">Start roll call</a><a class="btn" href="/incidents/new">New incident</a></div>${expiring}${evacAlert}${supplyAlerts}<p class="${mins === null || mins >= 120 ? 'warn' : 'card'}">Radio roll call: ${mins === null ? 'none recorded yet' : `last ${mins} min ago${mins >= 120 ? ' - OVERDUE' : ''}`}. <a href="/rollcall">Open roll call</a></p>
<div class="card"><h2>Current shift (${shift}, ${day})</h2>${teams.length ? teams.map(x => `<b>Team ${x.t}</b><table><tr><th>From</th><th>To</th><th>Monitor</th></tr>${x.p.slots.map(s => `<tr><td>${s.from}</td><td>${s.to}</td><td>${esc(s.name)}${s.from <= now && now < s.to ? ' &larr; now' : ''}</td></tr>`).join('')}</table>`).join('') : '<p>No roster saved for this shift yet. <a href="/roster">Set it up</a></p>'}</div>
<div class="card"><h2>Open incidents (${open.length})</h2>${open.map(i => `<p><a href="/incidents/${i.id}">#${i.id} ${esc(i.type)}</a> - ${esc(i.location)} (${fmt(i.called_at)})</p>`).join('') || '<p>None.</p>'}</div>`));
});
app.use(need(), require('./routes/roster'), require('./routes/logs'), require('./routes/incidents'), require('./routes/reports'), require('./routes/files').router, require('./routes/cctv'), require('./routes/activities'), require('./routes/documents'), require('./routes/dtr'), require('./routes/performance'), require('./routes/supplies'), require('./routes/evacuation'));
module.exports = app;
