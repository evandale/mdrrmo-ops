const express = require('express');
const path = require('path');
const { db } = require('./db');
const { router: auth, mw, need, seed } = require('./auth');
const { css, layout, esc, today, fmt } = require('./ui');
const roster = require('./routes/roster');
const C = require('./config');
seed();
const app = express();
app.use(express.urlencoded({ extended: false }));
app.use(mw);
app.get('/s.css', (req, res) => res.type('css').send(css));
app.use('/vendor/leaflet', express.static(path.join(__dirname, 'node_modules/leaflet/dist')));
app.use('/vendor/heat', express.static(path.join(__dirname, 'node_modules/leaflet.heat/dist')));
app.use('/vendor/pm', express.static(path.join(__dirname, 'node_modules/protomaps-leaflet/dist')));
app.use('/public', express.static(path.join(__dirname, 'public')));
app.use(auth);

app.get('/', need(), (req, res) => {
  const h = new Date().getHours(), shift = roster.currentShift(), day = h < 8 ? roster.addDays(today(), -1) : today();
  const hhmm = d => d.toTimeString().slice(0, 5), now = hhmm(new Date());
  const cd = roster.currentDuty(), cp = roster.plan(cd.team, cd.day, cd.shift);
  const open = db.prepare("SELECT id,type,location,called_at FROM incidents WHERE status!='Closed' ORDER BY called_at DESC LIMIT 8").all();
  const last = db.prepare('SELECT at FROM rollcalls ORDER BY at DESC LIMIT 1').get(), mins = last ? Math.round((Date.now() - new Date(last.at)) / 60000) : null;
  const logs = db.prepare('SELECT l.*,p.name pname FROM logs l LEFT JOIN personnel p ON p.id=l.person_id ORDER BY l.at DESC LIMIT 6').all();
  const link = (href, t) => `<a href="${href}">${t}</a>`, items = [];
  const ex = db.prepare("SELECT id,requester,date(substr(incident_from,1,10),'+30 days') dl FROM cctv_requests WHERE status IN ('Received','Viewed in office') AND incident_from!='' AND date(substr(incident_from,1,10),'+30 days')<=date('now','localtime','+7 days') ORDER BY dl").all();
  if (ex.length) items.push(['CCTV', 'red', `CCTV requests whose footage is about to be overwritten: ${ex.map(r => link('/cctv/' + r.id, `#${r.id} ${esc(r.requester)} (until ${r.dl})`)).join(', ')}`]);
  const inUse = db.prepare("SELECT id,name,status FROM evac_centers WHERE active=1 AND status IN ('Open','Full') ORDER BY name").all();
  if (inUse.length) items.push(['Evacuation', 'amber', `Evacuation centers in use: ${inUse.map(r => link('/evacuation/' + r.id, `${esc(r.name)} (${r.status})`)).join(', ')}`]);
  const W = `+${C.expiryWarnDays} days`;
  const low = db.prepare('SELECT i.id,i.name,i.unit,i.low_level,COALESCE(SUM(l.qty),0) q FROM stock_items i LEFT JOIN stock_lots l ON l.item_id=i.id WHERE i.active=1 AND i.low_level>0 GROUP BY i.id HAVING q<=i.low_level').all();
  if (low.length) items.push(['Supplies', 'amber', `Low stock: ${low.map(r => link('/supplies/items/' + r.id, `${esc(r.name)} (${r.q} ${esc(r.unit)} left)`)).join(', ')}`]);
  const soon = db.prepare("SELECT i.id,i.name,l.expiry,l.qty,i.unit FROM stock_lots l JOIN stock_items i ON i.id=l.item_id WHERE l.qty>0 AND l.expiry!='' AND l.expiry<=date('now','localtime',?) ORDER BY l.expiry").all(W);
  if (soon.length) items.push(['Supplies', 'amber', `Expired or expiring soon: ${soon.map(r => link('/supplies/items/' + r.id, `${esc(r.name)} ${r.qty} ${esc(r.unit)} (${r.expiry})`)).join(', ')}`]);
  const late = db.prepare("SELECT l.id,l.borrower,i.name,l.qty-l.returned_qty out,l.due_on FROM stock_loans l JOIN stock_items i ON i.id=l.item_id WHERE l.status!='Returned' AND l.due_on!='' AND l.due_on<date('now','localtime') ORDER BY l.due_on").all();
  if (late.length) items.push(['Supplies', 'red', `Overdue borrowed items: ${late.map(r => link('/supplies/loans', `${esc(r.name)} x${r.out} with ${esc(r.borrower)} (due ${r.due_on})`)).join(', ')}`]);
  const due = last ? hhmm(new Date(new Date(last.at).getTime() + 120 * 60000)) : '';
  const rc = mins === null ? '<p>No roll call recorded yet.</p>' : mins >= 120 ? `<p><span class="pill red">DUE NOW</span> Last roll call was at ${hhmm(new Date(last.at))} (${mins} min ago).</p>` : `<p>Last roll call at ${hhmm(new Date(last.at))} (${mins} min ago).<br><b>Next due at ${due}</b></p>`;
  res.send(layout(req, 'Today', `<div class="quick"><a class="btn" href="/logs">New log entry</a><a class="btn" href="/rollcall">Start roll call</a><a class="btn" href="/incidents/new">New incident</a></div>
<div class="dash"><div class="card"><h2>Needs attention</h2>${items.length ? `<ul class="att">${items.map(i => `<li><span class="pill ${i[1]}">${i[0]}</span> ${i[2]}</li>`).join('')}</ul>` : '<p class="muted">Nothing needs attention right now.</p>'}</div>
<div class="card"><h2>Radio roll call</h2>${rc}</div>
<div class="card"><h2>On duty now</h2><p><span class="pill team${cd.team}">Team ${cd.team}</span> <b>${roster.SHIFT_NAME[cd.shift]}</b> <span class="muted">${roster.SHIFT_TIME[cd.shift]}</span></p>${cp.saved ? `<table><tr><th>From</th><th>To</th><th>Monitors CCTV</th></tr>${cp.slots.map(s => `<tr><td>${s.from}</td><td>${s.to}</td><td>${esc(s.name)}${s.from <= now && now < s.to ? ' <span class="pill green">now</span>' : ''}</td></tr>`).join('')}</table>` : `<p class="muted">The roster for this shift is not saved yet.</p><p><a class="btn" href="/roster">Set up the roster</a></p>`}</div>
<div class="card"><h2>Open incidents (${open.length})</h2>${open.length ? `<ul class="att">${open.map(i => `<li>${link('/incidents/' + i.id, `#${i.id} ${esc(i.type)}`)} <span class="muted">${esc(i.location)}, ${fmt(i.called_at)}</span></li>`).join('')}</ul>` : '<p class="muted">None.</p>'}</div>
<div class="card"><h2>Latest logbook entries</h2>${logs.length ? `<ul class="att">${logs.map(l => `<li><span class="muted">${fmt(l.at)} · ${esc(l.type)} · ${esc(l.pname)}</span><br>${esc(String(l.notes || '').slice(0, 110))}</li>`).join('')}</ul><p>${link('/logs', 'Open the logbook')}</p>` : '<p class="muted">No entries yet.</p>'}</div></div>`));
});
app.use(need(), require('./routes/roster'), require('./routes/logs'), require('./routes/incidents'), require('./routes/reports'), require('./routes/files').router, require('./routes/cctv'), require('./routes/activities'), require('./routes/documents'), require('./routes/dtr'), require('./routes/performance'), require('./routes/supplies'), require('./routes/evacuation'), require('./routes/maps'));
module.exports = app;
