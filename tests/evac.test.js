const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mdrrmo6-'));
const app = require('../app');
const { db } = require('../db');
let srv, base, admin, teamA, pid;
async function call(method, url, o = {}) {
  const init = { method, redirect: 'manual', headers: {} };
  if (o.cookie) init.headers.cookie = o.cookie;
  if (o.form) init.body = new URLSearchParams(o.form);
  if (o.raw) init.body = o.raw;
  const r = await fetch(base + url, init);
  return { status: r.status, loc: r.headers.get('location'), cookie: (r.headers.get('set-cookie') || '').split(';')[0], text: await r.text() };
}
const login = async u => (await call('POST', '/login', { form: { username: u, pin: '1234' } })).cookie;
const day = n => { const d = new Date(Date.now() + n * 86400000); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
test.before(async () => {
  await new Promise(ok => { srv = app.listen(0, () => { base = 'http://127.0.0.1:' + srv.address().port; ok(); }); });
  [admin, teamA] = [await login('admin'), await login('team-a')];
  await call('POST', '/people', { cookie: admin, form: { name: 'Ana', team: 'A', emp_type: 'regular', role: 'm' } });
  pid = db.prepare('SELECT id FROM personnel').get().id;
});
test.after(() => { srv.closeAllConnections(); srv.close(); });
const center = (o = {}) => ({ name: 'Brgy Hall <b>', kind: 'Barangay evacuation center', barangay: 'Poblacion', address: '', capacity: '', contact_name: '', contact_number: '', facilities: '', mou_date: '', mou_valid_until: '', lat: '', lng: '', verified_on: '', notes: '', active: '1', ...o });

test('centers: blanks allowed, validation, quick add, team limits, audit', async () => {
  const r = await call('POST', '/evacuation', { cookie: admin, form: center() }), id = r.loc.match(/\/evacuation\/(\d+)/)[1];
  let list = (await call('GET', '/evacuation', { cookie: teamA })).text; assert.ok(list.includes('not yet gathered') && list.includes('Brgy Hall &lt;b&gt;'));
  for (const bad of [{ capacity: 'abc' }, { capacity: '-3' }, { lat: '200', lng: '10' }, { lat: '8.1', lng: '' }, { name: ' ' }]) assert.equal((await call('POST', '/evacuation', { cookie: admin, form: center(bad) })).status, 400, JSON.stringify(bad));
  await call('POST', '/evacuation/bulk', { cookie: admin, form: { kind: 'MOU facility (school / other)', lines: 'Kauswagan Central School, Poblacion\nGym\n\n' } });
  assert.equal(db.prepare("SELECT COUNT(*) c FROM evac_centers WHERE kind LIKE 'MOU%'").get().c, 2);
  assert.equal((await call('GET', '/evacuation/new', { cookie: teamA })).status, 403);
  assert.equal((await call('POST', '/evacuation/' + id, { cookie: teamA, form: center() })).status, 403);
  await call('POST', '/evacuation/' + id, { cookie: admin, form: center({ capacity: '150', contact_name: 'Kap', verified_on: day(0) }) });
  assert.equal(db.prepare('SELECT capacity FROM evac_centers WHERE id=?').get(id).capacity, 150);
  assert.ok(db.prepare("SELECT detail FROM audit WHERE entity='evac-center' AND action='edit'").get().detail.includes('Brgy Hall'));
});
test('status updates by team logins, history, home alert, filters', async () => {
  const id = db.prepare('SELECT id FROM evac_centers ORDER BY id').get().id;
  assert.equal((await call('POST', `/evacuation/${id}/status`, { cookie: teamA, form: { status: 'Bogus', person_id: pid } })).status, 400);
  assert.equal((await call('POST', `/evacuation/${id}/status`, { cookie: teamA, form: { status: 'Open', note: 'Typhoon', person_id: pid } })).status, 302);
  assert.ok((await call('GET', '/', { cookie: teamA })).text.includes('Evacuation centers in use'));
  assert.ok((await call('GET', '/evacuation?status=Open', { cookie: teamA })).text.includes('Brgy Hall') && !(await call('GET', '/evacuation?status=Full', { cookie: teamA })).text.includes('Brgy Hall'));
  await call('POST', `/evacuation/${id}/status`, { cookie: teamA, form: { status: 'Not activated', person_id: pid } });
  assert.ok(!(await call('GET', '/', { cookie: teamA })).text.includes('Evacuation centers in use'));
  const page = (await call('GET', '/evacuation/' + id, { cookie: teamA })).text; assert.ok(page.includes('Typhoon') && page.includes('Not activated'));
  assert.equal(db.prepare('SELECT COUNT(*) c FROM evac_status_log').get().c, 2);
});
test('MOU warning, delisting keeps the record, scans, CSV', async () => {
  const id = db.prepare('SELECT id FROM evac_centers ORDER BY id').get().id;
  await call('POST', '/evacuation/' + id, { cookie: admin, form: center({ capacity: '150', mou_valid_until: day(-2) }) });
  assert.ok((await call('GET', '/evacuation', { cookie: teamA })).text.includes('MOU expired'));
  await call('POST', '/evacuation/' + id, { cookie: admin, form: center({ capacity: '150', mou_valid_until: day(20) }) });
  assert.ok((await call('GET', '/evacuation', { cookie: teamA })).text.includes('MOU ending soon'));
  assert.equal((await call('POST', `/attach/evac/${id}`, { cookie: teamA, raw: Buffer.from('x'), headers: {} })).status, 403);
  assert.equal((await call('POST', `/attach/evac/${id}`, { cookie: admin, raw: Buffer.from('x') })).status, 200);
  await call('POST', '/evacuation/' + id, { cookie: admin, form: center({ active: '0' }) });
  assert.ok(!(await call('GET', '/evacuation', { cookie: teamA })).text.includes('Brgy Hall'));
  assert.equal(db.prepare('SELECT active FROM evac_centers WHERE id=?').get(id).active, 0);
  const csv = (await call('GET', '/evacuation.csv', { cookie: teamA })).text; assert.ok(csv.startsWith('Name,Kind') && csv.includes('Kauswagan Central School') && !csv.includes('Brgy Hall'));
});
