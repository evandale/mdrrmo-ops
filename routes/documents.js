const router = require('express').Router();
const { db, audit } = require('../db');
const { layout, esc, opts, today } = require('../ui');
const { panel } = require('./files');
const { need } = require('../auth');
const CATS = ['Memorandum', 'Ordinance', 'Office Order', 'Map', 'Other'];
const F = ['category', 'ref_no', 'doc_date', 'title', 'office', 'notes'];
const form = d => `<div class="row"><div><label>Category</label><select name="category">${opts(CATS, d.category)}</select></div><div><label>Reference no.</label><input name="ref_no" value="${esc(d.ref_no)}"></div><div><label>Document date</label><input type="date" name="doc_date" value="${d.doc_date || today()}"></div></div>
<label>Title / subject</label><input name="title" value="${esc(d.title)}" style="width:100%" required><label>Responsible office</label><input name="office" value="${esc(d.office)}" style="width:100%"><label>Notes</label><textarea name="notes" rows="2">${esc(d.notes)}</textarea>`;

router.get('/documents', (req, res) => {
  const { q = '', cat = '', year = '' } = req.query, l = '%' + q + '%';
  const rows = db.prepare(`SELECT d.*,(SELECT COUNT(*) FROM files WHERE owner='document' AND owner_id=d.id) n FROM documents d WHERE (?='' OR category=?) AND (?='' OR substr(doc_date,1,4)=?) AND (title LIKE ? OR ref_no LIKE ? OR office LIKE ? OR notes LIKE ?) ORDER BY doc_date DESC LIMIT 300`).all(cat, cat, year, year, l, l, l, l);
  res.send(layout(req, 'Official documents', `${req.user.role === 'team' ? '' : '<p><a class="btn" href="/documents/new">Add document</a></p>'}<form class="row"><input name="q" placeholder="Search title, reference, office" value="${esc(q)}"><select name="cat"><option value="">All categories</option>${opts(CATS, cat)}</select><input name="year" placeholder="Year" value="${esc(year)}" style="width:6em"><button>Search</button></form>
<p class="muted">Search covers the details typed in here, not the text inside scanned pages.</p><table><tr><th>Ref.</th><th>Title</th><th>Category</th><th>Date</th><th>Office</th><th>Files</th></tr>${rows.map(r => `<tr><td>${esc(r.ref_no)}</td><td><a href="/documents/${r.id}">${esc(r.title)}</a></td><td>${esc(r.category)}</td><td>${r.doc_date}</td><td>${esc(r.office)}</td><td>${r.n}</td></tr>`).join('')}</table>`));
});
router.get('/documents/new', need('admin', 'head'), (req, res) => res.send(layout(req, 'Add document', `<form method="post" action="/documents" class="card">${form({})}<button>Save, then upload the scan</button></form>`)));
router.post('/documents', need('admin', 'head'), (req, res) => {
  const b = req.body, r = db.prepare(`INSERT INTO documents(${F.join(',')},created_at) VALUES(${F.map(() => '?').join(',')},?)`).run(...F.map(f => b[f] ?? ''), new Date().toISOString());
  audit(req, 'add', 'document', r.lastInsertRowid, b); res.redirect('/documents/' + r.lastInsertRowid + '?ok=Saved');
});
router.get('/documents/:id', (req, res) => {
  const d = db.prepare('SELECT * FROM documents WHERE id=?').get(req.params.id); if (!d) return res.sendStatus(404);
  const staff = req.user.role !== 'team';
  res.send(layout(req, d.title, `${staff ? `<form method="post" action="/documents/${d.id}" class="card">${form(d)}<button>Save changes</button></form>` : `<div class="card"><p>${esc(d.category)} · ${esc(d.ref_no)} · ${d.doc_date}<br>${esc(d.office)}<br>${esc(d.notes)}</p></div>`}${panel('document', d.id, staff)}`));
});
router.post('/documents/:id', need('admin', 'head'), (req, res) => {
  const b = req.body, before = db.prepare('SELECT * FROM documents WHERE id=?').get(req.params.id);
  db.prepare(`UPDATE documents SET ${F.map(f => f + '=?').join(',')} WHERE id=?`).run(...F.map(f => b[f] ?? ''), req.params.id);
  audit(req, 'edit', 'document', req.params.id, { before }); res.redirect('/documents/' + req.params.id + '?ok=Saved');
});
module.exports = router;
