const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mdrrmo7-'));
const app = require('../app');
const { db } = require('../db');
let srv, base, admin, teamA, pid;
async function call(method, url, o = {}) {
  const init = { method, redirect: 'manual', headers: { ...(o.headers || {}) } };
  if (o.cookie) init.headers.cookie = o.cookie;
  if (o.form) init.body = new URLSearchParams(o.form);
  if (o.raw) init.body = o.raw;
  const r = await fetch(base + url, init);
  return { status: r.status, loc: r.headers.get('location'), cookie: (r.headers.get('set-cookie') || '').split(';')[0], text: await r.text() };
}
const login = async u => (await call('POST', '/login', { form: { username: u, pin: '1234' } })).cookie;
test.before(async () => {
  await new Promise(ok => { srv = app.listen(0, () => { base = 'http://127.0.0.1:' + srv.address().port; ok(); }); });
  [admin, teamA] = [await login('admin'), await login('team-a')];
  await call('POST', '/people', { cookie: admin, form: { name: 'Ana', team: 'A', emp_type: 'regular', role: 'm' } });
  pid = db.prepare('SELECT id FROM personnel').get().id;
});
test.after(() => { srv.closeAllConnections(); srv.close(); });
const place = (cookie, f) => call('POST', '/maps/place', { cookie, form: f });

test('pins: incidents by anyone, centers/pins/points by admin and head, validation, audit', async () => {
  await call('POST', '/incidents', { cookie: teamA, form: { type: 'Flood', called_at: '2026-03-01T10:00', location: 'Poblacion', parties: '', injury: '', info: 'x', prepared_by: pid } });
  await call('POST', '/evacuation', { cookie: admin, form: { name: 'Hall', kind: 'Barangay evacuation center', barangay: 'P', address: '', capacity: '', contact_name: '', contact_number: '', facilities: '', mou_date: '', mou_valid_until: '', lat: '', lng: '', verified_on: '', notes: '', active: '1' } });
  const inc = db.prepare('SELECT id FROM incidents').get().id, ctr = db.prepare('SELECT id FROM evac_centers').get().id;
  assert.equal((await place(teamA, { kind: 'incident', id: inc, lat: '8.19', lng: '124.08' })).status, 200);
  assert.equal((await place(teamA, { kind: 'center', id: ctr, lat: '8.19', lng: '124.08' })).status, 403);
  assert.equal((await place(teamA, { kind: 'pin', label: 'x', lat: '8.19', lng: '124.08' })).status, 403);
  for (const bad of [{ lat: '95', lng: '10' }, { lat: 'abc', lng: '10' }, { lat: '', lng: '' }]) assert.equal((await place(admin, { kind: 'incident', id: inc, ...bad })).status, 400);
  assert.equal((await place(admin, { kind: 'center', id: ctr, lat: '8.2', lng: '124.09' })).status, 200);
  assert.equal((await place(admin, { kind: 'pin', label: ' ', lat: '8.2', lng: '124.09' })).status, 400);
  assert.equal((await place(admin, { kind: 'pin', label: 'Camera 1', category: 'CCTV camera', lat: '8.21', lng: '124.1' })).status, 200);
  assert.equal((await place(admin, { kind: 'nonsense', lat: '8.2', lng: '124.09' })).status, 400);
  const d = JSON.parse((await call('GET', '/maps/data.json', { cookie: teamA })).text);
  assert.equal(d.incidents.length, 1); assert.equal(d.centers[0].lat, 8.2); assert.equal(d.pins[0].category, 'CCTV camera'); assert.equal(d.allIncidents[0].placed, 1);
  assert.ok(db.prepare("SELECT detail FROM audit WHERE entity='map-incident'").get().detail.includes('before'));
  assert.equal((await call('GET', '/maps/data.json')).status, 302);
});
test('scenarios and heat points: typed lines, clicks, validation, hiding keeps the point', async () => {
  assert.equal((await call('GET', '/maps/scenarios', { cookie: teamA })).status, 403);
  const sid = (await call('POST', '/maps/scenarios', { cookie: admin, form: { name: 'Flood <1>', hazard: 'Flood' } })).loc.match(/scenarios\/(\d+)/)[1];
  assert.equal((await call('POST', `/maps/scenarios/${sid}/points`, { cookie: admin, form: { lines: '8.19, 124.08, 8, Low area, near river\n8.2,124.09' } })).status, 302);
  const p = db.prepare('SELECT * FROM map_points ORDER BY id').all(); assert.equal(p.length, 2); assert.equal(p[0].label, 'Low area, near river'); assert.equal(p[1].weight, 5);
  assert.equal((await call('POST', `/maps/scenarios/${sid}/points`, { cookie: admin, form: { lines: '8.2,124.09,11,x' } })).status, 400);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM map_points').get().c, 2);
  assert.equal((await place(admin, { kind: 'point', id: sid, weight: '99', lat: '8.3', lng: '124.1', label: 'Click' })).status, 200);
  assert.equal(db.prepare('SELECT weight FROM map_points ORDER BY id DESC').get().weight, 10);
  await call('POST', `/maps/points/${p[0].id}/void`, { cookie: admin });
  const d = JSON.parse((await call('GET', '/maps/data.json', { cookie: teamA })).text); assert.equal(d.scenarios[0].points.length, 2);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM map_points').get().c, 3);
  assert.ok((await call('GET', '/maps/scenarios', { cookie: admin })).text.includes('Flood &lt;1&gt;'));
});
test('overlay layers accept only GeoJSON; base map and libraries are served offline', async () => {
  const lid = (await call('POST', '/maps/layers', { cookie: admin, form: { name: 'Flood hazard', color: '#ff0000' } }), db.prepare('SELECT id FROM map_layers').get().id);
  assert.equal((await call('POST', `/maps/layers/${lid}/geojson`, { cookie: teamA, raw: '{}' })).status, 403);
  assert.equal((await call('POST', `/maps/layers/${lid}/geojson`, { cookie: admin, raw: 'not json' })).status, 400);
  assert.equal((await call('POST', `/maps/layers/${lid}/geojson`, { cookie: admin, raw: '{"hello":1}' })).status, 400);
  assert.equal((await call('GET', `/maps/layers/${lid}.geojson`, { cookie: teamA })).status, 404);
  const gj = '{"type":"FeatureCollection","features":[{"type":"Feature","properties":{"zone":"High"},"geometry":{"type":"Point","coordinates":[124.08,8.19]}}]}';
  assert.equal((await call('POST', `/maps/layers/${lid}/geojson`, { cookie: admin, raw: gj })).status, 200);
  assert.equal((await call('GET', `/maps/layers/${lid}.geojson`, { cookie: teamA })).text, gj);
  assert.equal(JSON.parse((await call('GET', '/maps/data.json', { cookie: teamA })).text).layers[0].name, 'Flood hazard');
  assert.equal((await call('GET', '/basemap.pmtiles', { cookie: teamA })).status, 404);
  assert.ok((await call('GET', '/maps', { cookie: teamA })).text.includes('"hasBase":false'));
  fs.writeFileSync(path.join(process.env.DATA_DIR, 'basemap.pmtiles'), Buffer.from('0123456789'));
  const r = await fetch(base + '/basemap.pmtiles', { headers: { cookie: teamA, Range: 'bytes=2-5' } });
  assert.equal(r.status, 206); assert.equal(await r.text(), '2345');
  assert.equal((await fetch(base + '/basemap.pmtiles', { redirect: 'manual' })).status, 302);
  assert.ok((await call('GET', '/maps', { cookie: teamA })).text.includes('"hasBase":true'));
  for (const u of ['/vendor/leaflet/leaflet.js', '/vendor/leaflet/leaflet.css', '/vendor/heat/leaflet-heat.js', '/vendor/pm/protomaps-leaflet.js', '/public/map.js']) assert.equal((await call('GET', u, { cookie: teamA })).status, 200, u);
  assert.equal((await call('GET', '/documents?cat=Map', { cookie: teamA })).status, 200);
});
