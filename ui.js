const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const INCIDENT_TYPES = ['Traffic accident', 'Fire', 'Flood', 'Medical emergency', 'Landslide', 'Missing person', 'Power outage', 'Other'];
const DUTIES = ['CCTV monitoring', 'Radio monitoring', 'Response to emergency call', 'Checking/cleaning of rescue equipment', 'Cleaning of office/area', 'Office driver', 'Assist BFP response', 'Other'];
const opts = (list, sel) => list.map(o => { const [v, l] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(v)}"${String(v) === String(sel) ? ' selected' : ''}>${esc(l)}</option>`; }).join('');
const nowLocal = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
const today = () => nowLocal().slice(0, 10);
const fmt = s => s ? String(s).replace('T', ' ') : '';
const css = `*{box-sizing:border-box}body{font:18px system-ui,sans-serif;margin:0;background:#f4f6f8;color:#1b2430}nav{background:#12355b;padding:8px 12px;display:flex;flex-wrap:wrap;gap:6px 14px}nav a,nav span{color:#fff;text-decoration:none}nav span{margin-left:auto}main{max-width:1100px;margin:auto;padding:12px}.card{background:#fff;border:1px solid #d5dbe2;border-radius:8px;padding:12px;margin:0 0 14px}table{width:100%;border-collapse:collapse;background:#fff;margin-bottom:14px}td,th{border:1px solid #d5dbe2;padding:6px 8px;text-align:left;vertical-align:top}th{background:#e8edf2}input,select,textarea,button{font:inherit;padding:8px;margin:2px 0;max-width:100%}textarea{width:100%}button,.btn{background:#12355b;color:#fff;border:0;border-radius:6px;padding:10px 16px;cursor:pointer;text-decoration:none}label{display:block;margin-top:8px;font-weight:600}.row{display:flex;flex-wrap:wrap;gap:10px;align-items:end}.warn{background:#fff3cd;border:1px solid #e0c36a;padding:10px;border-radius:8px;margin-bottom:12px}.bad{color:#b00020}.muted{color:#667}img.th{height:90px;margin:4px;border:1px solid #ccc}@media print{nav,form,.noprint{display:none}body{background:#fff}}`;
function layout(req, title, body) {
  const u = req.user;
  const nav = [['/', 'Home'], ['/roster', 'Roster'], ['/logs', 'Logbook'], ['/rollcall', 'Roll call'], ['/incidents', 'Incidents'], ['/reports', 'Reports']];
  if (u && u.role !== 'team') nav.push(['/people', 'Personnel'], ['/stakeholders', 'Stakeholders']);
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} - MDRRMO</title><link rel="stylesheet" href="/s.css"></head><body>${u ? `<nav>${nav.map(n => `<a href="${n[0]}">${n[1]}</a>`).join('')}<span>${esc(u.username)} · <a href="/pin">Change PIN</a> · <a href="/logout">Logout</a></span></nav>` : ''}<main><h1>${esc(title)}</h1>${body}</main></body></html>`;
}
module.exports = { esc, opts, nowLocal, today, fmt, css, layout, INCIDENT_TYPES, DUTIES };
