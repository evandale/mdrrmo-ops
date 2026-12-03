const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const router = express.Router();
const { db, audit, DIR } = require('../db');
const { esc, fmt } = require('../ui');
const WHO = { cctv: ['admin', 'head', 'team'], activity: ['admin', 'head', 'team'], document: ['admin', 'head'], evac: ['admin', 'head'] }; // who may upload
router.post('/attach/:owner/:id', express.raw({ type: () => true, limit: '25mb' }), (req, res) => {
  const { owner, id } = req.params;
  if (!(WHO[owner] || []).includes(req.user.role)) return res.sendStatus(403);
  const name = decodeURIComponent(req.headers['x-name'] || 'file').replace(/[^\w.\- ]/g, '_'), p = path.join(DIR, 'uploads', crypto.randomBytes(6).toString('hex') + '_' + name);
  fs.writeFileSync(p, req.body);
  const r = db.prepare('INSERT INTO files(owner,owner_id,name,path,uploaded_at,uploaded_by) VALUES(?,?,?,?,?,?)').run(owner, id, name, p, new Date().toISOString(), req.user.username);
  audit(req, 'upload', 'file-' + owner, id, { name }); res.json({ id: r.lastInsertRowid });
});
router.get('/f/:id', (req, res) => { const f = db.prepare('SELECT * FROM files WHERE id=?').get(req.params.id); f ? res.sendFile(path.resolve(f.path)) : res.sendStatus(404); });
// Files are never removed; a new upload to a document becomes its next version.
const panel = (owner, id, can) => {
  const rows = db.prepare('SELECT * FROM files WHERE owner=? AND owner_id=? ORDER BY id').all(owner, id);
  const item = (f, i) => owner !== 'document' && /\.(jpe?g|png|gif|webp)$/i.test(f.name) ? `<a href="/f/${f.id}"><img class="th" src="/f/${f.id}"></a> ` : `<p>Version ${i + 1}: <a href="/f/${f.id}">${esc(f.name)}</a> (${fmt(f.uploaded_at.slice(0, 16))})</p>`;
  return `<div class="card"><h2>${owner === 'document' ? 'Scanned files (versions)' : 'Photos and scans'}</h2>${rows.map(item).join('') || '<p class="muted">None yet.</p>'}${can ? `<p><input type="file" id="f" multiple> <button type="button" onclick="up()">Upload</button></p><script>async function up(){for(const f of document.getElementById('f').files){await fetch('/attach/${owner}/${id}',{method:'POST',headers:{'x-name':encodeURIComponent(f.name)},body:f})}location.reload()}</script>` : ''}</div>`;
};
module.exports = { router, panel };
