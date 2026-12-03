const router = require('express').Router();
const { db, audit, people } = require('../db');
const { layout, esc, opts, today, fmt } = require('../ui');
const { need } = require('../auth');
const C = require('../config');
const addDays = require('./roster').addDays;
const staff = need('admin', 'head');
const CATS = ['Food packs', 'Medicine', 'Rescue gear', 'Others'];
const n = (sql, ...a) => db.prepare(sql).get(...a).n;
const r3 = x => Math.round(x * 1000) / 1000;
const num = v => {
  const raw = String(v ?? '').trim(), x = Number(raw), rounded = r3(x);
  return raw && Number.isFinite(x) && rounded > 0 ? rounded : NaN;
};
const bad = (req, res, m) => res.status(400).send(layout(req, 'Not saved', `<p class="bad">${esc(m)}</p><p><a class="btn" href="javascript:history.back()">Back</a></p>`));
const itemValues = b => {
  const name = String(b.name ?? '').trim(), unit = String(b.unit ?? '').trim(), raw = String(b.low_level ?? '').trim(), low = raw ? Number(raw) : 0;
  if (!name || !unit) return { error: 'Enter an item name and unit.' };
  if (!CATS.includes(b.category)) return { error: 'Choose a valid category.' };
  if (!Number.isFinite(low) || low < 0) return { error: 'Low-stock level must be a non-negative number.' };
  return { values: [name, b.category, unit, r3(low), b.notes || ''] };
};
const onHand = id => n('SELECT COALESCE(SUM(qty),0) n FROM stock_lots WHERE item_id=?', id);
const onLoan = id => n("SELECT COALESCE(SUM(qty-returned_qty),0) n FROM stock_loans WHERE item_id=? AND status!='Returned'", id);
const lots = id => db.prepare(`SELECT l.*,s.name loc FROM stock_lots l JOIN stock_locations s ON s.id=l.location_id WHERE l.item_id=? ORDER BY (l.qty=0), COALESCE(NULLIF(l.expiry,''),'9999'), l.id`).all(id);
const warnDate = () => addDays(today(), C.expiryWarnDays);
const expTag = l => !l.expiry || l.qty <= 0 ? '' : l.expiry < today() ? '<b class="bad">EXPIRED</b>' : l.expiry <= warnDate() ? '<b class="bad">expires soon</b>' : '';
// Every change to stock is written to stock_log; nothing is deleted.
function move(req, o) {
  db.prepare('UPDATE stock_lots SET qty=ROUND(qty+?,3) WHERE id=?').run(o.qty, o.lot);
  db.prepare('INSERT INTO stock_log(at,item_id,lot_id,kind,qty,party,authorized_by,notes,person_id,user,loan_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run(new Date().toISOString(), o.item, o.lot, o.kind, o.qty, o.party || '', o.auth || '', o.notes || '', o.person || null, req.user.username, o.loan || null);
}
const lotSel = (ls, unit, name = 'lot_id') => `<select name="${name}" required>${ls.map(l => `<option value="${l.id}">${esc(l.loc)} · expiry ${l.expiry || 'none'} · ${l.qty} ${esc(unit)}</option>`).join('')}</select>`;
const who = req => `<select name="person_id" required>${opts(people(req).map(p => [p.id, p.name]))}</select>`;

router.get('/supplies', (req, res) => {
  const cat = req.query.cat || '', items = db.prepare('SELECT * FROM stock_items WHERE active=1 AND (?=\'\' OR category=?) ORDER BY category,name').all(cat, cat);
  res.send(layout(req, 'Supplies and stockpile', `<p>${req.user.role === 'team' ? '' : '<a class="btn" href="/supplies/new">New item</a> <a class="btn" href="/supplies/locations">Storage places</a> '}<a class="btn" href="/supplies/loans">Borrowed items</a> <a class="btn" href="/supplies.csv">Download stock list (CSV)</a></p>
<form class="row"><select name="cat"><option value="">All categories</option>${opts(CATS, cat)}</select><button>Filter</button></form>
<table><tr><th>Category</th><th>Item</th><th>On hand</th><th>Borrowed out</th><th>Low-stock level</th><th>Notes</th></tr>${items.map(i => { const q = onHand(i.id), lt = i.low_level > 0 && q <= i.low_level, ex = lots(i.id).some(l => expTag(l));
    return `<tr><td>${esc(i.category)}</td><td><a href="/supplies/items/${i.id}">${esc(i.name)}</a></td><td>${q} ${esc(i.unit)} ${lt ? '<b class="bad">LOW</b>' : ''}</td><td>${onLoan(i.id) || ''}</td><td>${i.low_level || ''}</td><td>${ex ? '<b class="bad">expiry</b>' : ''}</td></tr>`; }).join('')}</table>`));
});
router.get('/supplies.csv', (req, res) => {
  const q = s => '"' + String(s ?? '').replace(/"/g, '""') + '"';
  const rows = db.prepare('SELECT i.category,i.name,i.unit,s.name loc,l.expiry,l.qty FROM stock_lots l JOIN stock_items i ON i.id=l.item_id JOIN stock_locations s ON s.id=l.location_id WHERE l.qty>0 ORDER BY i.category,i.name,l.expiry').all();
  res.type('text/csv').set('Content-Disposition', 'attachment; filename=stock.csv').send(['Category,Item,Unit,Location,Expiry,Quantity'].concat(rows.map(r => [r.category, r.name, r.unit, r.loc, r.expiry, r.qty].map(q).join(','))).join('\n'));
});
const itemForm = i => `<div class="row"><div><label>Category</label><select name="category">${opts(CATS, i.category)}</select></div><div><label>Item name</label><input name="name" value="${esc(i.name)}" required></div><div><label>Unit (pack, box, piece, sack...)</label><input name="unit" value="${esc(i.unit)}" required></div><div><label>Low-stock level</label><input name="low_level" value="${i.low_level || 0}" style="width:7em"></div></div><label>Notes</label><input name="notes" value="${esc(i.notes)}" style="width:100%">`;
router.get('/supplies/new', staff, (req, res) => res.send(layout(req, 'New supply item', `<form method="post" action="/supplies/new" class="card">${itemForm({})}<button>Save</button></form>`)));
router.post('/supplies/new', staff, (req, res) => {
  const { values, error } = itemValues(req.body); if (error) return bad(req, res, error);
  const r = db.prepare('INSERT INTO stock_items(name,category,unit,low_level,notes) VALUES(?,?,?,?,?)').run(...values);
  audit(req, 'add', 'stock-item', r.lastInsertRowid, req.body); res.redirect('/supplies/items/' + r.lastInsertRowid + '?ok=Saved');
});
router.get('/supplies/locations', staff, (req, res) => {
  const rows = db.prepare('SELECT * FROM stock_locations ORDER BY active DESC,name').all();
  res.send(layout(req, 'Storage places', `<form method="post" action="/supplies/locations" class="row card"><input name="name" placeholder="Storage place" required><button>Add</button></form><table><tr><th>Name</th><th>Active</th><th></th></tr>${rows.map(r => `<form method="post" action="/supplies/locations/${r.id}"><tr><td><input name="name" value="${esc(r.name)}"></td><td><select name="active">${opts([[1, 'Yes'], [0, 'No']], r.active)}</select></td><td><button>Save</button></td></tr></form>`).join('')}</table>`));
});
router.post('/supplies/locations', staff, (req, res) => { const r = db.prepare('INSERT INTO stock_locations(name) VALUES(?)').run(req.body.name); audit(req, 'add', 'stock-location', r.lastInsertRowid, req.body); res.redirect('/supplies/locations'); });
router.post('/supplies/locations/:id', staff, (req, res) => {
  const before = db.prepare('SELECT * FROM stock_locations WHERE id=?').get(req.params.id);
  db.prepare('UPDATE stock_locations SET name=?,active=? WHERE id=?').run(req.body.name, req.body.active, req.params.id); audit(req, 'edit', 'stock-location', req.params.id, { before }); res.redirect('/supplies/locations');
});
router.get('/supplies/items/:id', (req, res) => {
  const i = db.prepare('SELECT * FROM stock_items WHERE id=?').get(req.params.id); if (!i) return res.sendStatus(404);
  const ls = lots(i.id), avail = ls.filter(l => l.qty > 0), locs = db.prepare('SELECT * FROM stock_locations WHERE active=1 ORDER BY name').all(), isStaff = req.user.role !== 'team';
  const log = db.prepare('SELECT g.*,p.name pname FROM stock_log g LEFT JOIN personnel p ON p.id=g.person_id WHERE item_id=? ORDER BY g.id DESC LIMIT 40').all(i.id);
  const form = (act, title, body) => `<form method="post" action="/supplies/items/${i.id}/${act}" class="card"><h2>${title}</h2>${body}<button>Save</button></form>`;
  res.send(layout(req, i.name, `<p>On hand: <b>${onHand(i.id)} ${esc(i.unit)}</b> · borrowed out: ${onLoan(i.id)} · low-stock level: ${i.low_level || 'not set'}</p>
<table><tr><th>Storage place</th><th>Expiry</th><th>Quantity</th><th></th></tr>${ls.map(l => `<tr><td>${esc(l.loc)}</td><td>${l.expiry || 'none'}</td><td>${l.qty} ${esc(i.unit)}</td><td>${expTag(l)}</td></tr>`).join('')}</table>
${avail.length ? form('issue', 'Issue (given out, not coming back)', `<div class="row"><div><label>From</label>${lotSel(avail, i.unit)}</div><div><label>Quantity</label><input name="qty" required style="width:7em"></div><div><label>Given to (office / barangay / person)</label><input name="party" required></div><div><label>Authorized by</label><input name="authorized_by"></div></div><label>Purpose / incident</label><input name="notes" style="width:100%"><label>Recorded by</label>${who(req)}`) + form('borrow', 'Borrow (to be returned)', `<div class="row"><div><label>From</label>${lotSel(avail, i.unit)}</div><div><label>Quantity</label><input name="qty" required style="width:7em"></div><div><label>Borrowed by (office / person)</label><input name="borrower" required></div><div><label>Due back</label><input type="date" name="due_on"></div></div><label>Notes</label><input name="notes" style="width:100%"><label>Recorded by</label>${who(req)}`) : '<p class="warn">Nothing in stock to issue or borrow.</p>'}
${isStaff ? form('receive', 'Receive stock', `<div class="row"><div><label>Storage place</label><select name="location_id" required>${opts(locs.map(l => [l.id, l.name]))}</select></div><div><label>Quantity</label><input name="qty" required style="width:7em"></div><div><label>Expiry (if any)</label><input type="date" name="expiry"></div></div><label>Source / notes</label><input name="notes" style="width:100%"><label>Recorded by</label>${who(req)}`) +
  (ls.length ? form('adjust', 'Correct a count (after counting the stock)', `<div class="row"><div><label>Lot</label>${lotSel(ls, i.unit)}</div><div><label>Counted quantity</label><input name="counted" required style="width:7em"></div></div><label>Reason</label><input name="reason" required style="width:100%">`) : '') + `<form method="post" action="/supplies/items/${i.id}" class="card"><h2>Item details</h2>${itemForm(i)}<button>Save changes</button></form>` : ''}
<h2>History</h2><table><tr><th>When</th><th>What</th><th>Qty</th><th>Party</th><th>Notes</th><th>By</th></tr>${log.map(g => `<tr><td>${fmt(g.at.slice(0, 16))}</td><td>${esc(g.kind)}</td><td>${g.qty}</td><td>${esc(g.party)} ${g.authorized_by ? '(auth: ' + esc(g.authorized_by) + ')' : ''}</td><td>${esc(g.notes)}</td><td>${esc(g.pname || g.user)}</td></tr>`).join('')}</table>`));
});
router.post('/supplies/items/:id', staff, (req, res) => {
  const before = db.prepare('SELECT * FROM stock_items WHERE id=?').get(req.params.id);
  if (!before) return res.sendStatus(404);
  const { values, error } = itemValues(req.body); if (error) return bad(req, res, error);
  db.prepare('UPDATE stock_items SET name=?,category=?,unit=?,low_level=?,notes=? WHERE id=?').run(...values, req.params.id);
  audit(req, 'edit', 'stock-item', req.params.id, { before }); res.redirect('/supplies/items/' + req.params.id + '?ok=Saved');
});
const lotOf = (req, itemId) => db.prepare('SELECT * FROM stock_lots WHERE id=? AND item_id=?').get(req.body.lot_id, itemId);
router.post('/supplies/items/:id/receive', staff, (req, res) => {
  const b = req.body, q = num(b.qty), id = +req.params.id; if (isNaN(q)) return bad(req, res, 'Enter a quantity greater than zero.');
  if (!n('SELECT COUNT(*) n FROM stock_locations WHERE id=?', b.location_id)) return bad(req, res, 'Choose a storage place.');
  const ex = b.expiry || '', lot = db.prepare('SELECT * FROM stock_lots WHERE item_id=? AND location_id=? AND expiry=?').get(id, b.location_id, ex) || { id: db.prepare('INSERT INTO stock_lots(item_id,location_id,expiry) VALUES(?,?,?)').run(id, b.location_id, ex).lastInsertRowid };
  db.transaction(() => move(req, { item: id, lot: lot.id, kind: 'receive', qty: q, notes: b.notes, person: b.person_id }))(); res.redirect(`/supplies/items/${id}?ok=Received`);
});
router.post('/supplies/items/:id/issue', (req, res) => {
  const b = req.body, q = num(b.qty), id = +req.params.id, lot = lotOf(req, id); if (!lot || isNaN(q)) return bad(req, res, 'Choose where it comes from and enter a quantity.');
  if (q > lot.qty) return bad(req, res, `Only ${lot.qty} available in that lot.`); if (!b.party) return bad(req, res, 'Say who it is given to.');
  db.transaction(() => move(req, { item: id, lot: lot.id, kind: 'issue', qty: -q, party: b.party, auth: b.authorized_by, notes: b.notes, person: b.person_id }))(); res.redirect(`/supplies/items/${id}?ok=Issued`);
});
router.post('/supplies/items/:id/borrow', (req, res) => {
  const b = req.body, q = num(b.qty), id = +req.params.id, lot = lotOf(req, id); if (!lot || isNaN(q)) return bad(req, res, 'Choose where it comes from and enter a quantity.');
  if (q > lot.qty) return bad(req, res, `Only ${lot.qty} available in that lot.`); if (!b.borrower) return bad(req, res, 'Say who is borrowing.');
  db.transaction(() => {
    const loan = db.prepare('INSERT INTO stock_loans(item_id,lot_id,qty,borrower,borrowed_at,due_on,notes,recorded_by) VALUES(?,?,?,?,?,?,?,?)').run(id, lot.id, q, b.borrower, new Date().toISOString(), b.due_on || '', b.notes || '', b.person_id).lastInsertRowid;
    move(req, { item: id, lot: lot.id, kind: 'borrow', qty: -q, party: b.borrower, notes: b.notes, person: b.person_id, loan });
  })(); res.redirect(`/supplies/items/${id}?ok=Borrowing recorded`);
});
router.post('/supplies/items/:id/adjust', staff, (req, res) => {
  const b = req.body, id = +req.params.id, lot = lotOf(req, id), raw = String(b.counted ?? '').trim(), c = raw ? Number(raw) : NaN; if (!lot || !Number.isFinite(c) || c < 0 || !b.reason) return bad(req, res, 'Choose the lot, enter the counted quantity and a reason.');
  db.transaction(() => move(req, { item: id, lot: lot.id, kind: 'adjust', qty: r3(c - lot.qty), notes: b.reason }))(); res.redirect(`/supplies/items/${id}?ok=Count corrected`);
});
router.get('/supplies/loans', (req, res) => {
  const all = req.query.all, rows = db.prepare(`SELECT l.*,i.name,i.unit,p.name pname FROM stock_loans l JOIN stock_items i ON i.id=l.item_id LEFT JOIN personnel p ON p.id=l.recorded_by ${all ? '' : "WHERE l.status!='Returned'"} ORDER BY l.due_on='' , l.due_on, l.id DESC`).all();
  res.send(layout(req, 'Borrowed items', `<p><a class="btn" href="/supplies/loans${all ? '' : '?all=1'}">${all ? 'Show only items still out' : 'Show returned too'}</a></p><table><tr><th>Item</th><th>Borrower</th><th>Borrowed</th><th>Due</th><th>Qty out</th><th>Return</th></tr>${rows.map(l => { const out = r3(l.qty - l.returned_qty), late = l.status !== 'Returned' && l.due_on && l.due_on < today();
    return `<tr><td>${esc(l.name)}</td><td>${esc(l.borrower)}</td><td>${fmt(l.borrowed_at.slice(0, 10))}</td><td>${l.due_on || ''} ${late ? '<b class="bad">OVERDUE</b>' : ''}</td><td>${out} of ${l.qty} ${esc(l.unit)}</td><td>${l.status === 'Returned' ? 'Returned' : `<form method="post" action="/supplies/loans/${l.id}/return" class="row"><input name="qty" value="${out}" style="width:6em"><select name="person_id" required>${opts(people(req).map(p => [p.id, p.name]))}</select><input name="notes" placeholder="Condition / notes"><button>Return</button></form>`}</td></tr>`; }).join('')}</table>`));
});
router.post('/supplies/loans/:id/return', (req, res) => {
  const l = db.prepare('SELECT * FROM stock_loans WHERE id=?').get(req.params.id), q = num(req.body.qty); if (!l || l.status === 'Returned') return bad(req, res, 'This loan is already returned.');
  const out = r3(l.qty - l.returned_qty); if (isNaN(q) || q > out) return bad(req, res, `Return between 0 and ${out}.`);
  db.transaction(() => {
    const rq = r3(l.returned_qty + q); db.prepare('UPDATE stock_loans SET returned_qty=?,status=? WHERE id=?').run(rq, rq >= l.qty ? 'Returned' : 'Partial', l.id);
    move(req, { item: l.item_id, lot: l.lot_id, kind: 'return', qty: q, party: l.borrower, notes: req.body.notes, person: req.body.person_id, loan: l.id });
  })(); res.redirect('/supplies/loans?ok=Return recorded');
});
module.exports = router;
