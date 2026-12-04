(function () {
  const cfg = window.MAPCFG, $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const map = L.map('map').setView(cfg.center, 12);
  if (cfg.hasBase) protomapsL.leafletLayer({ url: '/basemap.pmtiles', flavor: 'light' }).addTo(map); else $('nobase').hidden = false;
  const groups = { centers: L.layerGroup().addTo(map), incidents: L.layerGroup().addTo(map), pins: L.layerGroup().addTo(map), points: L.layerGroup().addTo(map) };
  const overlays = {};
  let data = null, heat = null, fitted = false, built = false;
  const dot = (ll, color, html, r) => L.circleMarker(ll, { radius: r || 8, color: '#fff', weight: 2, fillColor: color, fillOpacity: 0.95 }).bindPopup(html);
  async function load() { data = await (await fetch('/maps/data.json')).json(); draw(); }
  function draw() {
    ['centers', 'incidents', 'pins'].forEach(k => groups[k].clearLayers());
    const all = [];
    data.centers.forEach(c => { groups.centers.addLayer(dot([c.lat, c.lng], '#1b7f3b', '<b>' + esc(c.name) + '</b><br>' + esc(c.kind) + '<br>Status: ' + esc(c.status) + '<br><a href="/evacuation/' + c.id + '">Open record</a>', 9)); all.push([c.lat, c.lng]); });
    data.incidents.forEach(i => { groups.incidents.addLayer(dot([i.lat, i.lng], '#c62828', '<b>#' + i.id + ' ' + esc(i.type) + '</b><br>' + esc((i.called_at || '').replace('T', ' ')) + '<br>' + esc(i.location) + '<br><a href="/incidents/' + i.id + '">Open record</a>')); all.push([i.lat, i.lng]); });
    data.pins.forEach(p => { groups.pins.addLayer(dot([p.lat, p.lng], '#1565c0', '<b>' + esc(p.label) + '</b><br>' + esc(p.category))); all.push([p.lat, p.lng]); });
    if (!fitted && all.length) { map.fitBounds(all, { maxZoom: 15, padding: [30, 30] }); fitted = true; }
    visibility(); buildControls(); updateHeat(); fillPlace();
  }
  function visibility() { [['vc', 'centers'], ['vi', 'incidents'], ['vp', 'pins']].forEach(([cb, g]) => { if ($(cb).checked) groups[g].addTo(map); else map.removeLayer(groups[g]); }); }
  function buildControls() {
    const h = $('heat'), keep = h.value; h.length = 1;
    data.scenarios.forEach(s => h.add(new Option('Scenario: ' + s.name, 's' + s.id)));
    h.add(new Option('Incident records', 'incidents')); h.value = keep;
    const t = $('htype'), tk = t.value; t.length = 1; data.incidentTypes.forEach(x => t.add(new Option(x, x))); t.value = tk;
    if (built) return; built = true;
    data.layers.forEach(l => {
      const lab = document.createElement('label'); lab.style.display = 'inline'; lab.innerHTML = '<input type="checkbox"> ' + esc(l.name) + ' &nbsp;';
      lab.firstChild.addEventListener('change', async e => {
        if (!e.target.checked) { if (overlays[l.id]) map.removeLayer(overlays[l.id]); return; }
        if (!overlays[l.id]) {
          const gj = await (await fetch('/maps/layers/' + l.id + '.geojson')).json(), col = l.color || '#e65100';
          overlays[l.id] = L.geoJSON(gj, { style: { color: col, weight: 2, fillOpacity: 0.2 }, pointToLayer: (f, ll) => L.circleMarker(ll, { radius: 6, color: col }),
            onEachFeature: (f, layer) => { const p = f.properties || {}, k = Object.keys(p).slice(0, 6); if (k.length) layer.bindPopup(k.map(x => '<b>' + esc(x) + '</b>: ' + esc(p[x])).join('<br>')); } });
        }
        overlays[l.id].addTo(map);
      });
      $('overlays').appendChild(lab);
    });
  }
  function updateHeat() {
    if (heat) { map.removeLayer(heat); heat = null; } groups.points.clearLayers();
    const v = $('heat').value; let pts = [];
    if (v.charAt(0) === 's') {
      const s = data.scenarios.find(x => 's' + x.id === v);
      if (s) { pts = s.points.map(p => [p.lat, p.lng, Math.min(1, p.weight / 10)]); s.points.forEach(p => groups.points.addLayer(dot([p.lat, p.lng], '#6a1b9a', esc(p.label || 'Scenario point') + '<br>Weight ' + p.weight, 4))); }
    } else if (v === 'incidents') { const t = $('htype').value; pts = data.incidents.filter(i => !t || i.type === t).map(i => [i.lat, i.lng, 0.6]); }
    $('htypewrap').hidden = v !== 'incidents';
    if (pts.length) heat = L.heatLayer(pts, { radius: 35, blur: 25, max: 1 }).addTo(map);
    $('heatinfo').textContent = v ? pts.length + ' points' + (pts.length ? '' : ' (none placed yet)') : '';
  }
  function fillPlace(first) {
    const k = $('pkind').value, sel = $('pid'), prev = sel.value; sel.innerHTML = '';
    sel.hidden = !['incident', 'center', 'point'].includes(k); $('pextra').hidden = !['pin', 'point'].includes(k); $('pcat').hidden = k !== 'pin'; $('pw').hidden = k !== 'point';
    if (k === 'incident') data.allIncidents.forEach(i => sel.add(new Option('#' + i.id + ' ' + i.type + ' ' + (i.called_at || '').slice(0, 10) + (i.placed ? '' : ' (not placed)'), i.id)));
    if (k === 'center') data.allCenters.forEach(c => sel.add(new Option(c.name + (c.placed ? '' : ' (not placed)'), c.id)));
    if (k === 'point') data.scenarios.forEach(s => sel.add(new Option(s.name, s.id)));
    if (prev) sel.value = prev;
    if (first) { const q = new URLSearchParams(location.search); if (q.get('id') && q.get('place') === k) sel.value = q.get('id'); }
    map.getContainer().style.cursor = k ? 'crosshair' : '';
  }
  ['vc', 'vi', 'vp'].forEach(id => $(id).addEventListener('change', visibility));
  $('heat').addEventListener('change', updateHeat); $('htype').addEventListener('change', updateHeat);
  $('pkind').addEventListener('change', () => fillPlace());
  map.on('click', async e => {
    const k = $('pkind').value; if (!k) return;
    const body = new URLSearchParams({ kind: k, id: $('pid').value, lat: e.latlng.lat.toFixed(6), lng: e.latlng.lng.toFixed(6), label: $('plabel').value, category: $('pcat').value, weight: $('pw').value });
    const r = await fetch('/maps/place', { method: 'POST', body }), j = await r.json().catch(() => ({}));
    $('pmsg').textContent = r.ok ? 'Saved.' : (j.error || 'Not saved.');
    if (r.ok) { if (k === 'pin') $('plabel').value = ''; await load(); }
  });
  load().then(() => { const q = new URLSearchParams(location.search), k = q.get('place'); if (k && [...$('pkind').options].some(o => o.value === k)) { $('pkind').value = k; fillPlace(true); } });
})();
