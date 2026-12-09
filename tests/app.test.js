const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mdrrmo-'));
process.env.ROSTER_LOCK_DAYS = '0';
const app = require('../app');
const { db } = require('../db');
const { sessions } = require('../auth');
const roster = require('../routes/roster');

let srv, base, admin, head, teamA;
test.before(async () => {
  await new Promise(ok => { srv = app.listen(0, () => { base = 'http://127.0.0.1:' + srv.address().port; ok(); }); });
  [admin, head, teamA] = [await login('admin'), await login('head'), await login('team-a')];
});
test.after(() => { srv.closeAllConnections(); srv.close(); });

const call = async (method, url, o = {}) => {
  const init = { method, redirect: 'manual', headers: { ...(o.headers || {}) } };
  if (o.cookie) init.headers.cookie = o.cookie;
  if (o.form) init.body = new URLSearchParams(o.form);
  if (o.raw) init.body = o.raw;
  const r = await fetch(base + url, init), buf = Buffer.from(await r.arrayBuffer());
  return { status: r.status, loc: r.headers.get('location'), cookie: (r.headers.get('set-cookie') || '').split(';')[0], buf, text: buf.toString() };
};
async function login(u, pin = '1234') { return (await call('POST', '/login', { form: { username: u, pin } })).cookie || null; }
const at = m => { const d = new Date(Date.now() + m * 60000); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };

test('login: wrong PIN is refused, PIN can be changed, pages need login', async () => {
  assert.equal(await login('admin', '0000'), null);
  assert.equal((await call('GET', '/roster')).loc, '/login');
  assert.match((await call('POST', '/pin', { cookie: head, form: { old: '1234', pin: '4321' } })).loc, /PIN(%20| )changed/);
  assert.equal(await login('head'), null);
  const c = await login('head', '4321');
  assert.ok(c);
  await call('POST', '/pin', { cookie: c, form: { old: '4321', pin: '1234' } });
  assert.ok(await login('head'));
});

test('permissions: team logins cannot manage people, stakeholders or review incidents', async () => {
  assert.equal((await call('GET', '/people', { cookie: teamA })).status, 403);
  assert.equal((await call('GET', '/stakeholders', { cookie: teamA })).status, 403);
  assert.equal((await call('POST', '/incidents/1/review', { cookie: teamA, form: { status: 'Closed' } })).status, 403);
  assert.equal((await call('GET', '/people', { cookie: admin })).status, 200);
});

test('idle sessions expire', async () => {
  const c = await login('admin');
  sessions.get(c.split('=')[1]).seen = Date.now() - 21 * 60000;
  assert.equal((await call('GET', '/', { cookie: c })).loc, '/login');
});

test('records are never deleted: there is no DELETE route', () => {
  const methods = new Set();
  const walk = st => st.forEach(l => { if (l.route) Object.keys(l.route.methods).forEach(m => methods.add(m)); if (l.handle && l.handle.stack) walk(l.handle.stack); });
  walk(app._router.stack);
  assert.ok(!methods.has('delete'));
});

test('roster: rotation shifts daily, skips people off, splits shift hours, audit keeps old values', async () => {
  for (const n of ['Ana', 'Ben', 'Cai', 'Dee']) await call('POST', '/people', { cookie: admin, form: { name: n, team: 'A', emp_type: 'regular', role: 'member' } });
  const ids = db.prepare("SELECT id FROM personnel WHERE team='A' ORDER BY id").all().map(r => r.id);
  const save = (day, shift, st, ord) => {
    const form = { team: 'A', day, shift, note: 'ok', by: ids[0] };
    ids.forEach(id => { form['st_' + id] = (st && st[id]) || 'present'; form['ord_' + id] = ord.indexOf(id) + 1; });
    return call('POST', '/roster', { cookie: teamA, form });
  };
  assert.equal((await save('2026-03-02', 'day', null, ids)).status, 302);
  assert.deepEqual(roster.plan('A', '2026-03-03', 'day').rows.map(r => r.name), ['Dee', 'Ana', 'Ben', 'Cai']);
  await save('2026-03-03', 'day', { [ids[1]]: 'off' }, [ids[3], ids[0], ids[1], ids[2]]);
  assert.deepEqual(roster.plan('A', '2026-03-03', 'day').slots, [
    { name: 'Dee', from: '08:00', to: '12:00' }, { name: 'Ana', from: '12:00', to: '16:00' }, { name: 'Cai', from: '16:00', to: '20:00' }]);
  const full = roster.plan('A', '2026-03-10', 'full').slots;
  assert.equal(full.length, 4);
  assert.deepEqual([full[0].from, full[0].to, full[3].from, full[3].to], ['08:00', '14:00', '02:00', '08:00']);
  const a = db.prepare("SELECT detail FROM audit WHERE entity='roster'").all();
  assert.ok(a.length >= 2 && a.every(r => r.detail.includes('before')));
});

test('logbook: entries saved and shown, HTML is escaped', async () => {
  const pid = db.prepare('SELECT id FROM personnel LIMIT 1').get().id;
  const r = await call('POST', '/logs', { cookie: teamA, form: { type: 'cctv', at: at(0), person_id: pid, duty: 'CCTV monitoring', location: 'Cam 3', notes: '<script>alert(1)</script> crowd' } });
  assert.match(r.loc, /ok=Entry/);
  const page = (await call('GET', '/logs', { cookie: teamA })).text;
  assert.ok(page.includes('&lt;script&gt;alert(1)') && !page.includes('<script>alert(1)'));
});

test('roll call: every stakeholder must be marked; overdue banner; report counts', async () => {
  for (const n of ['S1', 'S2']) await call('POST', '/stakeholders', { cookie: admin, form: { name: n, agency: 'Barangay' } });
  const [s1, s2] = db.prepare('SELECT id FROM stakeholders ORDER BY id').all().map(r => r.id);
  const op = db.prepare('SELECT id FROM personnel LIMIT 1').get().id;
  const form = (when, a, b) => ({ at: when, operator_id: op, ['s_' + s1]: a, ['s_' + s2]: b });
  assert.equal((await call('POST', '/rollcall', { cookie: teamA, form: { at: at(0), operator_id: op, ['s_' + s1]: 'Answered' } })).status, 400);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM rollcalls').get().c, 0);
  await call('POST', '/rollcall', { cookie: teamA, form: form(at(-180), 'Answered', 'Answered') });
  assert.match((await call('GET', '/', { cookie: teamA })).text, /Radio roll call overdue/);
  await call('POST', '/rollcall', { cookie: teamA, form: form(at(0), 'Answered', 'No answer') });
  assert.doesNotMatch((await call('GET', '/', { cookie: teamA })).text, /Radio roll call overdue/);
  assert.match((await call('GET', '/reports', { cookie: admin })).text, /2 roll calls recorded · 3 answered · 1 no answer/);
});

test('incidents: response time, edit history, review rights, photos, print, CSV, report counts', async () => {
  const pid = db.prepare('SELECT id FROM personnel LIMIT 1').get().id;
  const mk = async (arrive, loc) => (await call('POST', '/incidents', { cookie: teamA, form: { type: 'Traffic accident', called_at: at(-60), arrived_at: at(-60 + arrive), location: loc, parties: 'X', injury: 'Minor injury', info: 'He said "ok" <b>x</b>', prepared_by: pid } })).loc.match(/\/incidents\/(\d+)/)[1];
  const id1 = await mk(7, 'Poblacion Highway'); await mk(15, 'Other road');
  const page = (await call('GET', '/incidents/' + id1, { cookie: teamA })).text;
  assert.ok(page.includes('Response: 7 min') && page.includes('&lt;b&gt;x&lt;/b&gt;'));
  await call('POST', `/incidents/${id1}/edit`, { cookie: teamA, form: { type: 'Traffic accident', called_at: at(-60), arrived_at: at(-53), location: 'Changed place', parties: 'X', injury: 'Minor injury', info: 'edited' } });
  assert.ok(db.prepare("SELECT detail FROM audit WHERE entity='incident' AND action='edit'").get().detail.includes('Poblacion Highway'));
  assert.equal((await call('POST', `/incidents/${id1}/review`, { cookie: teamA, form: { findings: 'x', status: 'Closed' } })).status, 403);
  assert.equal((await call('POST', `/incidents/${id1}/review`, { cookie: head, form: { findings: 'Counterflow', status: 'Closed' } })).status, 302);
  assert.ok((await call('GET', '/incidents/' + id1, { cookie: head })).text.includes('Reviewed by head'));
  const bytes = Buffer.from([1, 2, 3, 4]);
  const up = await call('POST', `/incidents/${id1}/file`, { cookie: teamA, raw: bytes, headers: { 'x-name': 'blotter%201.jpg', 'content-type': 'application/octet-stream' } });
  const fid = JSON.parse(up.text).id;
  assert.deepEqual((await call('GET', '/files/' + fid, { cookie: teamA })).buf, bytes);
  const print = (await call('GET', `/incidents/${id1}/print`, { cookie: teamA })).text;
  assert.ok(print.includes('TRAFFIC ACCIDENT INCIDENT REPORT') && print.includes('Injury Classification'));
  const csv = (await call('GET', '/reports/incidents.csv', { cookie: admin })).text;
  assert.ok(csv.startsWith('No,Type,Call received') && csv.includes('Changed place'));
  assert.match((await call('GET', '/reports', { cookie: admin })).text, /<td>Traffic accident<\/td><td>2<\/td><td>2<\/td>|<td>Traffic accident<\/td><td>2<\/td><td>1<\/td>/);
});
