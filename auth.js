const crypto = require('crypto');
const router = require('express').Router();
const { db, audit } = require('./db');
const { layout, esc, opts } = require('./ui');
const sessions = new Map();
const IDLE = 20 * 60000;
const hash = (pin, salt) => crypto.scryptSync(String(pin), salt, 32).toString('hex');
const setPin = (username, pin) => { const salt = crypto.randomBytes(8).toString('hex'); db.prepare('UPDATE users SET salt=?,hash=? WHERE username=?').run(salt, hash(pin, salt), username); };
const check = (u, pin) => u && crypto.timingSafeEqual(Buffer.from(hash(pin, u.salt)), Buffer.from(u.hash));
function seed() { // first run only: one login per team, plus admin and head. Default PIN 1234 - change it!
  if (db.prepare('SELECT COUNT(*) c FROM users').get().c) return;
  const ins = db.prepare('INSERT INTO users(username,role,team) VALUES(?,?,?)');
  for (const [u, r, t] of [['team-a', 'team', 'A'], ['team-b', 'team', 'B'], ['admin', 'admin', null], ['head', 'head', null]]) { ins.run(u, r, t); setPin(u, '1234'); }
}
const mw = (req, res, next) => {
  const m = /sid=(\w+)/.exec(req.headers.cookie || ''), s = m && sessions.get(m[1]);
  if (s && Date.now() - s.seen > IDLE) { sessions.delete(m[1]); req.user = null; } else { if (s) s.seen = Date.now(); req.user = s || null; }
  next();
};
const need = (...roles) => (req, res, next) => {
  if (!req.user) return res.redirect('/login');
  if (roles.length && !roles.includes(req.user.role)) return res.status(403).send(layout(req, 'Not allowed', '<p>This account cannot do that.</p>'));
  next();
};
router.get('/login', (req, res) => {
  const users = db.prepare('SELECT username FROM users ORDER BY id').all().map(u => u.username);
  res.send(layout(req, 'Login', `${req.query.bad ? '<p class="bad">Wrong PIN.</p>' : ''}<form method="post" class="card"><label>Account</label><select name="username">${opts(users)}</select><label>PIN</label><input name="pin" type="password" inputmode="numeric" required autofocus><br><button>Login</button></form>`));
});
router.post('/login', (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE username=?').get(req.body.username);
  if (!check(u, req.body.pin)) return res.redirect('/login?bad=1');
  const sid = crypto.randomBytes(16).toString('hex');
  sessions.set(sid, { username: u.username, role: u.role, team: u.team, seen: Date.now() });
  res.setHeader('Set-Cookie', `sid=${sid}; HttpOnly; SameSite=Lax; Path=/`);
  req.user = sessions.get(sid); audit(req, 'login', 'user', u.username);
  res.redirect('/');
});
router.get('/logout', (req, res) => { res.setHeader('Set-Cookie', 'sid=; Max-Age=0; Path=/'); res.redirect('/login'); });
router.get('/pin', need(), (req, res) => res.send(layout(req, 'Change PIN', `${req.query.msg ? `<p>${esc(req.query.msg)}</p>` : ''}<form method="post" class="card"><label>Current PIN</label><input name="old" type="password" required><label>New PIN (4+ digits)</label><input name="pin" type="password" minlength="4" required><br><button>Save</button></form>`)));
router.post('/pin', need(), (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE username=?').get(req.user.username);
  if (!check(u, req.body.old)) return res.redirect('/pin?msg=Current PIN is wrong');
  setPin(u.username, req.body.pin); audit(req, 'change-pin', 'user', u.username);
  res.redirect('/pin?msg=PIN changed');
});
module.exports = { router, mw, need, seed, sessions };
