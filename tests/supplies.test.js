const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mdrrmo5-'));
const app = require('../app');
const { db } = require('../db');
let srv, base, admin, teamA, pid, food, rope, w, s;
async function call(method, url, o = {}) {
  const init = { method, redirect: 'manual', headers: {} };
  if (o.cookie) init.headers.cookie = o.cookie;
  if (o.form) init.body = new URLSearchParams(o.form);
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
  for (const l of ['Warehouse', 'Stockroom']) await call('POST', '/supplies/locations', { cookie: admin, form: { name: l } });
  [w, s] = db.prepare('SELECT id FROM stock_locations ORDER BY id').all().map(r => r.id);
  await call('POST', '/supplies/new', { cookie: admin, form: { category: 'Food packs', name: 'Family food pack <b>', unit: 'packs', low_level: '20' } });
  await call('POST', '/supplies/new', { cookie: admin, form: { category: 'Rescue gear', name: 'Rope', unit: 'pieces', low_level: '0' } });
  [food, rope] = db.prepare('SELECT id FROM stock_items ORDER BY id').all().map(r => r.id);
});
test.after(() => { srv.closeAllConnections(); srv.close(); });
const recv = (id, loc, qty, expiry) => call('POST', `/supplies/items/${id}/receive`, { cookie: admin, form: { location_id: loc, qty, expiry, person_id: pid } });

test('stock: receive, expiry flags, issue limits, low-stock alert, permissions', async () => {
  for (const low_level of ['-2', '20packs', 'Infinity']) {
    assert.equal((await call('POST', '/supplies/new', { cookie: admin, form: { category: 'Others', name: 'Invalid threshold', unit: 'pieces', low_level } })).status, 400);
  }
  await recv(food, w, '50', day(10)); await recv(food, s, '30', day(200)); await recv(food, w, '5', day(10));
  const lots = db.prepare('SELECT * FROM stock_lots WHERE item_id=? ORDER BY id').all(food); assert.equal(lots.length, 2); assert.equal(lots[0].qty, 55);
  const home = (await call('GET', '/', { cookie: teamA })).text; assert.ok(home.includes('Expired or expiring soon') && home.includes('Family food pack &lt;b&gt;'));
  assert.equal((await call('POST', `/supplies/items/${food}/receive`, { cookie: teamA, form: { location_id: w, qty: '1' } })).status, 403);
  assert.equal((await call('POST', '/supplies/new', { cookie: teamA, form: { name: 'x', unit: 'y', category: 'Others' } })).status, 403);
  assert.equal((await call('POST', `/supplies/items/${food}/issue`, { cookie: teamA, form: { lot_id: lots[0].id, qty: '100', party: 'Brgy', person_id: pid } })).status, 400);
  assert.equal((await call('POST', `/supplies/items/${food}/issue`, { cookie: teamA, form: { lot_id: lots[0].id, qty: '-5', party: 'Brgy', person_id: pid } })).status, 400);
  assert.equal((await call('POST', `/supplies/items/${food}/issue`, { cookie: teamA, form: { lot_id: lots[0].id, qty: '2packs', party: 'Brgy', person_id: pid } })).status, 400);
  assert.equal((await call('POST', `/supplies/items/${food}/issue`, { cookie: teamA, form: { lot_id: lots[0].id, qty: '0.0001', party: 'Brgy', person_id: pid } })).status, 400);
  assert.equal((await call('POST', `/supplies/items/${food}/issue`, { cookie: teamA, form: { lot_id: lots[0].id, qty: '40', party: 'Barangay 1', authorized_by: 'Head', notes: 'flood', person_id: pid } })).status, 302);
  assert.ok(!(await call('GET', '/', { cookie: teamA })).text.includes('Low stock'));
  await call('POST', `/supplies/items/${food}/issue`, { cookie: teamA, form: { lot_id: lots[1].id, qty: '25', party: 'School', person_id: pid } });
  assert.ok((await call('GET', '/', { cookie: teamA })).text.includes('Low stock'));
  assert.equal(db.prepare('SELECT COUNT(*) c FROM stock_log WHERE item_id=?').get(food).c, 5);
  assert.ok((await call('GET', '/supplies', { cookie: teamA })).text.includes('<b class="bad">LOW</b>'));
});
test('borrow and return: partial returns, overdue alert, over-return refused', async () => {
  await recv(rope, s, '10', '');
  const lot = db.prepare('SELECT id FROM stock_lots WHERE item_id=?').get(rope).id;
  await call('POST', `/supplies/items/${rope}/borrow`, { cookie: teamA, form: { lot_id: lot, qty: '4', borrower: 'Barangay <1>', due_on: day(-1), person_id: pid } });
  assert.equal(db.prepare('SELECT qty FROM stock_lots WHERE id=?').get(lot).qty, 6);
  assert.ok((await call('GET', '/', { cookie: teamA })).text.includes('Overdue borrowed items'));
  const loans = (await call('GET', '/supplies/loans', { cookie: teamA })).text; assert.ok(loans.includes('OVERDUE') && loans.includes('Barangay &lt;1&gt;'));
  const id = db.prepare('SELECT id FROM stock_loans').get().id, ret = q => call('POST', `/supplies/loans/${id}/return`, { cookie: teamA, form: { qty: q, person_id: pid, notes: 'ok' } });
  await ret('3'); assert.equal(db.prepare('SELECT status FROM stock_loans').get().status, 'Partial'); assert.equal(db.prepare('SELECT qty FROM stock_lots WHERE id=?').get(lot).qty, 9);
  assert.equal((await ret('2')).status, 400);
  await ret('1'); assert.equal(db.prepare('SELECT status FROM stock_loans').get().status, 'Returned'); assert.equal(db.prepare('SELECT qty FROM stock_lots WHERE id=?').get(lot).qty, 10);
  assert.ok(!(await call('GET', '/', { cookie: teamA })).text.includes('Overdue borrowed items'));
  assert.equal((await ret('1')).status, 400);
});
test('count correction, audit trail and CSV export', async () => {
  const lot = db.prepare('SELECT id FROM stock_lots WHERE item_id=?').get(rope).id;
  assert.equal((await call('POST', `/supplies/items/${rope}/adjust`, { cookie: teamA, form: { lot_id: lot, counted: '8', reason: 'recount' } })).status, 403);
  assert.equal((await call('POST', `/supplies/items/${rope}/adjust`, { cookie: admin, form: { lot_id: lot, counted: '8pieces', reason: 'recount' } })).status, 400);
  await call('POST', `/supplies/items/${rope}/adjust`, { cookie: admin, form: { lot_id: lot, counted: '8', reason: 'recount' } });
  assert.equal(db.prepare('SELECT qty FROM stock_lots WHERE id=?').get(lot).qty, 8);
  assert.equal(db.prepare("SELECT qty FROM stock_log WHERE kind='adjust'").get().qty, -2);
  await call('POST', `/supplies/items/${rope}`, { cookie: admin, form: { name: 'Rescue rope', category: 'Rescue gear', unit: 'pieces', low_level: '2' } });
  assert.ok(db.prepare("SELECT detail FROM audit WHERE entity='stock-item' AND action='edit'").get().detail.includes('Rope'));
  const csv = (await call('GET', '/supplies.csv', { cookie: teamA })).text; assert.ok(csv.startsWith('Category,Item,Unit') && csv.includes('Rescue rope') && csv.includes('Stockroom'));
});
