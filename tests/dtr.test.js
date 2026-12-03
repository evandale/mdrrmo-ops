const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mdrrmo3-'));
const app = require('../app');
const { db } = require('../db');
let srv, base, admin, teamA, reg, jo, other;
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
  [admin, teamA] = [await login('admin'), await login('team-a')];
  for (const [n, t, e] of [['Ana Reyes', 'A', 'regular'], ['Ben Cruz', 'A', 'job order'], ['Cai Diaz', 'B', 'regular']]) await call('POST', '/people', { cookie: admin, form: { name: n, team: t, emp_type: e, role: 'member' } });
  [reg, jo, other] = db.prepare('SELECT id FROM personnel ORDER BY id').all().map(r => r.id);
});
test.after(() => { srv.closeAllConnections(); srv.close(); });

test('DTR entry: overtime hours, weekend warning, audit, edits update', async () => {
  const f = { person: reg, month: '2026-03', period: 'full', in_2: '07:01', out_2: '17:01', in_7: '08:00', out_7: '20:00', oti_9: '17:00', oto_9: '19:30', oti_10: '20:00', oto_10: '02:00', rem_2: 'ok' };
  assert.equal((await call('POST', '/dtr', { cookie: teamA, form: f })).status, 302);
  const rows = Object.fromEntries(db.prepare('SELECT * FROM dtr_entries').all().map(r => [r.day, r]));
  assert.equal(rows['2026-03-09'].ot_hours, '2.5'); assert.equal(rows['2026-03-10'].ot_hours, '6');
  const page = (await call('GET', `/dtr?person=${reg}&month=2026-03&period=full`, { cookie: teamA })).text;
  assert.ok(page.includes('goes to the overtime record'));
  await call('POST', '/dtr', { cookie: teamA, form: { ...f, out_2: '17:30', oth_9: '3' } });
  assert.equal(db.prepare("SELECT time_out FROM dtr_entries WHERE day='2026-03-02'").get().time_out, '17:30');
  assert.equal(db.prepare("SELECT ot_hours FROM dtr_entries WHERE day='2026-03-09'").get().ot_hours, '3');
  assert.ok(db.prepare("SELECT detail FROM audit WHERE entity='dtr'").all().every(a => a.detail.includes('before')));
});
test('DTR print follows the template: two copies, dashes, overtime record with total', async () => {
  const p = (await call('GET', `/dtr/print?person=${reg}&month=2026-03&period=full`, { cookie: teamA })).text;
  assert.equal((p.match(/DAILY TIME RECORD/g) || []).length, 2);
  for (const t of ['Civil Service Form No. 48', 'For the month of March 1-31, 2026', 'ANA REYES', '7:01 AM', '5:30 PM', 'SIGNATURE OVER PRINTED NAME', 'VERIFIED as to the prescribed office hours', 'OVERTIME RECORD FOR THE MONTH OF MARCH 2026', 'TOTAL NUMBER OF HOURS', '<b>9</b>']) assert.ok(p.includes(t), t);
  assert.ok(p.includes('<td>-</td><td>-</td>'));
});
test('job orders: half-month period, no overtime record, team limits', async () => {
  await call('POST', '/dtr', { cookie: teamA, form: { person: jo, month: '2026-03', period: '16-end', in_16: '08:00', out_16: '17:00', in_20: '08:00', oti_20: '18:00' } });
  const grid = (await call('GET', `/dtr?person=${jo}&month=2026-03&period=16-end`, { cookie: teamA })).text;
  assert.ok(grid.includes('name="in_16"') && !grid.includes('name="in_05"') && !grid.includes('name="oti_20"'));
  assert.equal(db.prepare("SELECT ot_in FROM dtr_entries WHERE person_id=?").get(jo).ot_in, '');
  const p = (await call('GET', `/dtr/print?person=${jo}&month=2026-03&period=16-end`, { cookie: teamA })).text;
  assert.ok(p.includes('For the month of March 16-31, 2026') && !p.includes('OVERTIME RECORD'));
  assert.equal((await call('GET', `/dtr?person=${other}&month=2026-03`, { cookie: teamA })).status, 403);
  assert.equal((await call('POST', '/dtr', { cookie: teamA, form: { person: other, month: '2026-03', in_2: '08:00' } })).status, 403);
  assert.equal((await call('GET', `/dtr?person=${other}&month=2026-03`, { cookie: admin })).status, 200);
});
