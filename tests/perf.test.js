const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mdrrmo4-'));
process.env.ROSTER_LOCK_DAYS = '0';
const app = require('../app');
const { db } = require('../db');
let srv, base, admin, teamA, teamB, head, reg, jo;
async function call(method, url, o = {}) {
  const init = { method, redirect: 'manual', headers: {} };
  if (o.cookie) init.headers.cookie = o.cookie;
  if (o.form) init.body = new URLSearchParams(o.form);
  const r = await fetch(base + url, init);
  return { status: r.status, loc: r.headers.get('location'), cookie: (r.headers.get('set-cookie') || '').split(';')[0], text: await r.text() };
}
const login = async u => (await call('POST', '/login', { form: { username: u, pin: '1234' } })).cookie;
test.before(async () => {
  await new Promise(ok => { srv = app.listen(0, () => { base = 'http://127.0.0.1:' + srv.address().port; ok(); }); });
  [admin, teamA, teamB, head] = [await login('admin'), await login('team-a'), await login('team-b'), await login('head')];
  for (const [n, e] of [['Ana Reyes', 'regular'], ['Ben Cruz', 'job order']]) await call('POST', '/people', { cookie: admin, form: { name: n, team: 'A', emp_type: e, role: 'member' } });
  [reg, jo] = db.prepare('SELECT id FROM personnel ORDER BY id').all().map(r => r.id);
});
test.after(() => { srv.closeAllConnections(); srv.close(); });

test('accomplishment report: suggestions from records, head-only rating, Form No. 1 print', async () => {
  for (const [duty, at] of [['CCTV monitoring', '2026-03-17T08:00'], ['Office driver', '2026-03-18T09:00']]) await call('POST', '/logs', { cookie: teamA, form: { type: 'general', at, person_id: jo, duty, location: '', notes: 'x' } });
  await call('POST', '/roster', { cookie: teamA, form: { team: 'A', day: '2026-03-17', shift: 'day', note: '', by: jo, ['st_' + reg]: 'present', ['ord_' + reg]: 1, ['st_' + jo]: 'present', ['ord_' + jo]: 2 } });
  const q = `person=${jo}&month=2026-03&period=16-end`, page = (await call('GET', '/accomplishment?' + q, { cookie: teamA })).text;
  assert.ok(page.includes('name="tick_0" value="1" checked') && page.includes('name="tick_5" value="1" checked') && !page.includes('name="tick_6" value="1" checked'));
  assert.ok(page.includes('6 monitoring hours'));
  assert.equal((await call('GET', `/accomplishment?person=${reg}&month=2026-03`, { cookie: teamA })).status, 400);
  const f = { person: jo, month: '2026-03', period: '16-end', area_MDRRMO: '1', tick_0: '1', tick_5: '1', remarks: 'Done', rating: '5' };
  await call('POST', '/accomplishment', { cookie: teamA, form: f });
  assert.equal(db.prepare('SELECT rating FROM acc_reports').get().rating, '');
  await call('POST', '/accomplishment', { cookie: head, form: { ...f, rating: '4' } });
  assert.equal(db.prepare('SELECT rating FROM acc_reports').get().rating, '4');
  const p = (await call('GET', '/accomplishment/print?' + q, { cookie: teamA })).text;
  for (const t of ['ACCOMPLISHMENT REPORT', 'FORM NO. 1', 'MONTH OF March 16-31, 2026', '&#9746; CCTV 24 hours monitoring', '&#9744; Radio Monitoring', '&#9746;MDRRMO', 'BEN CRUZ', 'JOB ORDER EMPLOYEE', 'JACOB G. SALISE', 'MUNICIPAL MAYOR', 'VERY SATISFACTORY']) assert.ok(p.includes(t), t);
  assert.ok(db.prepare("SELECT detail FROM audit WHERE entity='accomplishment'").all().every(a => a.detail.includes('before')));
});
test('IPCR: sample targets, system counts, head ratings, final average, copy to next period, team limits', async () => {
  for (const ty of ['Capacity development / training', 'Capacity development / training', 'Coastal cleanup']) await call('POST', '/activities', { cookie: teamA, form: { type: ty, topic: 't', date: '2026-02-10', venue: '', group_name: '', conducted_by: '' } });
  const r = await call('POST', '/ipcr/new', { cookie: teamA, form: { person: reg, year: '2026', half: 'Jan-Jun' } });
  const id = r.loc.match(/\/ipcr\/(\d+)/)[1];
  assert.equal((await call('POST', '/ipcr/new', { cookie: teamA, form: { person: reg, year: '2026', half: 'Jan-Jun' } })).loc, '/ipcr/' + id);
  const rows = db.prepare('SELECT * FROM ipcr_rows WHERE ipcr_id=? ORDER BY ord').all(id); assert.equal(rows.length, 6);
  assert.ok(rows[0].target.includes('from January to June 2026'));
  const page = (await call('GET', '/ipcr/' + id, { cookie: teamA })).text; assert.ok(page.includes('2 activities (office-wide)') && page.includes('1 coastal cleanups'));
  const form = { ratee_date: 'July 15, 2026', comments: 'Good', final_adj: '' };
  rows.forEach((x, k) => { form['sec_' + x.id] = x.section; form['mfo_' + x.id] = x.mfo; form['tgt_' + x.id] = x.target; form['act_' + x.id] = 'Done ' + k; form['src_' + x.id] = x.source; for (const c of ['rq', 're', 'rt', 'ra']) form[c + '_' + x.id] = k === 0 ? '5' : '4'; });
  await call('POST', '/ipcr/' + id, { cookie: teamA, form });
  assert.equal(db.prepare('SELECT q FROM ipcr_rows WHERE id=?').get(rows[0].id).q, null); assert.equal(db.prepare('SELECT actual FROM ipcr_rows WHERE id=?').get(rows[0].id).actual, 'Done 0');
  await call('POST', '/ipcr/' + id, { cookie: head, form });
  const p = (await call('GET', `/ipcr/${id}/print`, { cookie: teamA })).text;
  for (const t of ['INDIVIDUAL PERFORMANCE COMMITMENT AND REVIEW (IPCR)', 'ANA REYES', 'January to June, 2026', 'FINAL AVERAGE RATING: 4.2 - VERY SATISFACTORY', 'Immediate Supervisor', 'Head of Office', 'July 15, 2026']) assert.ok(p.includes(t), t);
  const r2 = await call('POST', '/ipcr/new', { cookie: teamA, form: { person: reg, year: '2026', half: 'Jul-Dec' } }), id2 = r2.loc.match(/\/ipcr\/(\d+)/)[1];
  const copy = db.prepare('SELECT * FROM ipcr_rows WHERE ipcr_id=?').all(id2); assert.equal(copy.length, 6);
  assert.ok(copy.every(x => !x.actual && !x.q) && copy[0].target.includes('July to December 2026'));
  assert.equal((await call('GET', '/ipcr/' + id, { cookie: teamB })).status, 403);
  assert.ok(db.prepare("SELECT detail FROM audit WHERE entity='ipcr' AND action='save'").all().every(a => a.detail.includes('rows')));
});
