const router = require('express').Router();
const { db, audit } = require('../db');
const { layout, esc, opts, today } = require('../ui');
const C = require('../config');
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pad = n => String(n).padStart(2, '0');
const TIME = /^\d\d:\d\d$/;
function span(ym, period) { // job orders: 1st-15th or 16th-end; regular: whole month
  const [y, m] = ym.split('-').map(Number), n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const [a, b] = period === '1-15' ? [1, 15] : period === '16-end' ? [16, n] : [1, n];
  return { y, m, n, a, b, ym };
}
const wd = (s, d) => WD[new Date(Date.UTC(s.y, s.m - 1, d)).getUTCDay()];
const label = s => `${MONTHS[s.m - 1]} ${s.a}-${s.b}, ${s.y}`;
const t12 = v => { if (!TIME.test(v || '')) return esc(v); const [h, m] = v.split(':').map(Number); return `${h % 12 || 12}:${pad(m)} ${h < 12 ? 'AM' : 'PM'}`; };
const hrs = (a, b) => { if (!TIME.test(a || '') || !TIME.test(b || '')) return ''; let m = (+b.slice(0, 2) * 60 + +b.slice(3)) - (+a.slice(0, 2) * 60 + +a.slice(3)); if (m <= 0) m += 1440; return String(Math.round(m / 60 * 100) / 100); };
const load = (p, s) => Object.fromEntries(db.prepare('SELECT * FROM dtr_entries WHERE person_id=? AND day BETWEEN ? AND ?').all(p.id, `${s.ym}-01`, `${s.ym}-${pad(s.n)}`).map(r => [+r.day.slice(8), r]));
function target(req, res) { // team logins may only open people in their own team
  const p = db.prepare('SELECT * FROM personnel WHERE id=?').get(req.query.person || req.body.person);
  if (p && req.user.team && p.team !== req.user.team) { res.status(403).send(layout(req, 'Not allowed', '<p>This person is in another team.</p>')); return false; }
  return p || null;
}
const ctx = (req, p) => { const q = { ...req.query, ...req.body }, jo = p.emp_type === 'job order', ym = /^\d{4}-\d\d$/.test(q.month || '') ? q.month : today().slice(0, 7); return { jo, period: q.period || (jo ? (+today().slice(8) <= 15 ? '1-15' : '16-end') : 'full'), ym }; };

router.get('/dtr', (req, res) => {
  const list = req.user.team ? db.prepare('SELECT * FROM personnel WHERE active=1 AND team=? ORDER BY name').all(req.user.team) : db.prepare('SELECT * FROM personnel WHERE active=1 ORDER BY team,name').all();
  const p = req.query.person ? target(req, res) : null; if (p === false) return;
  const { jo, period, ym } = p ? ctx(req, p) : { period: 'full', ym: today().slice(0, 7) };
  const pick = `<form class="row card"><div><label>Person</label><select name="person" required><option value="">Choose...</option>${opts(list.map(x => [x.id, `${x.name} (${x.emp_type}, team ${x.team})`]), p && p.id)}</select></div><div><label>Month</label><input type="month" name="month" value="${ym}"></div><div><label>Period</label><select name="period">${opts([['full', 'Whole month (regular)'], ['1-15', '1st to 15th (job order)'], ['16-end', '16th to end (job order)']], period)}</select></div><button>Open</button></form>`;
  if (!p) return res.send(layout(req, 'Daily time record (DTR)', pick + '<p class="muted">Type the times from the signed sheet. Monday to Friday goes on the DTR. A Saturday, Sunday or 24-hour day goes to the overtime record (regular staff).</p>'));
  const s = span(ym, period), e = load(p, s), days = Array.from({ length: s.b - s.a + 1 }, (_, i) => s.a + i);
  const q = `person=${p.id}&month=${ym}&period=${period}`;
  res.send(layout(req, `DTR: ${p.name}`, `${pick}<p><a class="btn" href="/dtr/print?${q}">Print DTR${jo ? '' : ' and overtime record'}</a></p>
<form method="post" action="/dtr" class="card"><input type="hidden" name="person" value="${p.id}"><input type="hidden" name="month" value="${ym}"><input type="hidden" name="period" value="${period}"><h2>${label(s)}</h2>
<table><tr><th>Day</th><th>Time in</th><th>Time out</th><th>Remarks</th>${jo ? '' : '<th>OT in</th><th>OT out</th><th>OT hours</th><th>OT remarks</th>'}<th>Note</th></tr>${days.map(d => {
    const r = e[d] || {}, we = ['Sat', 'Sun'].includes(wd(s, d)), warn = we && (r.time_in || r.time_out) ? `<b class="bad">Weekend: ${jo ? 'the DTR is limited to 5 days a week' : 'goes to the overtime record, not the DTR'}</b>` : '';
    return `<tr class="${we ? 'st-off' : ''}"><td>${d} ${wd(s, d)}</td><td><input type="time" name="in_${d}" value="${esc(r.time_in)}"></td><td><input type="time" name="out_${d}" value="${esc(r.time_out)}"></td><td><input name="rem_${d}" value="${esc(r.remarks)}"></td>${jo ? '' : `<td><input type="time" name="oti_${d}" value="${esc(r.ot_in)}"></td><td><input type="time" name="oto_${d}" value="${esc(r.ot_out)}"></td><td><input name="oth_${d}" value="${esc(r.ot_hours)}" style="width:5em"></td><td><input name="otr_${d}" value="${esc(r.ot_remarks)}"></td>`}<td>${warn}</td></tr>`;
  }).join('')}</table><p class="muted">OT hours are filled in from the times if left blank; you can type your own.</p><button>Save</button></form>`));
});
router.post('/dtr', (req, res) => {
  const p = target(req, res); if (p === false) return; if (!p) return res.sendStatus(400);
  const b = req.body, { jo, period, ym } = ctx(req, p), s = span(ym, period), tm = v => TIME.test(v || '') ? v : '';
  const before = load(p, s);
  const up = db.prepare(`INSERT INTO dtr_entries(person_id,day,time_in,time_out,remarks,ot_in,ot_out,ot_hours,ot_remarks,updated_by,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(person_id,day) DO UPDATE SET time_in=excluded.time_in,time_out=excluded.time_out,remarks=excluded.remarks,ot_in=excluded.ot_in,ot_out=excluded.ot_out,ot_hours=excluded.ot_hours,ot_remarks=excluded.ot_remarks,updated_by=excluded.updated_by,updated_at=excluded.updated_at`);
  db.transaction(() => { for (let d = s.a; d <= s.b; d++) {
    const v = [tm(b['in_' + d]), tm(b['out_' + d]), b['rem_' + d] || '', jo ? '' : tm(b['oti_' + d]), jo ? '' : tm(b['oto_' + d]), '', jo ? '' : b['otr_' + d] || ''];
    v[5] = jo ? '' : (b['oth_' + d] || '').trim() || hrs(v[3], v[4]);
    if (v.some(Boolean) || before[d]) up.run(p.id, `${ym}-${pad(d)}`, ...v, req.user.username, new Date().toISOString());
  } })();
  audit(req, 'save', 'dtr', `${p.id} ${ym} ${period}`, { before });
  res.redirect(`/dtr?person=${p.id}&month=${ym}&period=${period}&ok=Saved`);
});

// Print view follows Civil Service Form No. 48 as in the office template: two copies side by side, then the overtime record (regular staff).
const block = (name, s, rows) => `<div class="b"><div class="sm">Civil Service Form No. 48</div><h3>DAILY TIME RECORD</h3><div class="nm">${esc(name)}</div><div class="cap">Name</div><div class="mo">For the month of ${label(s)}</div>
<div class="oh"><span>Official Hours For Arrival<br>&nbsp;&nbsp;&nbsp;&nbsp;and Departure</span><span>Regular Days ___________<br>&nbsp;&nbsp;&nbsp;Saturdays ___________</span></div>
<table><tr><th rowspan="2" colspan="2">Date</th><th colspan="2">AM</th><th colspan="2">PM</th><th rowspan="2">Remarks</th></tr><tr><th>ARRIVAL</th><th>DEPARTURE</th><th>ARRIVAL</th><th>DEPARTURE</th></tr>${rows}</table>
<p class="cert">I CERTIFY on my honor that the above is true and correct report of the work performed, record of which was made daily at the time of arrival at and from department from office</p>
<div class="nm" style="margin-top:22px">${esc(name)}</div><div class="cap">SIGNATURE OVER PRINTED NAME</div><p>VERIFIED as to the prescribed office hours</p><div class="nm" style="margin-top:14px">${esc(C.verifier.name)}</div><div class="cap">${esc(C.verifier.title)}</div><div class="cap">${esc(C.verifier.note)}</div></div>`;
router.get('/dtr/print', (req, res) => {
  const p = target(req, res); if (p === false) return; if (!p) return res.sendStatus(404);
  const { jo, period, ym } = ctx(req, p), s = span(ym, period), e = load(p, s), name = p.name.toUpperCase();
  const at = d => d >= s.a && d <= s.b ? e[d] || {} : {};
  const days = Array.from({ length: s.n }, (_, i) => i + 1);
  const rows = days.map(d => { const r = at(d), has = r.time_in || r.time_out; return `<tr><td>${d}</td><td>${wd(s, d)}</td><td>${t12(r.time_in)}</td><td>${has ? '-' : ''}</td><td>${has ? '-' : ''}</td><td>${t12(r.time_out)}</td><td>${esc(r.remarks)}</td></tr>`; }).join('');
  let total = 0;
  const ot = jo ? '' : `<div class="pg"><div class="b" style="width:70%;margin:auto"><p class="cap" style="text-align:center">${C.office.map(esc).join('<br>')}</p><h3>OVERTIME RECORD FOR THE MONTH OF ${MONTHS[s.m - 1].toUpperCase()} ${s.y}</h3><div class="nm">${esc(name)}</div><div class="cap">Name</div>
<table><tr><th colspan="2">DATE</th><th>REMARKS</th><th>TIME IN</th><th>TIME OUT</th><th>HOURS</th></tr>${days.map(d => { const r = at(d); total += parseFloat(r.ot_hours) || 0; return `<tr><td>${d}</td><td>${wd(s, d)}</td><td>${esc(r.ot_remarks)}</td><td>${t12(r.ot_in)}</td><td>${t12(r.ot_out)}</td><td>${esc(r.ot_hours)}</td></tr>`; }).join('')}
<tr><td colspan="5"><b>TOTAL NUMBER OF HOURS</b></td><td><b>${total ? Math.round(total * 100) / 100 : ''}</b></td></tr></table><div class="nm" style="margin-top:30px">${esc(C.otSigner.name)}</div><div class="cap">${esc(C.otSigner.title)}</div></div></div>`;
  res.send(`<!doctype html><meta charset="utf-8"><title>DTR ${esc(name)}</title><style>@page{size:A4 portrait;margin:8mm}body{font:9pt Arial;margin:0}.pg{page-break-before:always}.two{display:flex;gap:10px}.b{flex:1}h3{text-align:center;margin:2px 0}.sm{font-size:7pt}.nm{border-bottom:1px solid #000;text-align:center;font-weight:bold;min-height:14px}.cap{text-align:center;font-size:7.5pt}.mo{margin:4px 0}.oh{display:flex;justify-content:space-between;font-size:7.5pt;margin-bottom:3px}table{width:100%;border-collapse:collapse}td,th{border:1px solid #000;padding:0 2px;font-size:7.5pt;height:4.6mm;text-align:center}.cert{font-size:7pt;margin:6px 0 0}</style><body><div class="two">${block(name, s, rows)}${block(name, s, rows)}</div>${ot}</body>`);
});
module.exports = Object.assign(router, { span, label });
