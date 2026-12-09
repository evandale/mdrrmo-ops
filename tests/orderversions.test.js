const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mdrrmo10-'));
process.env.ROSTER_LOCK_DAYS = '0';
const app = require('../app');
const { db } = require('../db');
const { today } = require('../ui');
const roster = require('../routes/roster');
let srv, base, admin, teamA, teamB, id;
async function call(method, url, o = {}) {
  const init = { method, redirect: 'manual', headers: {} };
  if (o.cookie) init.headers.cookie = o.cookie;
  if (o.form) init.body = new URLSearchParams(o.form);
  const r = await fetch(base + url, init);
  return { status: r.status, loc: r.headers.get('location') || '', cookie: (r.headers.get('set-cookie') || '').split(';')[0], text: await r.text() };
}
const login = async u => (await call('POST', '/login', { form: { username: u, pin: '1234' } })).cookie;
const mk = (name, extra = {}) => call('POST', '/people', { cookie: admin, form: { name, team: 'A', emp_type: 'regular', role: 'm', duty: 'monitor', ...extra } });
const ids = () => Object.fromEntries(db.prepare('SELECT id,name FROM personnel').all().map(r => [r.name, r.id]));
const names = (day, shift = 'day') => roster.plan('A', day, shift).rows.filter(r => !r.driver).map(r => r.name).join('');
const setOrder = (cookie, day, order, by, shift = 'day') => call('POST', '/roster/order', { cookie, form: { team: 'A', day, shift, by: by ?? id.A, ...Object.fromEntries(order.split('').map((n, i) => ['ord_' + id[n], i + 1])) } });
test.before(async () => {
  await new Promise(ok => { srv = app.listen(0, () => { base = 'http://127.0.0.1:' + srv.address().port; ok(); }); });
  [admin, teamA, teamB] = [await login('admin'), await login('team-a'), await login('team-b')];
  await mk('A', { is_leader: '1' }); for (const n of 'BCDE') await mk(n); await mk('Drv', { duty: 'driver' }); id = ids();
});
test.after(() => { srv.closeAllConnections(); srv.close(); });

test("the office's example: saved once, later days move one step a day, a newer order starts fresh, earlier dates are untouched", async () => {
  assert.equal((await setOrder(teamA, '2026-11-29', 'ABCDE', id.A, 'full')).status, 302);
  assert.equal(names('2026-11-29', 'full'), 'ABCDE');
  await mk('F'); id = ids();                                   // F joins the team later and goes to the end
  assert.equal(names('2026-12-02'), 'DEFABC');                 // three days after 11/29
  assert.equal(names('2026-12-04'), 'BCDEFA');
  assert.equal((await setOrder(teamA, '2026-12-05', 'ADEFBC', id.A)).status, 302);
  assert.equal(names('2026-12-05'), 'ADEFBC'); assert.equal(names('2026-12-06'), 'CADEFB'); assert.equal(names('2026-12-07'), 'BCADEF');
  assert.equal(names('2026-12-02'), 'DEFABC'); assert.equal(names('2026-12-04'), 'BCDEFA'); assert.equal(names('2026-11-30'), 'FABCDE');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM order_versions').get().c, 2);
  // an order saved on an earlier date changes only the dates up to the next saved order
  assert.equal((await setOrder(teamA, '2026-12-01', 'FEDCBA', id.A)).status, 302);
  assert.equal(names('2026-12-01'), 'FEDCBA'); assert.equal(names('2026-12-02'), 'AFEDCB'); assert.equal(names('2026-12-04'), 'CBAFED');
  assert.equal(names('2026-12-05'), 'ADEFBC'); assert.equal(names('2026-12-06'), 'CADEFB'); assert.equal(names('2026-11-29', 'full'), 'ABCDEF');
});
test('saving the same order again changes nothing; the leader rule and admin saving; drivers stay out', async () => {
  const before = db.prepare('SELECT COUNT(*) c FROM order_versions').get().c;
  assert.ok((await setOrder(teamA, '2026-12-06', 'CADEFB', id.A)).loc.includes('Nothing'));
  assert.equal(db.prepare('SELECT COUNT(*) c FROM order_versions').get().c, before);
  assert.equal((await setOrder(teamA, '2026-12-10', 'ABCDEF', id.B)).status, 400);   // not the team leader
  assert.equal((await setOrder(teamA, '2026-12-10', 'ABCDEF', '')).status, 400);     // team logins must say who
  assert.equal((await setOrder(teamB, '2026-12-10', 'ABCDEF', id.A)).status, 400);   // other team's people
  assert.equal((await setOrder(admin, '2026-12-10', 'EDCBAF', '')).status, 302);     // admin needs no team member
  const v = db.prepare("SELECT * FROM order_versions WHERE effective='2026-12-10'").get(); assert.equal(v.set_by, null); assert.equal(v.user, 'admin');
  assert.equal(names('2026-12-10'), 'EDCBAF'); assert.equal(names('2026-12-11'), 'FEDCBA');
  assert.ok(!roster.plan('A', '2026-12-10', 'day').rows.filter(r => !r.driver).some(r => r.name === 'Drv'));
  assert.equal(roster.plan('A', '2026-12-10', 'day').rows.at(-1).name, 'Drv');
  assert.ok(db.prepare("SELECT detail FROM audit WHERE entity='monitoring-order'").all().every(a => a.detail.includes('before')));
});
test('attendance saves never change the order; pages show the saved date and the history', async () => {
  const D = '2026-12-06', ord = names(D);
  const form = { team: 'A', day: D, shift: 'day', note: '', by: id.B, ...Object.fromEntries(Object.entries(id).map(([n, i]) => ['st_' + i, n === 'C' ? 'absent' : 'present'])) };
  assert.equal((await call('POST', '/roster/attendance', { cookie: teamA, form })).status, 302);
  assert.equal(names(D), ord); assert.equal(names('2026-12-07'), 'BCADEF');
  const att = (await call('GET', `/roster?day=${D}&shift=day&team=A&tab=attendance`, { cookie: teamA })).text;
  assert.ok(att.includes('Order saved on 12/05/2026') && att.includes('Order for this day: saved on <b>12/05/2026</b>') && !att.includes('title="Move up"'));
  const tab = (await call('GET', `/roster?day=${D}&shift=day&team=A&tab=order`, { cookie: teamA })).text;
  for (const t of ['Order in effect:', 'saved on <b>12/05/2026</b>', 'Order history', '11/29/2026', '12/01/2026', 'Save order from 12/06/2026 onward', 'A different order was saved for <b>12/10/2026</b>']) assert.ok(tab.includes(t), t);
  assert.ok((await call('GET', `/roster?day=2026-12-05&shift=day&team=A&tab=log`, { cookie: teamA })).text.includes('Monitoring order saved, starting 12/05/2026'));
  const adm = (await call('GET', `/roster?day=2026-12-10&shift=day&team=A&tab=order`, { cookie: admin })).text; assert.ok(adm.includes('data-optional') && adm.includes('Admin (not a team member)'));
});
test('before any order is saved the older proposal is used; a locked roster keeps only the people it was saved with', async () => {
  const b = (await call('POST', '/people', { cookie: admin, form: { name: 'Zed', team: 'B', emp_type: 'regular', role: 'm', duty: 'monitor' } })); assert.equal(b.status, 302);
  assert.equal(roster.versionFor('B', '2026-12-06'), undefined); assert.equal(roster.plan('B', '2026-12-06', 'day').order, null);
  await call('POST', '/roster/settings', { cookie: admin, form: { lock_days: '7' } });
  const old = roster.addDays(today(), -10); roster.applyRoster({ user: { username: 'seed' } }, { team: 'A', day: old, shift: 'day', by: id.A, status: {}, ord: {}, note: '' });
  await mk('G'); id = ids();
  const inOld = roster.plan('A', old, 'day').rows.map(r => r.name), inNew = roster.plan('A', roster.addDays(today(), -1), 'day').rows.map(r => r.name);
  assert.ok(!inOld.includes('G') && inNew.includes('G'));
  const recent = roster.addDays(today(), -2); roster.applyRoster({ user: { username: 'seed' } }, { team: 'A', day: recent, shift: 'day', by: id.A, status: {}, ord: {}, note: '' });
  await mk('H'); assert.ok(roster.plan('A', recent, 'day').rows.some(r => r.name === 'H')); // still editable, so newcomers appear
  assert.equal((await setOrder(teamA, old, 'ABCDEF', id.A)).status, 400);                       // an order cannot start on a locked date
});
