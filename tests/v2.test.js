const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mdrrmo2-'));
const app = require('../app');
const { db } = require('../db');

let srv, base, admin, teamA, pid;
async function call(method, url, o = {}) {
  const init = { method, redirect: 'manual', headers: { ...(o.headers || {}) } };
  if (o.cookie) init.headers.cookie = o.cookie;
  if (o.form) init.body = new URLSearchParams(o.form);
  if (o.raw) init.body = o.raw;
  const r = await fetch(base + url, init), buf = Buffer.from(await r.arrayBuffer());
  return { status: r.status, loc: r.headers.get('location'), cookie: (r.headers.get('set-cookie') || '').split(';')[0], buf, text: buf.toString() };
}
const login = async u => (await call('POST', '/login', { form: { username: u, pin: '1234' } })).cookie;
const at = m => { const d = new Date(Date.now() + m * 60000); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
test.before(async () => {
  await new Promise(ok => { srv = app.listen(0, () => { base = 'http://127.0.0.1:' + srv.address().port; ok(); }); });
  [admin, teamA] = [await login('admin'), await login('team-a')];
  await call('POST', '/people', { cookie: admin, form: { name: 'Ana', team: 'A', emp_type: 'regular', role: 'member' } });
  pid = db.prepare('SELECT id FROM personnel').get().id;
});
test.after(() => { srv.closeAllConnections(); srv.close(); });

const req = (o = {}) => ({ received_at: at(0), requester: 'Juan <b>', contact: '0900', blotter_no: '', incident_from: at(-25 * 1440), incident_to: at(-25 * 1440 + 60), cameras: 'Cam 3', status: 'Received', copy_format: '', officer_name: '', dp_form: '0', handled_by: pid, ...o });

test('CCTV requests: overwrite deadline, release rules, audit, attachments', async () => {
  const mk = async o => (await call('POST', '/cctv', { cookie: teamA, form: req(o) })).loc.match(/\/cctv\/(\d+)/)[1];
  const id = await mk();
  await mk({ incident_from: at(-40 * 1440), requester: 'Old' });
  const list = (await call('GET', '/cctv', { cookie: teamA })).text;
  assert.ok(list.includes('5 day(s) left') && list.includes('may already be overwritten') && list.includes('Juan &lt;b&gt;'));
  assert.ok((await call('GET', '/', { cookie: teamA })).text.includes('footage is about to be overwritten'));
  assert.equal((await call('POST', '/cctv/' + id, { cookie: teamA, form: req({ status: 'Viewed in office' }) })).status, 400);
  assert.equal((await call('POST', '/cctv/' + id, { cookie: teamA, form: req({ status: 'Copy released', blotter_no: 'B-1', copy_format: '.mp4' }) })).status, 400);
  const ok = await call('POST', '/cctv/' + id, { cookie: teamA, form: req({ status: 'Copy released', blotter_no: 'B-1', officer_name: 'PO1 Cruz', dp_form: '1', copy_format: '.mp4', released_on: at(0) }) });
  assert.equal(ok.status, 302);
  assert.equal(db.prepare('SELECT status FROM cctv_requests WHERE id=?').get(id).status, 'Copy released');
  assert.ok(db.prepare("SELECT detail FROM audit WHERE entity='cctv-request' AND action='edit'").get().detail.includes('Received'));
  const bytes = Buffer.from([9, 8, 7]);
  const up = await call('POST', `/attach/cctv/${id}`, { cookie: teamA, raw: bytes, headers: { 'x-name': 'blotter.jpg' } });
  assert.deepEqual((await call('GET', '/f/' + JSON.parse(up.text).id, { cookie: teamA })).buf, bytes);
});

test('activities: attendees, removal keeps history, attendance sheet follows the office template', async () => {
  const r = await call('POST', '/activities', { cookie: teamA, form: { type: 'Capacity development / training', topic: 'Basic First Aid', date: '2026-03-05', venue: 'Barangay Hall', group_name: 'School', conducted_by: 'MDRRMO' } });
  const id = r.loc.match(/\/activities\/(\d+)/)[1];
  await call('POST', `/activities/${id}/attendees`, { cookie: teamA, form: { lines: 'Ana Cruz, Barangay 1\nBen Lee, School A, Grade 6\n\n' } });
  const rows = db.prepare('SELECT * FROM attendees ORDER BY id').all();
  assert.equal(rows.length, 2); assert.equal(rows[1].agency, 'School A, Grade 6');
  await call('POST', `/activities/${id}/void/${rows[1].id}`, { cookie: teamA });
  assert.equal(db.prepare('SELECT COUNT(*) c FROM attendees').get().c, 2);
  const p = (await call('GET', `/activities/${id}/print`, { cookie: teamA })).text;
  for (const t of ['REPUBLIC OF THE PHILIPPINES', 'MUNICIPALITY OF KAUSWAGAN', 'ATTENDANCE SHEET', 'BASIC FIRST AID', 'March 5, 2026', 'Ana Cruz']) assert.ok(p.includes(t), t);
  assert.ok(!p.includes('Ben Lee'));
  assert.equal((p.match(/<tr/g) || []).length, 32);
  assert.match((await call('GET', '/reports?from=2026-03-01&to=2026-03-31', { cookie: admin })).text, /Capacity development \/ training<\/td><td>1</);
});

test('documents: staff add and upload versions, team can only read, search works', async () => {
  const form = { category: 'Office Order', ref_no: 'OO-12', doc_date: '2026-02-01', title: 'Duty schedule order', office: 'MDRRMO', notes: '' };
  assert.equal((await call('POST', '/documents', { cookie: teamA, form })).status, 403);
  const id = (await call('POST', '/documents', { cookie: admin, form })).loc.match(/\/documents\/(\d+)/)[1];
  assert.equal((await call('POST', `/attach/document/${id}`, { cookie: teamA, raw: Buffer.from('x'), headers: { 'x-name': 'a.pdf' } })).status, 403);
  for (const n of ['a.pdf', 'b.pdf']) await call('POST', `/attach/document/${id}`, { cookie: admin, raw: Buffer.from(n), headers: { 'x-name': n } });
  const page = (await call('GET', '/documents/' + id, { cookie: teamA })).text;
  assert.ok(page.includes('Version 1') && page.includes('Version 2') && !page.includes('Upload'));
  assert.ok((await call('GET', '/documents?q=schedule', { cookie: teamA })).text.includes('OO-12'));
  assert.ok(!(await call('GET', '/documents?q=zzz', { cookie: teamA })).text.includes('OO-12'));
  assert.ok((await call('GET', '/documents?cat=Ordinance', { cookie: teamA })).text.indexOf('OO-12') < 0);
});
