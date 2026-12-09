const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mdrrmo8-'));
process.env.ROSTER_LOCK_DAYS = '0';
const app = require('../app');
const { db } = require('../db');
const roster = require('../routes/roster');
let srv, base, admin, teamA, teamB;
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
  [admin, teamA, teamB] = [await login('admin'), await login('team-a'), await login('team-b')];
});
test.after(() => { srv.closeAllConnections(); srv.close(); });
const MON = '2026-03-02', add = (d, n) => roster.addDays(d, n); // 2026-03-02 is a Monday

test('team schedule: morning team switches every Monday; Sunday is a 24-hour duty for the morning team', async () => {
  db.prepare('DELETE FROM team_anchors').run(); db.prepare('INSERT INTO team_anchors VALUES(?,?)').run(MON, 'A');
  assert.deepEqual([0, 7, 14, -7, 21].map(n => roster.morningTeam(add(MON, n))), ['A', 'B', 'A', 'B', 'B']);
  for (let i = 0; i < 6; i++) assert.deepEqual(roster.duty(add(MON, i)), [{ shift: 'day', team: 'A' }, { shift: 'night', team: 'B' }]);
  assert.deepEqual(roster.duty(add(MON, 6)), [{ shift: 'full', team: 'A' }]);
  assert.deepEqual(roster.duty(add(MON, 7)), [{ shift: 'day', team: 'B' }, { shift: 'night', team: 'A' }]);
  const at = (d, h) => { const x = new Date(d + 'T00:00:00Z'); return new Date(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate(), h); };
  const cur = (d, h) => { const c = roster.currentDuty(at(d, h)); return `${c.day} ${c.shift} ${c.team}`; };
  assert.equal(cur(add(MON, 0), 9), `${MON} day A`); assert.equal(cur(add(MON, 0), 22), `${MON} night B`); assert.equal(cur(add(MON, 1), 3), `${MON} night B`);
  assert.equal(cur(add(MON, 6), 10), `${add(MON, 6)} full A`); assert.equal(cur(add(MON, 6), 23), `${add(MON, 6)} full A`); assert.equal(cur(add(MON, 7), 3), `${add(MON, 6)} full A`);
  assert.equal(cur(add(MON, 7), 9), `${add(MON, 7)} day B`); assert.equal(cur(add(MON, 7), 21), `${add(MON, 7)} night A`);
});
test('admin can switch the morning team; team logins cannot', async () => {
  const w = roster.weekStart(new Date().toISOString().slice(0, 10)), before = roster.morningTeam(w);
  assert.equal((await call('POST', '/roster/morning', { cookie: teamA, form: { team: 'B' } })).status, 403);
  const want = before === 'A' ? 'B' : 'A';
  assert.equal((await call('POST', '/roster/morning', { cookie: admin, form: { team: want } })).status, 302);
  assert.equal(roster.morningTeam(w), want); assert.equal(roster.morningTeam(add(w, 7)), before);
  assert.ok(db.prepare("SELECT detail FROM audit WHERE entity='team-schedule'").get().detail.includes('before'));
  db.prepare('DELETE FROM team_anchors').run(); db.prepare('INSERT INTO team_anchors VALUES(?,?)').run(MON, 'A');
});
test('designated days off and driver-only members', async () => {
  const mk = (name, extra) => call('POST', '/people', { cookie: admin, form: { name, team: 'A', emp_type: 'regular', role: 'm', duty: 'monitor', ...extra } });
  await mk('Ana', { off_tue: '1', off_wed: '1' }); await mk('Ben', {}); await mk('Cai', {}); await mk('Dee', {}); await mk('Drew', { duty: 'driver', off_mon: '1' }); await mk('Dan', { duty: 'driver' });
  assert.equal((await mk('Too many', { off_mon: '1', off_tue: '1', off_wed: '1' })).status, 400);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM personnel WHERE name='Too many'").get().c, 0);
  const status = (d, name) => roster.plan('A', d, 'day').rows.find(r => r.name === name).status;
  assert.equal(status(add(MON, 1), 'Ana'), 'off'); assert.equal(status(add(MON, 2), 'Ana'), 'off'); assert.equal(status(add(MON, 0), 'Ana'), 'present'); assert.equal(status(add(MON, 0), 'Drew'), 'off');
  const p = roster.plan('A', add(MON, 1), 'day');
  assert.deepEqual(p.slots.map(s => s.name), ['Ben', 'Cai', 'Dee']); assert.equal(p.slots[0].to, '12:00'); assert.deepEqual(p.drivers, ['Drew', 'Dan']);
  assert.deepEqual(p.rows.map(r => r.driver), [false, false, false, false, true, true]);
  const full = roster.plan('A', add(MON, 6), 'full').slots; assert.equal(full.length, 4); assert.deepEqual([full[0].from, full[0].to, full[3].to], ['08:00', '14:00', '08:00']);
  const ids = Object.fromEntries(db.prepare('SELECT id,name FROM personnel').all().map(r => [r.name, r.id]));
  const form = { team: 'A', day: add(MON, 1), shift: 'day', note: 'ok', by: ids.Ben }; for (const [n, id] of Object.entries(ids)) { form['st_' + id] = 'present'; form['ord_' + id] = 1; }
  await call('POST', '/roster', { cookie: teamA, form });
  assert.equal(status(add(MON, 1), 'Ana'), 'present'); // a saved roster overrides the designated day off
  const edit = await call('POST', `/people/${ids.Ana}`, { cookie: admin, form: { name: 'Ana', team: 'A', emp_type: 'regular', role: 'm', active: '1', duty: 'monitor', off_sat: '1' } });
  assert.equal(edit.status, 302); assert.equal(db.prepare('SELECT days_off FROM personnel WHERE id=?').get(ids.Ana).days_off, 'sat');
});
test('rotation continues from the previous day in any shift, drivers stay out of the cycle', async () => {
  const names = d => roster.plan('A', d, 'night').rows.filter(r => !r.driver).map(r => r.name);
  const ids = Object.fromEntries(db.prepare('SELECT id,name FROM personnel').all().map(r => [r.name, r.id]));
  const save = (d, shift, order) => { const form = { team: 'A', day: d, shift, note: '', by: ids.Ben }; Object.entries(ids).forEach(([n, id]) => { form['st_' + id] = 'present'; form['ord_' + id] = order.indexOf(n) + 1 || 900; }); return call('POST', '/roster', { cookie: teamA, form }); };
  await save('2026-04-05', 'full', ['Ana', 'Ben', 'Cai', 'Dee']);
  assert.deepEqual(names('2026-04-06'), ['Dee', 'Ana', 'Ben', 'Cai']);
});
test('roster page: readable headings, duty cards, week table, drivers, team limits', async () => {
  const day = add(MON, 6), page = (await call('GET', `/roster?day=${day}&shift=full&team=A`, { cookie: admin })).text;
  for (const t of ['Team A &middot; 24-hour duty', 'Who monitors CCTV, and when', 'Drivers (not on CCTV monitoring)', 'This week at a glance', 'Team A<br>24 hours', 'Morning team', 'divided equally']) assert.ok(page.includes(t), t);
  const mon = (await call('GET', `/roster?day=${MON}`, { cookie: admin })).text; assert.ok(mon.includes('Day shift') && mon.includes('Night shift') && mon.includes('Team B'));
  const asB = (await call('GET', `/roster?day=${day}`, { cookie: teamB })).text; assert.ok(asB.includes('Team B has no duty on'));
  const other = (await call('GET', `/roster?day=${MON}&shift=day&team=A`, { cookie: teamB })).text; assert.ok(other.includes("This is Team A's duty") && !other.includes('Save roster'));
  const off = (await call('GET', `/roster?day=${MON}&shift=day&team=B`, { cookie: teamA })).text; assert.ok(off.includes("This is Team B's duty"));
  const wrong = (await call('GET', `/roster?day=${MON}&shift=night&team=A`, { cookie: admin })).text; assert.ok(wrong.includes('not the scheduled team'));
  assert.equal((await call('GET', '/people', { cookie: admin })).status, 200); assert.ok((await call('GET', '/people', { cookie: admin })).text.includes('Driver only'));
  assert.equal((await call('GET', '/', { cookie: teamA })).status, 200);
});
