const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mdrrmo9-'));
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
const d = n => roster.addDays(today(), n);
test.before(async () => {
  await new Promise(ok => { srv = app.listen(0, () => { base = 'http://127.0.0.1:' + srv.address().port; ok(); }); });
  [admin, teamA, teamB] = [await login('admin'), await login('team-a'), await login('team-b')];
  const mk = (name, team, extra = {}) => call('POST', '/people', { cookie: admin, form: { name, team, emp_type: 'regular', role: 'm', duty: 'monitor', ...extra } });
  await mk('Ana', 'A', { is_leader: '1' }); await mk('Ben', 'A'); await mk('Cai', 'A'); await mk('Dee', 'A'); await mk('Drew', 'A', { duty: 'driver' }); await mk('Gus', 'B');
  id = Object.fromEntries(db.prepare('SELECT id,name FROM personnel').all().map(r => [r.name, r.id]));
});
test.after(() => { srv.closeAllConnections(); srv.close(); });
const att = (cookie, day, st, by, extra = {}) => call('POST', '/roster/attendance', { cookie, form: { team: 'A', day, shift: 'day', note: '', by, ...Object.fromEntries(['Ana', 'Ben', 'Cai', 'Dee', 'Drew'].map(n => ['st_' + id[n], st[n] || 'present'])), ...extra } });
const ord = (cookie, day, order, by) => call('POST', '/roster/order', { cookie, form: { team: 'A', day, shift: 'day', by, ...Object.fromEntries(order.map((n, i) => ['ord_' + id[n], i + 1])) } });
const logs = (kind) => db.prepare('SELECT * FROM roster_log WHERE kind=? ORDER BY id').all(kind);

test('attendance and order are saved separately; every change is logged; leader sets the order', async () => {
  const D = d(0);
  assert.equal((await att(teamA, D, { Ben: 'absent' }, '')).status, 400);
  assert.equal((await att(teamA, D, { Ben: 'absent' }, id.Gus)).status, 400);
  assert.equal((await att(teamA, D, { Ben: 'absent' }, id.Cai, { note: 'Hello' })).status, 302);
  assert.deepEqual(db.prepare('SELECT ord FROM roster WHERE day=? AND person_id IN (?,?,?,?) ORDER BY person_id').all(D, id.Ana, id.Ben, id.Cai, id.Dee).map(r => r.ord), [1, 2, 3, 4]);
  assert.ok(logs('created')[0].new.includes('Absent: Ben'));
  assert.equal((await att(teamA, D, { Ben: 'absent', Ana: 'leave' }, id.Cai, { note: 'Hello' })).loc.includes('ok=Attendance'), true);
  assert.equal(logs('status').length, 1); assert.deepEqual([logs('status')[0].old, logs('status')[0].new], ['present', 'leave']);
  assert.ok((await att(teamA, D, { Ben: 'absent', Ana: 'leave' }, id.Cai, { note: 'Hello' })).loc.includes('Nothing'));
  assert.equal(logs('status').length, 1);
  await att(teamA, D, { Ben: 'absent', Ana: 'leave' }, id.Cai, { note: 'New note' }); assert.equal(logs('note').length, 1);
  // order tab: only the team leader (Ana) may set it, statuses stay as they are
  assert.equal((await ord(teamA, D, ['Dee', 'Ana', 'Ben', 'Cai'], id.Ben)).status, 400);
  assert.equal((await ord(teamA, D, ['Dee', 'Ana', 'Ben', 'Cai'], id.Ana)).status, 302);
  const o = logs('order'); assert.equal(o.length, 1); assert.equal(o[0].old, 'Ana > Ben > Cai > Dee'); assert.equal(o[0].new, 'Dee > Ana > Ben > Cai');
  assert.equal(db.prepare('SELECT status FROM roster WHERE day=? AND person_id=?').get(D, id.Ben).status, 'absent');
  assert.equal(db.prepare('SELECT ord FROM roster WHERE day=? AND person_id=?').get(D, id.Drew).ord >= 900, true);
  assert.ok((await ord(teamA, D, ['Dee', 'Ana', 'Ben', 'Cai'], id.Ana)).loc.includes('Nothing')); assert.equal(logs('order').length, 1);
  // pages
  const u = t => `/roster?day=${D}&shift=day&team=A&tab=${t}`, log = (await call('GET', u('log'), { cookie: teamA })).text;
  for (const t of ['<b>Ana</b>: Present &rarr; <b>On leave</b>', 'Monitoring order saved, starting', 'Dee &gt; Ana &gt; Ben &gt; Cai', 'Handover note edited', 'login: team-a', 'Roster created']) assert.ok(log.includes(t), t);
  const ordTab = (await call('GET', u('order'), { cookie: teamA })).text; assert.ok(ordTab.includes('by <b>Ana</b>') && ordTab.includes('Order in effect') && ordTab.includes('Save order') && ordTab.includes('Team leader'));
  const attTab = (await call('GET', u('attendance'), { cookie: teamA })).text; assert.ok(attTab.includes('Save attendance') && attTab.includes('Recorded by') && attTab.includes('Can be changed until'));
  assert.ok((await call('GET', '/roster/log', { cookie: admin })).text.includes('Dee &gt; Ana'));
  assert.ok(!(await call('GET', '/roster/log', { cookie: teamB })).text.includes('Dee &gt; Ana'));
});
test('a team without a marked leader can still set the order, with a notice', async () => {
  const gus = (await call('GET', `/roster?day=${d(0)}&shift=night&team=B&tab=order`, { cookie: teamB })).text;
  assert.ok(gus.includes('No team leader is marked'));
  const r = await call('POST', '/roster/order', { cookie: teamB, form: { team: 'B', day: d(0), shift: 'night', by: id.Gus, ['ord_' + id.Gus]: 1 } }); assert.equal(r.status, 302);
});
test('rosters lock after the set number of days; only admin changes the setting; everything is logged', async () => {
  assert.equal((await call('POST', '/roster/settings', { cookie: teamA, form: { lock_days: '3' } })).status, 403);
  for (const bad of ['abc', '-1', '1.5', '']) assert.equal((await call('POST', '/roster/settings', { cookie: admin, form: { lock_days: bad } })).status, 400, bad);
  assert.equal(roster.getLockDays(), 7);
  const fake = { user: { username: 'seed' } };
  for (const n of [-7, -8]) roster.applyRoster(fake, { team: 'A', day: d(n), shift: 'day', by: id.Ana, status: {}, ord: {}, note: 'x' });
  assert.equal(roster.isLocked(d(-7)), false); assert.equal(roster.isLocked(d(-8)), true);
  assert.equal((await att(teamA, d(-7), { Ben: 'leave' }, id.Cai)).status, 302);
  for (const day of [d(-8)]) {
    assert.equal((await att(teamA, day, { Ben: 'leave' }, id.Cai)).status, 400);
    assert.equal((await ord(teamA, day, ['Dee', 'Ana', 'Ben', 'Cai'], id.Ana)).status, 400);
    assert.equal((await call('POST', '/roster', { cookie: admin, form: { team: 'A', day, shift: 'day', note: 'x', by: id.Ana, ['st_' + id.Ben]: 'absent' } })).status, 400);
  }
  const page = (await call('GET', `/roster?day=${d(-8)}&shift=day&team=A&tab=attendance`, { cookie: teamA })).text;
  assert.ok(page.includes('Locked: can no longer be changed') && !page.includes('Save attendance') && page.includes('kept as the attendance record'));
  assert.ok((await call('GET', `/roster?day=${d(-8)}&shift=day&team=A&tab=log`, { cookie: teamA })).text.includes('Roster created'));
  assert.equal((await call('POST', '/roster/settings', { cookie: admin, form: { lock_days: '0' } })).status, 302);
  assert.equal(roster.isLocked(d(-30)), false); assert.equal((await att(teamA, d(-8), { Ben: 'leave' }, id.Cai)).status, 302);
  await call('POST', '/roster/settings', { cookie: admin, form: { lock_days: '3' } }); assert.equal(roster.isLocked(d(-4)), true); assert.equal(roster.isLocked(d(-3)), false);
  const a = db.prepare("SELECT detail FROM audit WHERE entity='roster-lock-days' ORDER BY id").all().map(r => JSON.parse(r.detail)); assert.deepEqual(a.map(x => x.now), [0, 3]); assert.equal(a[0].before, 7);
  await call('POST', '/roster/settings', { cookie: admin, form: { lock_days: '7' } });
});
test('month attendance sheet is built from the saved rosters', async () => {
  const day = d(0), ym = day.slice(0, 7), page = (await call('GET', `/roster?day=${day}&shift=day&team=A&tab=month&month=${ym}`, { cookie: teamA })).text;
  assert.ok(page.includes('Attendance for') && page.includes('class="cA"') && page.includes('title="On leave"') && page.includes('Print'));
  assert.ok(page.includes('<td class="nm">Ben</td>') && page.includes('(driver)'));
  assert.ok((await call('GET', `/roster?day=${day}&shift=day&team=A&tab=month`, { cookie: teamB })).text.includes("only change your own team's roster"));
});
