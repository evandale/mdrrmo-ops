const Database = require('better-sqlite3');
const fs = require('fs');
const DIR = process.env.DATA_DIR || 'data';
fs.mkdirSync(DIR + '/uploads', { recursive: true });
const db = new Database(DIR + '/mdrrmo.db');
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
CREATE TABLE IF NOT EXISTS files(id INTEGER PRIMARY KEY, owner TEXT, owner_id INTEGER, name TEXT, path TEXT, uploaded_at TEXT, uploaded_by TEXT);
CREATE TABLE IF NOT EXISTS cctv_requests(id INTEGER PRIMARY KEY, received_at TEXT, requester TEXT, contact TEXT, blotter_no TEXT, incident_from TEXT, incident_to TEXT, cameras TEXT, status TEXT DEFAULT 'Received', viewed_on TEXT, copy_format TEXT, released_on TEXT, officer_name TEXT, dp_form INTEGER DEFAULT 0, copied_files TEXT, notes TEXT, handled_by INTEGER, team TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS activities(id INTEGER PRIMARY KEY, type TEXT, topic TEXT, date TEXT, venue TEXT, group_name TEXT, conducted_by TEXT, notes TEXT, team TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS attendees(id INTEGER PRIMARY KEY, activity_id INTEGER, name TEXT, agency TEXT, void INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS documents(id INTEGER PRIMARY KEY, category TEXT, ref_no TEXT, doc_date TEXT, title TEXT, office TEXT, notes TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS dtr_entries(person_id INTEGER, day TEXT, time_in TEXT, time_out TEXT, remarks TEXT, ot_in TEXT, ot_out TEXT, ot_hours TEXT, ot_remarks TEXT, updated_by TEXT, updated_at TEXT, PRIMARY KEY(person_id, day));
CREATE TABLE IF NOT EXISTS acc_reports(person_id INTEGER, ym TEXT, period TEXT, areas TEXT, ticks TEXT, other_text TEXT, rating TEXT, remarks TEXT, updated_by TEXT, updated_at TEXT, PRIMARY KEY(person_id,ym,period));
CREATE TABLE IF NOT EXISTS ipcr(id INTEGER PRIMARY KEY, person_id INTEGER, year INTEGER, half TEXT, ratee_date TEXT, comments TEXT, final_adj TEXT, updated_by TEXT, updated_at TEXT, UNIQUE(person_id,year,half));
CREATE TABLE IF NOT EXISTS ipcr_rows(id INTEGER PRIMARY KEY, ipcr_id INTEGER, ord INTEGER, section TEXT, mfo TEXT, target TEXT, actual TEXT, source TEXT, q TEXT, e TEXT, t TEXT, a TEXT, remarks TEXT, void INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS stock_items(id INTEGER PRIMARY KEY, name TEXT, category TEXT, unit TEXT, low_level REAL DEFAULT 0, active INTEGER DEFAULT 1, notes TEXT);
CREATE TABLE IF NOT EXISTS stock_locations(id INTEGER PRIMARY KEY, name TEXT, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS stock_lots(id INTEGER PRIMARY KEY, item_id INTEGER, location_id INTEGER, expiry TEXT DEFAULT '', qty REAL DEFAULT 0);
CREATE TABLE IF NOT EXISTS stock_loans(id INTEGER PRIMARY KEY, item_id INTEGER, lot_id INTEGER, qty REAL, returned_qty REAL DEFAULT 0, borrower TEXT, borrowed_at TEXT, due_on TEXT DEFAULT '', status TEXT DEFAULT 'Open', notes TEXT, recorded_by INTEGER);
CREATE TABLE IF NOT EXISTS stock_log(id INTEGER PRIMARY KEY, at TEXT, item_id INTEGER, lot_id INTEGER, kind TEXT, qty REAL, party TEXT, authorized_by TEXT, notes TEXT, person_id INTEGER, user TEXT, loan_id INTEGER);
CREATE TABLE IF NOT EXISTS evac_centers(id INTEGER PRIMARY KEY, name TEXT, kind TEXT, barangay TEXT, address TEXT, capacity INTEGER, contact_name TEXT, contact_number TEXT, facilities TEXT, mou_date TEXT, mou_valid_until TEXT, lat REAL, lng REAL, verified_on TEXT, status TEXT DEFAULT 'Not activated', notes TEXT, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS evac_status_log(id INTEGER PRIMARY KEY, center_id INTEGER, at TEXT, status TEXT, note TEXT, person_id INTEGER, user TEXT);
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, at TEXT, user TEXT, action TEXT, entity TEXT, ref TEXT, detail TEXT);
`);
db.exec(`
CREATE TABLE IF NOT EXISTS map_pins(id INTEGER PRIMARY KEY, label TEXT, category TEXT, lat REAL, lng REAL, notes TEXT, void INTEGER DEFAULT 0, created_at TEXT);
CREATE TABLE IF NOT EXISTS map_scenarios(id INTEGER PRIMARY KEY, name TEXT, hazard TEXT, notes TEXT, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS map_points(id INTEGER PRIMARY KEY, scenario_id INTEGER, lat REAL, lng REAL, weight REAL DEFAULT 5, label TEXT, void INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS map_layers(id INTEGER PRIMARY KEY, name TEXT, color TEXT, path TEXT, uploaded_at TEXT, active INTEGER DEFAULT 1);
`);
// Older databases: incidents gain an optional map position.
if (!db.prepare('PRAGMA table_info(incidents)').all().some(c => c.name === 'lat')) db.exec('ALTER TABLE incidents ADD COLUMN lat REAL; ALTER TABLE incidents ADD COLUMN lng REAL;');
db.exec('CREATE TABLE IF NOT EXISTS team_anchors(week_start TEXT PRIMARY KEY, morning_team TEXT)');
db.exec('CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT)');
// Monitoring order is saved once per team with a start date; each later date follows the latest order saved on or before it.
db.exec('CREATE TABLE IF NOT EXISTS order_versions(team TEXT, effective TEXT, seq TEXT, set_by INTEGER, at TEXT, user TEXT, PRIMARY KEY(team, effective))');
db.exec('CREATE TABLE IF NOT EXISTS roster_log(id INTEGER PRIMARY KEY, at TEXT, team TEXT, day TEXT, shift TEXT, kind TEXT, person_id INTEGER, old TEXT, new TEXT, by_person INTEGER, user TEXT)');
// Older databases: personnel gain designated days off and an assignment (CCTV monitor or driver only).
const pcols = db.prepare('PRAGMA table_info(personnel)').all().map(c => c.name);
if (!pcols.includes('days_off')) db.exec("ALTER TABLE personnel ADD COLUMN days_off TEXT DEFAULT ''");
if (!pcols.includes('is_leader')) db.exec('ALTER TABLE personnel ADD COLUMN is_leader INTEGER DEFAULT 0');
if (!pcols.includes('duty')) db.exec("ALTER TABLE personnel ADD COLUMN duty TEXT DEFAULT 'monitor'");
// Nothing is ever deleted: changes are logged here with the previous values.
const audit = (req, action, entity, ref, detail) =>
  db.prepare('INSERT INTO audit(at,user,action,entity,ref,detail) VALUES(?,?,?,?,?,?)')
    .run(new Date().toISOString(), req.user ? req.user.username : '-', action, entity, String(ref ?? ''), JSON.stringify(detail ?? ''));
const people = req => req.user.team
  ? db.prepare('SELECT id,name FROM personnel WHERE active=1 AND team=? ORDER BY name').all(req.user.team)
  : db.prepare('SELECT id,name FROM personnel WHERE active=1 ORDER BY name').all();
module.exports = { db, audit, people, DIR };
