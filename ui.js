const { db } = require('./db');
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const INCIDENT_TYPES = ['Traffic accident', 'Fire', 'Flood', 'Medical emergency', 'Landslide', 'Missing person', 'Power outage', 'Other'];
const DUTIES = ['CCTV monitoring', 'Radio monitoring', 'Response to emergency call', 'Checking/cleaning of rescue equipment', 'Cleaning of office/area', 'Office driver', 'Assist BFP response', 'Other'];
const opts = (list, sel) => list.map(o => { const [v, l] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(v)}"${String(v) === String(sel) ? ' selected' : ''}>${esc(l)}</option>`; }).join('');
const nowLocal = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
const today = () => nowLocal().slice(0, 10);
const fmt = s => s ? String(s).replace('T', ' ') : '';
const css = `
:root{--ink:#1b2430;--muted:#667085;--line:#e1e6ec;--bg:#f4f6f9;--brand:#12355b;--ok:#1b7f3b;--bad:#b42318;--warn:#b54708}
*{box-sizing:border-box}[hidden]{display:none!important}
body{font:17px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;background:var(--bg);color:var(--ink)}
a{color:#1f56a5}h1{font-size:1.55rem;margin:0 0 16px}h2{font-size:1.1rem;margin:18px 0 10px}.card h2:first-child{margin-top:0}
#side{position:fixed;inset:0 auto 0 0;width:232px;background:var(--brand);color:#fff;padding:14px 10px;overflow-y:auto;display:flex;flex-direction:column}
.brand{font-weight:700;font-size:1.15rem;padding:2px 10px 6px;line-height:1.15}.brand small{font-weight:400;opacity:.75;font-size:.8rem}
.mg{font-size:.72rem;letter-spacing:.08em;text-transform:uppercase;opacity:.6;margin:10px 10px 3px}
#side a{display:block;color:#e8eef6;text-decoration:none;padding:6px 10px;border-radius:8px;margin:1px 0;font-size:.95rem}#side a:hover{background:rgba(255,255,255,.12)}#side a.on{background:#fff;color:var(--brand);font-weight:600}
.me{margin-top:auto;padding:12px 10px 0;border-top:1px solid rgba(255,255,255,.2);font-size:.9rem}.me a{display:inline!important;padding:0!important;text-decoration:underline!important;color:#fff!important}
.content.hasside{margin-left:232px}.content:not(.hasside) main{max-width:460px;margin:8vh auto}
main{max-width:1180px;margin:0 auto;padding:22px 28px 90px}main.wide{max-width:none}
.menubtn{display:none;width:100%;border-radius:0;text-align:left}
.card{background:#fff;border:1px solid var(--line);border-radius:10px;padding:16px;margin:0 0 14px;box-shadow:0 1px 2px rgba(16,24,40,.04)}
table{width:100%;border-collapse:collapse;background:#fff;margin-bottom:14px;border:1px solid var(--line);border-radius:8px}
td,th{border-bottom:1px solid var(--line);padding:8px 10px;text-align:left;vertical-align:top}th{background:#f0f3f7;font-size:.82rem;color:#475467;text-transform:uppercase;letter-spacing:.03em}tbody tr:hover td{background:#fafbfd}
input,select,textarea,button{font:inherit;max-width:100%}
input,select,textarea{border:1px solid #c6cfd9;border-radius:8px;padding:9px 10px;background:#fff;color:var(--ink)}input:focus,select:focus,textarea:focus{outline:3px solid #9ec5fe;border-color:#5b9bf0}textarea{width:100%}
.row,.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px 14px;align-items:end}.row input,.row select{width:100%}.row td,td .row{margin:0}
label{display:block;font-weight:600;font-size:.9rem;margin:10px 0 4px;color:#344054}.row label{margin-top:0}label input[type=checkbox],label input[type=radio]{margin-right:6px}
button,.btn{background:var(--brand);color:#fff;border:1px solid var(--brand);border-radius:8px;padding:10px 16px;font-weight:600;cursor:pointer;text-decoration:none;display:inline-block}button:hover,.btn:hover{filter:brightness(1.15)}button:disabled{opacity:.5;cursor:wait}
.sec{background:#fff;color:var(--brand)}.tiny{padding:6px 10px;font-size:.85rem;margin-left:6px}
.warn,.info,.ok{padding:10px 14px;border-radius:8px;margin:0 0 12px;border:1px solid}.warn{background:#fff6e5;border-color:#f0c36d}.info{background:#eef4fc;border-color:#b9d3f3}.ok{background:#e8f6ec;border-color:#9fd3ae}
p.bad{color:var(--bad);font-weight:600}b.bad{background:#fde8e6;color:#9b1c1c;padding:1px 9px;border-radius:999px;font-size:.82em;white-space:nowrap}.muted{color:var(--muted)}
.alert{background:var(--bad);color:#fff;padding:10px 20px}.alert a{color:#fff;font-weight:700}
.pill{display:inline-block;padding:2px 10px;border-radius:999px;font-size:.8rem;font-weight:700;background:#e4e7ec;color:#344054}.pill.red{background:#fde8e6;color:#9b1c1c}.pill.amber{background:#fdf0d5;color:#8a4b08}.pill.green{background:#dcf3e3;color:#17653a}
.quick{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin-bottom:16px}.quick .btn{text-align:center;padding:18px;font-size:1.15rem}
.dash{display:grid;grid-template-columns:repeat(auto-fit,minmax(380px,1fr));gap:14px;align-items:start}.dash .card{margin:0}.att{list-style:none;margin:0;padding:0}.att li{padding:7px 0;border-bottom:1px solid var(--line)}.att li:last-child{border:0}
.cols{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(280px,1fr);gap:16px;align-items:start}.stick{position:sticky;top:12px}.slots{margin:0;padding-left:0;list-style:none}.slots li{padding:8px 0;border-bottom:1px solid var(--line)}
.savebar{position:sticky;bottom:0;display:flex;gap:10px;align-items:center;flex-wrap:wrap;background:#fff;border-top:1px solid var(--line);padding:12px 0 2px;margin-top:10px}
.st-present td{background:#f1faf3}.st-off td,.st-leave td{background:#f2f4f7}.st-absent td{background:#fdeeed}
.rcrow{display:grid;grid-template-columns:minmax(170px,1.2fr) auto minmax(170px,1fr);gap:12px;align-items:center;padding:9px 6px;border-bottom:1px solid var(--line)}.rcrow.done{background:#f7faf8}.rcrow.miss{background:#fff5f4}.rcrow .note{width:100%}
.seg{display:flex}.seg input{position:absolute;opacity:0;width:1px;height:1px}.seg label{margin:0;padding:11px 18px;border:1px solid #c6cfd9;cursor:pointer;min-width:118px;text-align:center;background:#fff;font-weight:600;color:var(--ink)}
.seg label.yes{border-radius:8px 0 0 8px}.seg label.no{border-radius:0 8px 8px 0;margin-left:-1px}.seg input:checked+label.yes{background:var(--ok);border-color:var(--ok);color:#fff}.seg input:checked+label.no{background:var(--bad);border-color:var(--bad);color:#fff}.seg input:focus-visible+label{outline:3px solid #9ec5fe}
.mapwrap{display:flex;gap:14px;align-items:stretch}.mapside{width:310px;flex:none}.mapwrap #map{flex:1;height:calc(100vh - 110px);min-height:520px;border:1px solid #ccc;border-radius:10px}.lg i{display:inline-block;width:12px;height:12px;border-radius:50%;margin:0 4px 0 0}
img.th{height:90px;margin:4px;border:1px solid #ccc;border-radius:6px}
.duties{display:grid;grid-template-columns:repeat(auto-fit,minmax(270px,1fr));gap:10px;margin-bottom:14px}.duty{display:block;border:2px solid var(--line);border-radius:10px;padding:12px 14px;background:#fff;color:var(--ink);text-decoration:none}.duty.sel{border-color:var(--brand);box-shadow:0 0 0 3px #c9dcf5}.duty b{font-size:1.1rem}.duty.off{opacity:.6}
.pill.teamA{background:#dbeafe;color:#1e40af}.pill.teamB{background:#ffe8cc;color:#9a4a00}
.week th,.week td{text-align:center;font-size:.95rem}.week td.tA{background:#e8f1ff}.week td.tB{background:#fff1de}.week td.full{background:#e8f6ec;font-weight:600}.week th.now{background:var(--brand);color:#fff}.week .sel{outline:3px solid #5b9bf0;outline-offset:-3px}
.legend span{display:inline-block;padding:3px 10px;border-radius:999px;margin:0 8px 6px 0;font-size:.85rem}.chip{display:inline-block;margin:0 8px 0 0;font-weight:400;font-size:.85rem}.big td{font-size:1.05rem}
.mgrid td,.mgrid th{text-align:center;padding:4px 3px;font-size:.82rem;min-width:24px}.mgrid td.nm{text-align:left;white-space:nowrap;font-size:.9rem}.cP{background:#dcf3e3}.cO,.cL{background:#e4e7ec}.cA{background:#fde8e6;font-weight:700}
.tabs{display:flex;gap:6px;flex-wrap:wrap;margin:0 0 14px;border-bottom:2px solid var(--line)}.tabs a{padding:10px 16px;text-decoration:none;color:#475467;font-weight:600;border-radius:8px 8px 0 0;margin-bottom:-2px;border-bottom:3px solid transparent}.tabs a.on{color:var(--brand);border-bottom-color:var(--brand);background:#fff}
@media(max-width:900px){#side{position:static;width:auto;display:none}#side.open{display:flex}.content.hasside{margin-left:0}.menubtn{display:block}main{padding:14px 12px 90px}.cols,.mapwrap{display:block}.stick{position:static}.rcrow{grid-template-columns:1fr}.mapside{width:auto}}
@media print{#side,.menubtn,.alert,.savebar,.noprint,form{display:none}.content.hasside{margin-left:0}body{background:#fff}main{padding:0}}`;
const MENU = [
  ['Today', [['/', 'Home'], ['/roster', 'Roster & monitoring'], ['/rollcall', 'Roll call'], ['/logs', 'Logbook']]],
  ['Incidents', [['/incidents', 'Incident reports'], ['/cctv', 'CCTV requests']]],
  ['Staff', [['/dtr', 'DTR'], ['/accomplishment', 'Accomplishment'], ['/ipcr', 'IPCR'], ['/activities', 'Trainings']]],
  ['Resources', [['/supplies', 'Supplies'], ['/evacuation', 'Evacuation centers'], ['/maps', 'Maps'], ['/documents', 'Documents']]],
  ['Reports', [['/reports', 'Reports']]],
  ['Admin', [['/people', 'Personnel'], ['/stakeholders', 'Stakeholders']], true],
];
function layout(req, title, body, o = {}) {
  const u = req.user, p = req.path || '/', staff = u && u.role !== 'team';
  const on = h => h === '/' ? p === '/' : p === h || p.startsWith(h + '/');
  let alert = '';
  if (u) { const l = db.prepare('SELECT at FROM rollcalls ORDER BY at DESC LIMIT 1').get(), m = l ? Math.round((Date.now() - new Date(l.at)) / 60000) : 0; if (m >= 120) alert = `<div class="alert noprint">Radio roll call overdue: last one was ${m} min ago. <a href="/rollcall">Do roll call now</a></div>`; }
  const flash = req.query && req.query.ok ? `<p class="ok">${esc(req.query.ok)}</p>` : '';
  const side = u ? `<button class="menubtn" type="button">&#9776; Menu</button><aside id="side"><div class="brand">MDRRMO<br><small>Kauswagan</small></div>${MENU.filter(g => !g[2] || staff).map(g => `<div class="mg">${g[0]}</div>${g[1].map(([h, t]) => `<a href="${h}"${on(h) ? ' class="on"' : ''}>${t}</a>`).join('')}`).join('')}<div class="me">${esc(u.username)}<br><a href="/pin">Change PIN</a> · <a href="/logout">Logout</a></div></aside>` : '';
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} - MDRRMO</title><link rel="stylesheet" href="/s.css"></head><body${u ? ' data-auth="1"' : ''}>${side}<div class="content${u ? ' hasside' : ''}">${alert}<main${o.wide ? ' class="wide"' : ''}><h1>${esc(title)}</h1>${flash}${body}</main></div><script src="/public/app.js"></script></body></html>`;
}
module.exports = { esc, opts, nowLocal, today, fmt, css, layout, INCIDENT_TYPES, DUTIES };
