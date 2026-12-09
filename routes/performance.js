const router = require('express').Router();
const { db, audit } = require('../db');
const { layout, esc, opts, today, DUTIES } = require('../ui');
const C = require('../config');
const { span, label } = require('./dtr');
const { HOURS } = require('./roster');
const pad = n => String(n).padStart(2, '0');
const ADJ = { 5: 'OUTSTANDING', 4: 'VERY SATISFACTORY', 3: 'SATISFACTORY', 2: 'UNSATISFACTORY', 1: 'POOR' };
const bad = (req, res, code, m) => res.status(code).send(layout(req, 'Not available', `<p class="bad">${esc(m)}</p>`));
function person(req, res, id) { // team logins may only open people in their own team
  const p = db.prepare('SELECT * FROM personnel WHERE id=?').get(id);
  if (!p) { res.sendStatus(404); return null; }
  if (req.user.team && p.team !== req.user.team) { bad(req, res, 403, 'This person is in another team.'); return null; }
  return p;
}
const n = (sql, ...a) => db.prepare(sql).get(...a).n;
const people = (req, where) => db.prepare(`SELECT * FROM personnel WHERE active=1 ${where} ${req.user.team ? 'AND team=?' : ''} ORDER BY name`).all(...(req.user.team ? [req.user.team] : []));

// ---------- Evidence: counts from the system. They are suggestions; people and the head decide what is written and rated. ----------
function monitoring(pid, from, to) {
  let hours = 0, shifts = 0;
  db.prepare("SELECT r.team,r.day,r.shift FROM roster r JOIN personnel p ON p.id=r.person_id WHERE r.person_id=? AND r.status='present' AND p.duty!='driver' AND r.day BETWEEN ? AND ?").all(pid, from, to).forEach(r => { // drivers do not monitor CCTV
    const c = n("SELECT COUNT(*) n FROM roster r JOIN personnel p ON p.id=r.person_id WHERE r.team=? AND r.day=? AND r.shift=? AND r.status='present' AND p.duty!='driver'", r.team, r.day, r.shift), [a, b] = HOURS[r.shift]; hours += (b - a) / c; shifts++;
  });
  return { hours: Math.round(hours * 10) / 10, shifts };
}
const IND = ['CCTV 24 hours monitoring', 'Radio Monitoring and message receiving', 'Response to emergency call', 'Checking and cleaning of rescue equipment', 'Cleaning of office and area responsibility', 'Office driver', 'Assist BFP response', 'Other related function:'];
function evidence(pid, from, to) {
  const D = 'substr(at,1,10) BETWEEN ? AND ?', m = monitoring(pid, from, to);
  const duty = d => n(`SELECT COUNT(*) n FROM logs WHERE person_id=? AND duty=? AND ${D}`, pid, d, from, to);
  const cctv = n(`SELECT COUNT(*) n FROM logs WHERE person_id=? AND (type='cctv' OR duty=?) AND ${D}`, pid, DUTIES[0], from, to);
  const radio = n(`SELECT COUNT(*) n FROM logs WHERE person_id=? AND (type='radio' OR duty=?) AND ${D}`, pid, DUTIES[1], from, to);
  const rolls = n(`SELECT COUNT(*) n FROM rollcalls WHERE operator_id=? AND ${D}`, pid, from, to);
  const inc = n('SELECT COUNT(*) n FROM incidents WHERE prepared_by=? AND substr(called_at,1,10) BETWEEN ? AND ?', pid, from, to), d2 = duty(DUTIES[2]);
  return [
    { n: m.hours + cctv, text: `${m.hours} monitoring hours in ${m.shifts} shifts (roster), ${cctv} CCTV log entries` },
    { n: rolls + radio, text: `${rolls} roll calls as radio operator, ${radio} radio log entries` },
    { n: inc + d2, text: `${inc} incident reports prepared, ${d2} tagged log entries` },
    ...[3, 4, 5, 6, 7].map(i => { const c = duty(DUTIES[i]); return { n: c, text: `${c} tagged log entries` }; }),
  ];
}

// ---------- Accomplishment report (Form No. 1, job order employees) ----------
const accCtx = q => {
  const ym = /^\d{4}-\d\d$/.test(q.month || '') ? q.month : today().slice(0, 7), period = ['1-15', '16-end'].includes(q.period) ? q.period : (+today().slice(8) <= 15 ? '1-15' : '16-end'), s = span(ym, period);
  return { ym, period, s, from: `${ym}-${pad(s.a)}`, to: `${ym}-${pad(s.b)}` };
};
const accPerson = (req, res) => {
  const p = person(req, res, req.query.person || req.body.person); if (!p) return null;
  if (p.emp_type !== 'job order') { bad(req, res, 400, 'Form No. 1 is for job order employees. Regular staff use the IPCR.'); return null; }
  return p;
};
router.get('/accomplishment', (req, res) => {
  const c = accCtx(req.query), p = req.query.person ? accPerson(req, res) : null; if (req.query.person && !p) return;
  const pick = `<form class="row card"><div><label>Job order employee</label><select name="person" required><option value="">Choose...</option>${opts(people(req, "AND emp_type='job order'").map(x => [x.id, x.name]), p && p.id)}</select></div><div><label>Month</label><input type="month" name="month" value="${c.ym}"></div><div><label>Period</label><select name="period">${opts([['1-15', '1st to 15th'], ['16-end', '16th to end']], c.period)}</select></div><button>Open</button></form>`;
  if (!p) return res.send(layout(req, 'Accomplishment report (Form No. 1)', pick + '<p class="muted">The system suggests ticks and remarks from the logbook, roster and roll call records. The person edits them and the office head gives the rating.</p>'));
  const rec = db.prepare('SELECT * FROM acc_reports WHERE person_id=? AND ym=? AND period=?').get(p.id, c.ym, c.period), ev = evidence(p.id, c.from, c.to);
  const ticks = rec ? rec.ticks.split(',') : ev.slice(0, 7).map((e, i) => e.n > 0 ? String(i) : '').filter(Boolean);
  const remarks = rec ? rec.remarks : ev.slice(0, 7).map((e, i) => e.n > 0 ? `${IND[i]}: ${e.text}` : '').filter(Boolean).join('\n');
  const q = `person=${p.id}&month=${c.ym}&period=${c.period}`, head = req.user.role === 'head';
  res.send(layout(req, `Form No. 1: ${p.name}`, `${pick}<p><a class="btn" href="/accomplishment/print?${q}">Print</a></p>${rec ? '' : '<p class="warn">Not saved yet: ticks and remarks below are suggestions from the system records.</p>'}
<form method="post" action="/accomplishment" class="card"><input type="hidden" name="person" value="${p.id}"><input type="hidden" name="month" value="${c.ym}"><input type="hidden" name="period" value="${c.period}"><h2>Month of ${label(c.s)}</h2>
<label>Area</label>${['MDRRMO', 'BFP'].map(a => `<label><input type="checkbox" name="area_${a}" value="1" ${rec && rec.areas.split(',').includes(a) ? 'checked' : ''}> ${a}</label>`).join('')}
<table><tr><th>Performance indicator</th><th>From the system</th></tr>${IND.map((t, i) => `<tr><td><label><input type="checkbox" name="tick_${i}" value="1" ${ticks.includes(String(i)) ? 'checked' : ''}> ${t}</label>${i === 7 ? `<input name="other_text" value="${esc(rec && rec.other_text)}" style="width:100%">` : ''}</td><td>${i < 7 ? esc(ev[i].text) : ''}</td></tr>`).join('')}</table>
<label>Remarks</label><textarea name="remarks" rows="5">${esc(remarks)}</textarea>
<label>Rating (office head)</label><select name="rating" ${head ? '' : 'disabled'}><option value=""></option>${opts([5, 4, 3, 2, 1].map(r => [r, `${r} ${ADJ[r]}`]), rec && rec.rating)}</select><br><button>Save</button></form>`));
});
router.post('/accomplishment', (req, res) => {
  const p = accPerson(req, res); if (!p) return; const b = req.body, c = accCtx(b), key = [p.id, c.ym, c.period];
  const before = db.prepare('SELECT * FROM acc_reports WHERE person_id=? AND ym=? AND period=?').get(...key) || null;
  db.prepare(`INSERT INTO acc_reports(person_id,ym,period,areas,ticks,other_text,rating,remarks,updated_by,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(person_id,ym,period) DO UPDATE SET areas=excluded.areas,ticks=excluded.ticks,other_text=excluded.other_text,rating=excluded.rating,remarks=excluded.remarks,updated_by=excluded.updated_by,updated_at=excluded.updated_at`)
    .run(...key, ['MDRRMO', 'BFP'].filter(a => b['area_' + a]).join(','), IND.map((_, i) => b['tick_' + i] ? i : '').filter(x => x !== '').join(','), b.other_text || '', req.user.role === 'head' ? b.rating || '' : (before ? before.rating : ''), b.remarks || '', req.user.username, new Date().toISOString());
  audit(req, 'save', 'accomplishment', key.join(' '), { before }); res.redirect(`/accomplishment?person=${p.id}&month=${c.ym}&period=${c.period}&ok=Saved`);
});
router.get('/accomplishment/print', (req, res) => {
  const p = accPerson(req, res); if (!p) return; const c = accCtx(req.query);
  const r = db.prepare('SELECT * FROM acc_reports WHERE person_id=? AND ym=? AND period=?').get(p.id, c.ym, c.period) || { areas: '', ticks: '', other_text: '', rating: '', remarks: '' };
  const box = on => on ? '&#9746;' : '&#9744;', tk = r.ticks.split(',');
  res.send(`<!doctype html><meta charset="utf-8"><title>Form No. 1</title><style>@page{size:A4 portrait;margin:15mm}body{font:11pt Arial}table{width:100%;border-collapse:collapse;margin:10px 0}td,th{border:1px solid #000;padding:6px;vertical-align:top}.c{text-align:center}</style><body>
<p class="c"><b>ACCOMPLISHMENT REPORT</b><br>FORM NO. 1<br><b>MONTHLY OUTPUT OF JOB ORDER EMPLOYEE</b></p><p>MONTH OF ${label(c.s)}</p><p>DEPARTMENT: <b>MUNICIPAL DISASTER RISK REDUCTION AND MANAGEMENT OFFICE</b><br>AREA: ${box(r.areas.includes('MDRRMO'))}MDRRMO &nbsp; ${box(r.areas.includes('BFP'))}BFP</p>
<table><tr><th>PERFORMANCE INDICATOR</th><th style="width:70px">RATING</th><th>REMARKS</th></tr><tr><td>${IND.map((t, i) => `${box(tk.includes(String(i)))} ${t}${i === 7 ? ' ' + esc(r.other_text) : ''}`).join('<br>')}</td><td class="c">${esc(r.rating)}</td><td style="white-space:pre-wrap">${esc(r.remarks)}</td></tr><tr><td style="height:60px"></td><td></td><td></td></tr></table>
<table style="width:50%"><tr><th>NUMERICAL</th><th>ADJECTIVAL</th></tr>${[5, 4, 3, 2, 1].map(k => `<tr><td class="c">${k}</td><td>${ADJ[k]}</td></tr>`).join('')}</table>
<table style="border:0"><tr style="border:0"><td style="border:0">PREPARED BY:</td><td style="border:0">RATED BY:</td><td style="border:0">APPROVED BY:</td></tr><tr><td style="border:0;height:40px"></td><td style="border:0"></td><td style="border:0"></td></tr>
<tr><td style="border:0"><b>${esc(p.name.toUpperCase())}</b><br>JOB ORDER EMPLOYEE</td><td style="border:0"><b>${esc(C.otSigner.name)}</b><br>${esc(C.otSigner.title)}</td><td style="border:0"><b>${esc(C.verifier.name)}</b><br>${esc(C.verifier.title)}</td></tr></table></body>`);
});

// ---------- IPCR ----------
const SECTIONS = ['STRATEGIC PRIORITY', 'CORE FUNCTIONS', 'SUPPORT FUNCTIONS'];
const SOURCES = [['', 'No system count'], ['cap', 'Capacity development activities'], ['cleanup', 'Coastal cleanups'], ['events', 'Municipal event support'], ['emerg', 'Emergencies (incident reports)'], ['rolls', 'Radio roll calls']];
const SAMPLE = [ // starting wording taken from the IPCR sample the office uploaded; edit the targets for each person
  ['STRATEGIC PRIORITY', '1. Conduct Capacity Development Activities for LGU, Barangay, and Schools', 'Conducted 5 capacity development activities for LGU, Barangay, and schools from {period}.', 'cap'],
  ['CORE FUNCTIONS', '1. Operations and Warning', 'Responded to 20 emergencies within 10 minutes from {period}.', 'emerg'],
  ['CORE FUNCTIONS', '2. Prevention and Mitigation', 'Conducted 2 coastal cleanups within two hours from {period}.', 'cleanup'],
  ['CORE FUNCTIONS', '3. Monitor CCTV and Radio Base', 'Monitored CCTV cameras and conducted radio base taskforce roll calls every two hours from {period}.', 'rolls'],
  ['CORE FUNCTIONS', '4. Provide MDRRMO Support During Municipal Events', 'Rendered on-site MDRRMO support during municipal activities and events from {period}.', 'events'],
  ['SUPPORT FUNCTIONS', 'Utility Work', 'Rendered utility services within two hours from {period}.', ''],
];
const HALF = { 'Jan-Jun': ['01-01', '06-30', 'January to June'], 'Jul-Dec': ['07-01', '12-31', 'July to December'] };
const phrase = i => `${HALF[i.half][2]} ${i.year}`;
const rowAvg = r => [r.q, r.e, r.t, r.a].every(x => +x >= 1) ? ([r.q, r.e, r.t, r.a].reduce((s, x) => s + +x, 0) / 4) : null;
const finalAvg = rows => { const v = rows.filter(r => !r.void).map(rowAvg).filter(x => x !== null); return v.length ? Math.round(v.reduce((s, x) => s + x, 0) / v.length * 10) / 10 : null; };
const suggest = avg => avg === null ? '' : C.scale.find(([min]) => avg >= min)[1];
function counts(pid, i) {
  const f = `${i.year}-${HALF[i.half][0]}`, t = `${i.year}-${HALF[i.half][1]}`, act = ty => n('SELECT COUNT(*) n FROM activities WHERE type=? AND date BETWEEN ? AND ?', ty, f, t);
  const inc = n('SELECT COUNT(*) n FROM incidents WHERE substr(called_at,1,10) BETWEEN ? AND ?', f, t);
  const fast = n('SELECT COUNT(*) n FROM incidents WHERE substr(called_at,1,10) BETWEEN ? AND ? AND arrived_at IS NOT NULL AND (julianday(arrived_at)-julianday(called_at))*1440<=10', f, t);
  const mine = n('SELECT COUNT(*) n FROM incidents WHERE prepared_by=? AND substr(called_at,1,10) BETWEEN ? AND ?', pid, f, t);
  const rc = n('SELECT COUNT(*) n FROM rollcalls WHERE substr(at,1,10) BETWEEN ? AND ?', f, t), rcm = n('SELECT COUNT(*) n FROM rollcalls WHERE operator_id=? AND substr(at,1,10) BETWEEN ? AND ?', pid, f, t);
  return {
    cap: `${act('Capacity development / training')} activities (office-wide)`, cleanup: `${act('Coastal cleanup')} coastal cleanups (office-wide)`, events: `${act('Municipal event support')} municipal event activities (office-wide)`,
    emerg: `${inc} incident reports office-wide, ${fast} with responders arriving within 10 minutes, ${mine} prepared by this person`, rolls: `${rc} roll calls office-wide, ${rcm} as operator by this person`,
  };
}
const ipcrPerson = (req, res, i) => i ? person(req, res, i.person_id) : (res.sendStatus(404), null);
router.get('/ipcr', (req, res) => {
  const list = db.prepare('SELECT i.*,p.name,p.team FROM ipcr i JOIN personnel p ON p.id=i.person_id ORDER BY i.year DESC,i.half DESC,p.name').all().filter(r => !req.user.team || r.team === req.user.team);
  res.send(layout(req, 'IPCR', `<form method="post" action="/ipcr/new" class="row card"><div><label>Person</label><select name="person" required>${opts(people(req, '').map(x => [x.id, x.name]))}</select></div><div><label>Year</label><input name="year" value="${today().slice(0, 4)}" style="width:6em"></div><div><label>Period</label><select name="half">${opts([['Jan-Jun', 'January to June'], ['Jul-Dec', 'July to December']])}</select></div><button>Open or start IPCR</button></form>
<table><tr><th>Person</th><th>Period</th><th>Final average</th></tr>${list.map(r => `<tr><td><a href="/ipcr/${r.id}">${esc(r.name)}</a></td><td>${HALF[r.half][2]} ${r.year}</td><td>${finalAvg(db.prepare('SELECT * FROM ipcr_rows WHERE ipcr_id=?').all(r.id)) ?? ''}</td></tr>`).join('')}</table>`));
});
router.post('/ipcr/new', (req, res) => {
  const p = person(req, res, req.body.person); if (!p) return; const year = +req.body.year, half = req.body.half;
  if (!year || !HALF[half]) return bad(req, res, 400, 'Choose a year and period.');
  const old = db.prepare('SELECT id FROM ipcr WHERE person_id=? AND year=? AND half=?').get(p.id, year, half); if (old) return res.redirect('/ipcr/' + old.id);
  const id = db.prepare('INSERT INTO ipcr(person_id,year,half,updated_by,updated_at) VALUES(?,?,?,?,?)').run(p.id, year, half, req.user.username, new Date().toISOString()).lastInsertRowid;
  const prev = db.prepare('SELECT * FROM ipcr WHERE person_id=? AND id<>? ORDER BY year DESC,half DESC LIMIT 1').get(p.id, id), ins = db.prepare('INSERT INTO ipcr_rows(ipcr_id,ord,section,mfo,target,source) VALUES(?,?,?,?,?,?)'), np = phrase({ year, half });
  if (prev) db.prepare('SELECT * FROM ipcr_rows WHERE ipcr_id=? AND void=0 ORDER BY ord').all(prev.id).forEach((r, k) => ins.run(id, k, r.section, r.mfo, r.target.split(phrase(prev)).join(np), r.source));
  else SAMPLE.forEach((r, k) => ins.run(id, k, r[0], r[1], r[2].replace('{period}', np), r[3]));
  audit(req, 'add', 'ipcr', id, { person: p.id, year, half }); res.redirect(`/ipcr/${id}?ok=${prev ? 'Targets copied from the previous IPCR' : 'Started from the sample targets: edit them for this person'}`);
});
router.get('/ipcr/:id', (req, res) => {
  const i = db.prepare('SELECT * FROM ipcr WHERE id=?').get(req.params.id), p = ipcrPerson(req, res, i); if (!p) return;
  const rows = db.prepare('SELECT * FROM ipcr_rows WHERE ipcr_id=? ORDER BY ord').all(i.id), head = req.user.role === 'head', cn = counts(p.id, i), avg = finalAvg(rows);
  res.send(layout(req, `IPCR: ${p.name}`, `<p><a class="btn" href="/ipcr/${i.id}/print">Print</a> <span class="muted">${HALF[i.half][2]} ${i.year}</span></p>
<form method="post" action="/ipcr/${i.id}"><div class="card"><label>Ratee date (printed beside the signature)</label><input name="ratee_date" value="${esc(i.ratee_date)}"></div>
${rows.map(r => `<div class="card"><div class="row"><div><label>Section</label><select name="sec_${r.id}">${opts(SECTIONS, r.section)}</select></div><div style="flex:1"><label>MFO/PAP</label><input name="mfo_${r.id}" value="${esc(r.mfo)}" style="width:100%"></div><div><label>System count</label><select name="src_${r.id}">${opts(SOURCES, r.source)}</select></div></div>${cn[r.source] ? `<p class="muted">From the system: ${esc(cn[r.source])}</p>` : ''}
<label>Success indicator: target + measures</label><textarea name="tgt_${r.id}" rows="2">${esc(r.target)}</textarea><label>Actual accomplishment</label><textarea name="act_${r.id}" rows="2">${esc(r.actual)}</textarea>
<div class="row">${['q', 'e', 't', 'a'].map(k => `<div><label>${k.toUpperCase()}</label><select name="r${k}_${r.id}" ${head ? '' : 'disabled'}><option value=""></option>${opts([1, 2, 3, 4, 5], r[k])}</select></div>`).join('')}<div style="flex:1"><label>Remarks</label><input name="rem_${r.id}" value="${esc(r.remarks)}" style="width:100%"></div><label><input type="checkbox" name="void_${r.id}" value="1" ${r.void ? 'checked' : ''}> Hide row</label></div></div>`).join('')}
<div class="card"><p><b>Final average: ${avg ?? 'not rated yet'}</b> ${avg === null ? '' : `(proposed: ${suggest(avg)})`}</p><label>Final adjectival rating (office head)</label><select name="final_adj" ${head ? '' : 'disabled'}><option value="">Use the proposed one</option>${opts(Object.values(ADJ).map(a => a[0] + a.slice(1).toLowerCase()), i.final_adj)}</select>
<label>Comments and recommendations for development purposes</label><textarea name="comments" rows="3">${esc(i.comments)}</textarea></div><button>Save IPCR</button></form>
<form method="post" action="/ipcr/${i.id}/row" style="margin-top:10px"><button>Add a row</button></form>`));
});
router.post('/ipcr/:id', (req, res) => {
  const i = db.prepare('SELECT * FROM ipcr WHERE id=?').get(req.params.id), p = ipcrPerson(req, res, i); if (!p) return;
  const b = req.body, head = req.user.role === 'head', rows = db.prepare('SELECT * FROM ipcr_rows WHERE ipcr_id=?').all(i.id);
  const before = { ipcr: i, rows };
  db.transaction(() => {
    db.prepare('UPDATE ipcr SET ratee_date=?,comments=?,final_adj=?,updated_by=?,updated_at=? WHERE id=?').run(b.ratee_date || '', b.comments || '', head ? b.final_adj || '' : i.final_adj, req.user.username, new Date().toISOString(), i.id);
    rows.forEach(r => { const g = k => b[k + '_' + r.id] ?? '';
      db.prepare('UPDATE ipcr_rows SET section=?,mfo=?,target=?,actual=?,source=?,q=?,e=?,t=?,a=?,remarks=?,void=? WHERE id=?').run(g('sec'), g('mfo'), g('tgt'), g('act'), g('src'), head ? g('rq') : r.q, head ? g('re') : r.e, head ? g('rt') : r.t, head ? g('ra') : r.a, g('rem'), b['void_' + r.id] ? 1 : 0, r.id); });
  })();
  audit(req, 'save', 'ipcr', i.id, before); res.redirect(`/ipcr/${i.id}?ok=Saved`);
});
router.post('/ipcr/:id/row', (req, res) => {
  const i = db.prepare('SELECT * FROM ipcr WHERE id=?').get(req.params.id), p = ipcrPerson(req, res, i); if (!p) return;
  db.prepare("INSERT INTO ipcr_rows(ipcr_id,ord,section,mfo,target,source) VALUES(?,?,'CORE FUNCTIONS','','','')").run(i.id, n('SELECT COALESCE(MAX(ord),0)+1 n FROM ipcr_rows WHERE ipcr_id=?', i.id));
  audit(req, 'add-row', 'ipcr', i.id); res.redirect(`/ipcr/${i.id}?ok=Row added`);
});
router.get('/ipcr/:id/print', (req, res) => {
  const i = db.prepare('SELECT * FROM ipcr WHERE id=?').get(req.params.id), p = ipcrPerson(req, res, i); if (!p) return;
  const rows = db.prepare('SELECT * FROM ipcr_rows WHERE ipcr_id=? AND void=0 ORDER BY ord').all(i.id), avg = finalAvg(rows), name = p.name.toUpperCase();
  const per = `${HALF[i.half][2]}, ${i.year}`, adj = (i.final_adj || suggest(avg)).toUpperCase();
  const body = SECTIONS.map(s => { const rs = rows.filter(r => r.section === s); return rs.length ? `<tr><td colspan="8"><b>${s}</b></td></tr>${rs.map(r => `<tr><td>${esc(r.mfo)}</td><td>${esc(r.target)}</td><td>${esc(r.actual)}</td><td class="c">${esc(r.q)}</td><td class="c">${esc(r.e)}</td><td class="c">${esc(r.t)}</td><td class="c">${esc(r.a)}</td><td>${esc(r.remarks)}</td></tr>`).join('')}` : ''; }).join('');
  res.send(`<!doctype html><meta charset="utf-8"><title>IPCR ${esc(name)}</title><style>@page{size:A4 landscape;margin:10mm}body{font:9.5pt Arial}table{width:100%;border-collapse:collapse;margin-bottom:8px}td,th{border:1px solid #000;padding:4px;vertical-align:top}.c{text-align:center}.n td{border:0}</style><body>
<h3 class="c">INDIVIDUAL PERFORMANCE COMMITMENT AND REVIEW (IPCR)</h3><table><tr><td>I, <b>${esc(name)}</b>, of the <b>MUNICIPAL DISASTER RISK REDUCTION AND MANAGEMENT OFFICE</b>, division of <b>${esc(C.ipcr.lgu)}</b>, commit to deliver and agree to be rated on the attainment of the following targets in accordance with the indicated measures for the period <b>${per}</b>.<br><br><div style="text-align:right"><b>${esc(name)}</b><br>Ratee<br>Date: ${esc(i.ratee_date)}</div></td></tr></table>
<table><tr><td>Reviewed by:<br><br><b>${esc(C.ipcr.supervisor)}</b><br>Immediate Supervisor</td><td>Date</td><td>Approved by:<br><br><b>${esc(C.ipcr.head)}</b><br>Head of Office</td><td>Date</td></tr></table>
<table><tr><th rowspan="2">MFO/PAP</th><th rowspan="2">SUCCESS INDICATOR<br>TARGET + MEASURES</th><th rowspan="2">ACTUAL ACCOMPLISHMENT</th><th colspan="4">RATING</th><th rowspan="2">REMARKS</th></tr><tr><th>Q</th><th>E</th><th>T</th><th>A</th></tr>${body}<tr><td colspan="8"><b>FINAL AVERAGE RATING: ${avg ?? ''} ${avg === null ? '' : '- ' + esc(adj)}</b></td></tr></table>
<table><tr><th colspan="6">COMMENTS AND RECOMMENDATIONS FOR DEVELOPMENT PURPOSES</th></tr><tr><td colspan="6" style="height:50px;white-space:pre-wrap">${esc(i.comments)}</td></tr><tr><td>Discussed with</td><td>Date</td><td>Assessed by</td><td>Date</td><td>Final Rating by</td><td>Date</td></tr>
<tr><td><br><b>${esc(name)}</b><br>Employee</td><td></td><td>I certify that I discussed my assessment of the employee's performance with the employee.<br><br><b>${esc(C.ipcr.supervisor)}</b><br>Supervisor</td><td></td><td><br><b>${esc(C.ipcr.head)}</b><br>Head of Office</td><td></td></tr></table></body>`);
});
module.exports = router;
