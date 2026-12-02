const Database = require('better-sqlite3');
const fs = require('fs');
fs.mkdirSync('data/uploads', { recursive: true });
const db = new Database('data/mdrrmo.db');
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, username TEXT UNIQUE, role TEXT, team TEXT, salt TEXT, hash TEXT);
CREATE TABLE IF NOT EXISTS personnel(id INTEGER PRIMARY KEY, name TEXT, team TEXT, emp_type TEXT, role TEXT, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS roster(team TEXT, day TEXT, shift TEXT, person_id INTEGER, status TEXT, ord INTEGER, PRIMARY KEY(team,day,shift,person_id));
CREATE TABLE IF NOT EXISTS handover(team TEXT, day TEXT, shift TEXT, note TEXT, by_person INTEGER, PRIMARY KEY(team,day,shift));
CREATE TABLE IF NOT EXISTS logs(id INTEGER PRIMARY KEY, type TEXT, at TEXT, location TEXT, duty TEXT, notes TEXT, person_id INTEGER, team TEXT, created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS stakeholders(id INTEGER PRIMARY KEY, name TEXT, agency TEXT, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS rollcalls(id INTEGER PRIMARY KEY, at TEXT, team TEXT, operator_id INTEGER, created_by TEXT);
CREATE TABLE IF NOT EXISTS rc_results(rollcall_id INTEGER, stakeholder_id INTEGER, status TEXT, note TEXT);
CREATE TABLE IF NOT EXISTS incidents(id INTEGER PRIMARY KEY, type TEXT, called_at TEXT, arrived_at TEXT, location TEXT, parties TEXT, injury TEXT, info TEXT, findings TEXT, status TEXT DEFAULT 'Open', prepared_by INTEGER, team TEXT, reviewed_by TEXT, reviewed_at TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS inc_contacts(id INTEGER PRIMARY KEY, incident_id INTEGER, who TEXT, at TEXT, outcome TEXT);
CREATE TABLE IF NOT EXISTS inc_files(id INTEGER PRIMARY KEY, incident_id INTEGER, name TEXT, path TEXT, uploaded_at TEXT);
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, at TEXT, user TEXT, action TEXT, entity TEXT, ref TEXT, detail TEXT);
`);
// Nothing is ever deleted: changes are logged here with the previous values.
const audit = (req, action, entity, ref, detail) =>
  db.prepare('INSERT INTO audit(at,user,action,entity,ref,detail) VALUES(?,?,?,?,?,?)')
    .run(new Date().toISOString(), req.user ? req.user.username : '-', action, entity, String(ref ?? ''), JSON.stringify(detail ?? ''));
const people = req => req.user.team
  ? db.prepare('SELECT id,name FROM personnel WHERE active=1 AND team=? ORDER BY name').all(req.user.team)
  : db.prepare('SELECT id,name FROM personnel WHERE active=1 ORDER BY name').all();
module.exports = { db, audit, people };
