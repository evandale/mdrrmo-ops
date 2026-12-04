const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const router = express.Router();
const { db, audit, DIR } = require('../db');
const { layout, esc, opts, fmt } = require('../ui');
const { need } = require('../auth');
const staff = need('admin', 'head');
const HAZARDS = ['Flood', 'Landslide', 'Storm surge', 'Fire', 'Earthquake', 'Other']; // proposed list
const PIN_CATEGORIES = ['CCTV camera', 'Hazard point', 'Facility', 'Other'];         // proposed list
const CENTER = [8.1914, 124.0881]; // municipal center (approximate); the map fits itself to your pins once you have some
const basemap = () => path.resolve(DIR, 'basemap.pmtiles');
const valid = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
const bad = (req, res, m) => res.status(400).send(layout(req, 'Not saved', `<p class="bad">${esc(m)}</p><p><a class="btn" href="javascript:history.back()">Back</a></p>`));

router.get('/basemap.pmtiles', (req, res) => fs.existsSync(basemap()) ? res.sendFile(basemap()) : res.sendStatus(404)); // sendFile answers the range requests PMTiles uses
router.get('/maps', (req, res) => {
  const isStaff = req.user.role !== 'team', hasBase = fs.existsSync(basemap());
  res.send(layout(req, 'Maps', `<link rel="stylesheet" href="/vendor/leaflet/leaflet.css">
<div class="mapwrap"><div class="mapside">
<div class="card"><p style="margin:0"><a class="btn sec" href="/documents?cat=Map">Map library (PDF, image, GIS)</a></p>${isStaff ? '<p style="margin:8px 0 0"><a class="btn sec tiny" style="margin:0" href="/maps/scenarios">Scenarios</a> <a class="btn sec tiny" href="/maps/layers">Overlay layers</a> <a class="btn sec tiny" href="/maps/pins">Other pins</a></p>' : ''}</div>
<div class="card"><h2>Show</h2><label><input type="checkbox" id="vc" checked> Evacuation centers</label><label><input type="checkbox" id="vi" checked> Incidents</label><label><input type="checkbox" id="vp" checked> Other pins</label><div id="overlays"></div>
<label for="heat">Heatmap</label><select id="heat" style="width:100%"><option value="">None</option></select><div id="htypewrap" hidden><select id="htype" style="width:100%;margin-top:6px"><option value="">All incident types</option></select></div><p id="heatinfo" class="muted" style="margin:6px 0 0"></p></div>
<div class="card"><h2>Place on the map</h2><select id="pkind" style="width:100%"><option value="">Off (just looking)</option><option value="incident">An incident</option>${isStaff ? '<option value="center">An evacuation center</option><option value="pin">A new pin</option><option value="point">A scenario point</option>' : ''}</select>
<select id="pid" style="width:100%;margin-top:6px" hidden></select><div id="pextra" hidden><label>Label</label><input id="plabel" style="width:100%"><select id="pcat" style="width:100%;margin-top:6px" hidden>${opts(PIN_CATEGORIES)}</select><input id="pw" type="number" min="1" max="10" value="5" style="width:100%;margin-top:6px" hidden title="Weight 1-10"></div><p class="muted" style="margin:8px 0 0">Choose what to place, then click its spot on the map. <span id="pmsg"></span></p></div>
<p class="lg muted"><i style="background:#1b7f3b"></i>Evacuation center<br><i style="background:#c62828"></i>Incident<br><i style="background:#1565c0"></i>Other pin<br><i style="background:#6a1b9a"></i>Scenario point</p></div>
<div style="flex:1;min-width:0"><div id="nobase" class="warn" hidden>No offline base map installed yet. Pins, heatmaps and overlays still work. See the README (offline base map).</div><div id="map"></div>${hasBase ? '<p class="muted">Map data &copy; OpenStreetMap contributors, via Protomaps.</p>' : ''}</div></div>
<script>window.MAPCFG=${JSON.stringify({ center: CENTER, hasBase })}</script><script src="/vendor/leaflet/leaflet.js"></script><script src="/vendor/heat/leaflet-heat.js"></script><script src="/vendor/pm/protomaps-leaflet.js"></script><script src="/public/map.js"></script>`, { wide: true }));
});
router.get('/maps/data.json', (req, res) => res.json({
  centers: db.prepare('SELECT id,name,kind,status,barangay,lat,lng FROM evac_centers WHERE active=1 AND lat IS NOT NULL').all(),
  incidents: db.prepare('SELECT id,type,called_at,location,status,lat,lng FROM incidents WHERE lat IS NOT NULL').all(),
  pins: db.prepare('SELECT id,label,category,notes,lat,lng FROM map_pins WHERE void=0').all(),
  scenarios: db.prepare('SELECT id,name,hazard FROM map_scenarios WHERE active=1 ORDER BY name').all().map(s => ({ ...s, points: db.prepare('SELECT id,lat,lng,weight,label FROM map_points WHERE scenario_id=? AND void=0').all(s.id) })),
  layers: db.prepare('SELECT id,name,color FROM map_layers WHERE active=1 AND path IS NOT NULL').all(),
  allIncidents: db.prepare('SELECT id,type,called_at,lat IS NOT NULL placed FROM incidents ORDER BY called_at DESC LIMIT 200').all(),
  allCenters: db.prepare('SELECT id,name,lat IS NOT NULL placed FROM evac_centers WHERE active=1 ORDER BY name').all(),
  incidentTypes: db.prepare('SELECT DISTINCT type FROM incidents ORDER BY type').all().map(r => r.type),
}));
router.post('/maps/place', (req, res) => { // incidents can be placed by anyone; centers, pins and scenario points by admin/head
  const b = req.body, lat = parseFloat(b.lat), lng = parseFloat(b.lng), fail = (c, m) => res.status(c).json({ error: m });
  if (!valid(lat, lng)) return fail(400, 'That position is not valid.');
  if (b.kind !== 'incident' && req.user.role === 'team') return fail(403, 'Only admin or head can do this.');
  if (b.kind === 'incident' || b.kind === 'center') {
    const t = b.kind === 'incident' ? 'incidents' : 'evac_centers', before = db.prepare(`SELECT id,lat,lng FROM ${t} WHERE id=?`).get(b.id);
    if (!before) return fail(404, 'Choose a record first.');
    db.prepare(`UPDATE ${t} SET lat=?,lng=? WHERE id=?`).run(lat, lng, b.id); audit(req, 'place', 'map-' + b.kind, b.id, { before });
  } else if (b.kind === 'pin') {
    if (!String(b.label || '').trim()) return fail(400, 'Type a label for the pin.');
    const r = db.prepare('INSERT INTO map_pins(label,category,lat,lng,created_at) VALUES(?,?,?,?,?)').run(b.label.trim(), PIN_CATEGORIES.includes(b.category) ? b.category : 'Other', lat, lng, new Date().toISOString()); audit(req, 'add', 'map-pin', r.lastInsertRowid, b);
  } else if (b.kind === 'point') {
    const w = Math.min(10, Math.max(1, parseFloat(b.weight) || 5));
    if (!db.prepare('SELECT id FROM map_scenarios WHERE id=?').get(b.id)) return fail(404, 'Choose a scenario first.');
    const r = db.prepare('INSERT INTO map_points(scenario_id,lat,lng,weight,label) VALUES(?,?,?,?,?)').run(b.id, lat, lng, w, b.label || ''); audit(req, 'add', 'map-point', r.lastInsertRowid, b);
  } else return fail(400, 'Choose what to place.');
  res.json({ ok: true });
});

// Scenarios: named hazard situations made of weighted points (weight 1-10). The heatmap is drawn from these points.
router.get('/maps/scenarios', staff, (req, res) => {
  const rows = db.prepare('SELECT s.*,(SELECT COUNT(*) FROM map_points WHERE scenario_id=s.id AND void=0) n FROM map_scenarios s ORDER BY active DESC,name').all();
  res.send(layout(req, 'Map scenarios', `<form method="post" action="/maps/scenarios" class="row card"><input name="name" placeholder="Scenario name (e.g. Flood, 100-year rain)" required><select name="hazard">${opts(HAZARDS)}</select><input name="notes" placeholder="Notes"><button>Add scenario</button></form>
<table><tr><th>Scenario</th><th>Hazard</th><th>Points</th><th>Listed</th></tr>${rows.map(s => `<tr><td><a href="/maps/scenarios/${s.id}">${esc(s.name)}</a></td><td>${esc(s.hazard)}</td><td>${s.n}</td><td>${s.active ? 'Yes' : 'No'}</td></tr>`).join('')}</table><p><a class="btn" href="/maps">Back to the map</a></p>`));
});
router.post('/maps/scenarios', staff, (req, res) => {
  if (!String(req.body.name || '').trim()) return bad(req, res, 'Enter a scenario name.');
  const r = db.prepare('INSERT INTO map_scenarios(name,hazard,notes) VALUES(?,?,?)').run(req.body.name.trim(), req.body.hazard || 'Other', req.body.notes || ''); audit(req, 'add', 'map-scenario', r.lastInsertRowid, req.body); res.redirect('/maps/scenarios/' + r.lastInsertRowid + '?ok=Saved');
});
router.get('/maps/scenarios/:id', staff, (req, res) => {
  const s = db.prepare('SELECT * FROM map_scenarios WHERE id=?').get(req.params.id); if (!s) return res.sendStatus(404);
  const pts = db.prepare('SELECT * FROM map_points WHERE scenario_id=? ORDER BY id').all(s.id);
  res.send(layout(req, s.name, `<form method="post" action="/maps/scenarios/${s.id}" class="row card"><input name="name" value="${esc(s.name)}"><select name="hazard">${opts(HAZARDS, s.hazard)}</select><input name="notes" value="${esc(s.notes)}"><select name="active">${opts([[1, 'Listed'], [0, 'Hidden']], s.active)}</select><button>Save</button></form>
<form method="post" action="/maps/scenarios/${s.id}/points" class="card"><h2>Add points by typing</h2><p class="muted">One per line: latitude, longitude, weight (1-10), label. You can also click the map: choose "A scenario point" on the Maps page.</p><textarea name="lines" rows="4" placeholder="8.1900, 124.0862, 8, Poblacion low-lying area"></textarea><button>Add points</button></form>
<table><tr><th>Latitude</th><th>Longitude</th><th>Weight</th><th>Label</th><th></th></tr>${pts.map(p => `<tr><td>${p.lat}</td><td>${p.lng}</td><td>${p.weight}</td><td>${p.void ? '<s>' : ''}${esc(p.label)}${p.void ? '</s>' : ''}</td><td><form method="post" action="/maps/points/${p.id}/void"><button>${p.void ? 'Restore' : 'Hide'}</button></form></td></tr>`).join('')}</table>`));
});
router.post('/maps/scenarios/:id', staff, (req, res) => {
  const before = db.prepare('SELECT * FROM map_scenarios WHERE id=?').get(req.params.id);
  db.prepare('UPDATE map_scenarios SET name=?,hazard=?,notes=?,active=? WHERE id=?').run(req.body.name, req.body.hazard, req.body.notes || '', req.body.active === '0' ? 0 : 1, req.params.id); audit(req, 'edit', 'map-scenario', req.params.id, { before }); res.redirect('/maps/scenarios/' + req.params.id + '?ok=Saved');
});
router.post('/maps/scenarios/:id/points', staff, (req, res) => {
  const ins = db.prepare('INSERT INTO map_points(scenario_id,lat,lng,weight,label) VALUES(?,?,?,?,?)'), rows = [];
  for (const line of String(req.body.lines || '').split('\n').map(l => l.trim()).filter(Boolean)) {
    const p = line.split(','), lat = parseFloat(p[0]), lng = parseFloat(p[1]), w = p[2] === undefined || p[2].trim() === '' ? 5 : parseFloat(p[2]);
    if (!valid(lat, lng) || !(w >= 1 && w <= 10)) return bad(req, res, `Cannot read this line: "${line}". Use: latitude, longitude, weight 1-10, label.`);
    rows.push([req.params.id, lat, lng, w, p.slice(3).join(',').trim()]);
  }
  db.transaction(() => rows.forEach(r => ins.run(...r)))(); audit(req, 'add-points', 'map-scenario', req.params.id, req.body.lines); res.redirect(`/maps/scenarios/${req.params.id}?ok=${rows.length} points added`);
});
router.post('/maps/points/:id/void', staff, (req, res) => { // hiding keeps the point; nothing is deleted
  const p = db.prepare('SELECT * FROM map_points WHERE id=?').get(req.params.id); if (!p) return res.sendStatus(404);
  db.prepare('UPDATE map_points SET void=1-void WHERE id=?').run(p.id); audit(req, 'toggle-void', 'map-point', p.id); res.redirect('/maps/scenarios/' + p.scenario_id);
});
router.get('/maps/pins', staff, (req, res) => {
  const rows = db.prepare('SELECT * FROM map_pins ORDER BY void,id DESC').all();
  res.send(layout(req, 'Other pins', `<p class="muted">New pins are placed on the Maps page ("A new pin"). Hiding a pin removes it from the map and keeps the record.</p><table><tr><th>Label</th><th>Category</th><th>Position</th><th></th></tr>${rows.map(p => `<tr><td>${p.void ? '<s>' : ''}${esc(p.label)}${p.void ? '</s>' : ''}</td><td>${esc(p.category)}</td><td>${p.lat}, ${p.lng}</td><td><form method="post" action="/maps/pins/${p.id}/void"><button>${p.void ? 'Restore' : 'Hide'}</button></form></td></tr>`).join('')}</table><p><a class="btn" href="/maps">Back to the map</a></p>`));
});
router.post('/maps/pins/:id/void', staff, (req, res) => { db.prepare('UPDATE map_pins SET void=1-void WHERE id=?').run(req.params.id); audit(req, 'toggle-void', 'map-pin', req.params.id); res.redirect('/maps/pins'); });

// Overlay layers: GeoJSON files (for example hazard zones converted from GIS). Each upload replaces the shown file; older files stay on disk.
router.get('/maps/layers', staff, (req, res) => {
  const rows = db.prepare('SELECT * FROM map_layers ORDER BY active DESC,name').all();
  res.send(layout(req, 'Overlay layers', `<p class="muted">Upload a GeoJSON file (.geojson / .json). Other GIS formats (such as shapefiles) must first be exported to GeoJSON, for example with QGIS.</p>
<form method="post" action="/maps/layers" class="row card"><input name="name" placeholder="Layer name (e.g. Flood hazard)" required><input type="color" name="color" value="#e65100"><button>Add layer</button></form>
<table><tr><th>Layer</th><th>Colour</th><th>File</th><th>Upload</th></tr>${rows.map(l => `<tr><td>${esc(l.name)}</td><td><span style="background:${esc(l.color)};padding:0 14px">&nbsp;</span></td><td>${l.path ? 'uploaded ' + fmt(l.uploaded_at.slice(0, 16)) : 'none yet'}</td><td><input type="file" id="f${l.id}" accept=".geojson,.json"> <button type="button" onclick="up(${l.id})">Upload</button></td></tr>`).join('')}</table>
<script>async function up(id){const f=document.getElementById('f'+id).files[0];if(!f)return;const r=await fetch('/maps/layers/'+id+'/geojson',{method:'POST',body:f});if(r.ok)location='/maps/layers?ok=Uploaded';else alert((await r.json().catch(()=>({}))).error||'Upload failed')}</script><p><a class="btn" href="/maps">Back to the map</a></p>`));
});
router.post('/maps/layers', staff, (req, res) => {
  if (!String(req.body.name || '').trim()) return bad(req, res, 'Enter a layer name.');
  const r = db.prepare('INSERT INTO map_layers(name,color) VALUES(?,?)').run(req.body.name.trim(), /^#[0-9a-fA-F]{6}$/.test(req.body.color) ? req.body.color : '#e65100'); audit(req, 'add', 'map-layer', r.lastInsertRowid, req.body); res.redirect('/maps/layers');
});
router.post('/maps/layers/:id/geojson', staff, express.raw({ type: () => true, limit: '40mb' }), (req, res) => {
  if (!db.prepare('SELECT id FROM map_layers WHERE id=?').get(req.params.id)) return res.status(404).json({ error: 'Unknown layer.' });
  let j; try { j = JSON.parse(req.body.toString('utf8')); } catch (e) { return res.status(400).json({ error: 'This is not a GeoJSON file (it cannot be read as JSON).' }); }
  if (!j || !['FeatureCollection', 'Feature', 'GeometryCollection', 'Point', 'MultiPoint', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon'].includes(j.type)) return res.status(400).json({ error: 'This is JSON, but not GeoJSON. Export the layer as GeoJSON from your GIS software.' });
  const p = path.join(DIR, 'uploads', crypto.randomBytes(6).toString('hex') + '_layer' + req.params.id + '.geojson'); fs.writeFileSync(p, req.body);
  db.prepare('UPDATE map_layers SET path=?,uploaded_at=? WHERE id=?').run(p, new Date().toISOString(), req.params.id);
  db.prepare('INSERT INTO files(owner,owner_id,name,path,uploaded_at,uploaded_by) VALUES(?,?,?,?,?,?)').run('maplayer', req.params.id, 'layer.geojson', p, new Date().toISOString(), req.user.username);
  audit(req, 'upload', 'map-layer', req.params.id); res.json({ ok: true });
});
router.get('/maps/layers/:id.geojson', (req, res) => { const l = db.prepare('SELECT path FROM map_layers WHERE id=?').get(req.params.id); l && l.path ? res.type('application/geo+json').sendFile(path.resolve(l.path)) : res.sendStatus(404); });
module.exports = router;
