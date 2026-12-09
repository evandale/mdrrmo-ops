# MDRRMO Kauswagan Operations System: Handoff

Last updated: 2026-12-09. Read this first, then `README.md` (setup) and `CHECKLIST.md` (go-live checks).

## 1. What this is

A web app for the Municipal Disaster Risk Reduction and Management Office (MDRRMO) of LGU Kauswagan, Lanao del Norte. It replaces the office's handwritten logbooks and paper forms. It runs **only on the office's local network** (no internet needed once built) on the office server: Windows Server, VirtualBox, an Ubuntu VM, Docker. Three office PCs use it through a browser. An existing app on the same server already uses port 8000, so this one uses **port 8080**.

- **Owner and maintainer:** Evan, assistant to the head of the office.
- **Users:** two shift teams (A and B, about 6 people each, headcount changes), the admin/records staff, and the office head. Many team members are not comfortable with computers, so simple screens matter more than features.
- **Status:** Versions 1, 2 and 3 are built, plus the UI pass and the first round of Evan's recommendations (Roster and Monitoring). **Nothing has been installed on the office server or piloted with staff yet.** It has been run and tested only in a development sandbox.

## 2. Quick start

```
docker compose up -d --build     # then open http://<vm-ip>:8080
```
- First run creates four logins, all with PIN **1234**: `team-a`, `team-b` (one shared login per team), `admin`, `head`. Change every PIN under "Change PIN".
- Data (SQLite database + uploads + optional base map) lives in `./data`. Back this folder up nightly and try a restore. It is the only state.
- Environment: `PORT` (8080), `TZ` (Asia/Manila; entries use the server clock, so keep it correct), `DATA_DIR` (default `data`), `ROSTER_LOCK_DAYS` (only the default before admin sets the number; used by tests).
- Without Docker: `npm install && npm start` (Node 22).
- Tests: `npm test` (38 tests, about 20 seconds, temporary databases only).
- Offline base map for Maps (optional): see README ("Offline base map").
- The Docker build needs internet once (npm install). Running does not.

## 3. How the project was run (keep doing this)

Evan asked for **questions first, a confirmed summary, then a build**. Nothing official was invented. Patterns to keep:
1. Ask short, grouped questions; mark unknowns as open items.
2. Use the office's real forms and wording. Do **not** replace an official format without asking.
3. Say what was assumed. Keep a list of items awaiting confirmation (section 9).
4. Every build ships with automated tests, and screens are checked in a real browser (Playwright/Chromium) at 1366x768.
5. Evan sends recommendations area by area. Round 1 (Roster and Monitoring) is done.

## 4. Architecture

Plain Node 22 + Express 4 + SQLite (`better-sqlite3`). Server-rendered HTML built with template strings; no front-end framework or build step. Browser libraries (Leaflet, leaflet.heat, protomaps-leaflet) are installed by npm and served from `node_modules` so the app works offline.

```
app.js            Express app: static files, login, Today (home) page, mounts all routes. server.js only listens.
db.js             Schema (CREATE IF NOT EXISTS) + small migrations (ALTER if column missing) + audit() + people()
auth.js           Login/PIN, in-memory sessions (20 min idle), need(...roles) guard
ui.js             layout() (sidebar menu in MENU), CSS (served at /s.css), esc(), opts(), helpers, INCIDENT_TYPES, DUTIES
config.js         Printed signatories/titles, rating scale, warning windows
routes/           roster, logs (logbook + roll call + stakeholders), incidents, cctv, activities (trainings), documents,
                  files (generic uploads), dtr, performance (accomplishment + IPCR), supplies, evacuation, maps, reports
public/app.js     Browser helpers on every page (see 4.2)    public/map.js   Map page script
tests/            One file per area; each starts its own server with a temporary DATA_DIR
```

### 4.1 Conventions
- **Nothing is ever deleted.** Records are hidden/deactivated (`void`, `active`) or superseded. Every edit calls `audit(req, action, entity, ref, {before})` with the old values. Roster changes also go to `roster_log` (readable by users); stock moves go to `stock_log`; evacuation status to `evac_status_log`.
- **Escape everything** with `esc()`. Tests check HTML-escaping.
- **Flash messages** come from `?ok=...` on the redirect. Errors return 400 with `layout(...)`.
- **Permissions** are checked on the server with `need('admin','head')`; the UI also hides things, but never relies on that.
- **Team logins are shared**, so entries record a person: selects named `person_id`, `by`, `prepared_by`, `operator_id` or `handled_by` get a blank first choice ("Choose your name") and `public/app.js` remembers the last person chosen on that PC. Use one of those names for any new "who did this" select.
- Dates: `YYYY-MM-DD`; date-times `YYYY-MM-DDTHH:MM` in server local time. A shift belongs to the **date it starts**.
- Uploads go to `data/uploads` via the `files` table (`owner`, `owner_id`). Allowed uploaders per owner are in `routes/files.js`.

### 4.2 `public/app.js` behaviours (all pages)
Idle logout after 15 minutes; flash messages fade; "Choose your name" memory (above); a **Now** button beside every date-time box in a form; submit buttons disable after one click (stops double saves); leaving a form with more than three fields while it has unsaved typing shows the browser warning; empty tables say "Nothing here yet."; menu button on small screens.

## 5. Roles

| Login | Can do |
|---|---|
| `team-a`, `team-b` (role `team`) | Their own team only: roster attendance and order, logbook, roll call, incidents (draft and edit, no review), CCTV requests, trainings, DTR/Form 1/IPCR text for their own team's people, supply issue/borrow/return, evacuation status, place incidents on the map, view documents and maps. |
| `admin` | Everything except giving ratings. Personnel, stakeholders, documents upload, evacuation details and MOU scans, supplies (items, places, receive, count corrections), map pins/scenarios/layers, switch the morning team, set the roster lock days, review incidents. |
| `head` | Same as admin, and the **only** login that enters ratings (accomplishment 1-5, IPCR Q/E/T/A and final adjectival). |

Known weakness: any member at a team PC can act as that team (the named person is only a record, not a login).

## 6. Modules

### 6.1 Roster and monitoring (`routes/roster.js`), the most developed area
**Schedule (confirmed by Evan):**
- One team is the **morning team** for a whole week (Monday to Sunday). The morning team works the **day shift (8am-8pm) Monday to Saturday** and the **24-hour duty on Sunday (8am to 8am Monday)**. The other team works the **night shift (8pm-8am)** Monday to Saturday.
- The teams **switch every Monday**. Team A is the morning team for the week the app was first opened; admin/head can switch it (`team_anchors` table; later weeks follow by alternation).
- Code: `morningTeam(d)`, `duty(d)`, `currentDuty()`. 3am Monday still belongs to Sunday's 24-hour duty.

**People:** each has a team, type (regular/job order), role, an **assignment** (`monitor` or `driver`: drivers are never in the CCTV order or time slots), up to **two designated days off** (stay until changed; applied to the date the shift starts), and an `is_leader` flag. Personnel page (admin/head) edits these.

**Monitoring order (effective-dated, as Evan specified on 2026-12-09):** the order is saved **once per team with a start date** (table `order_versions`). The start date is the date being viewed when the team leader or admin saves it. For any date the system uses the **latest order saved on or before that date** and moves it **one step per calendar day** (the last name goes to the top): saved A B C D E F on 12/5 gives F A B C D E on 12/6, 12/7 = E F A B C D. An order saved later never changes earlier dates, and it works even if no roster was saved in between. People added after the order was saved go to the end of it; people no longer active or driver-only are skipped. Evan's worked example (order saved 11/29 gives D E F A B C on 12/2; a new order on 12/5 gives C A D E F B on 12/6) is a test in `tests/orderversions.test.js`. Code: `versionFor()`, `resolveOrder()`, `plan()`, `POST /roster/order`. Before any order exists for a team, the older proposal is used (the previous roster's cycle with the last person moved to the front). Absent/off people stay in the order but are skipped for monitoring. The 12 or 24 hours are split equally among monitors present.

**Page (four tabs per roster):**
1. *Attendance*: status of each member (Present, Day off, On leave, Absent) and the handover note. Needs "Recorded by".
2. *Monitoring order*: set by the **team leader** or admin (move with up/down; "Set by" lists the team's leaders, or any member if none is marked; admin may save without naming a member). Shows the order in effect, the saved-on date and an order history. Live time slots on the right. The Attendance tab only shows the order, read-only.
3. *Change log*: every change (created, status, note, and orders that start on that date), with person and login. `/roster/log` shows all rosters.
4. *Month attendance*: printable P/O/L/A grid with totals, built from saved rosters. This is the attendance record.

**Locking:** a roster (and the start date of an order) cannot be changed more than N days after its date (default **7**; admin/head sets N at the bottom of the Roster page; `0` = never lock). Locked rosters are read-only for everyone. Corrections need the setting raised first (that is logged).

Saving: `POST /roster/attendance` changes only statuses and note; `POST /roster/order` only the order; `POST /roster` is the older combined save (still used by tests). All go through `applyRoster()`.

### 6.2 Other modules (short)
- **Roll call** (`logs.js`): ~50 stakeholders, every one must be marked Answered or No answer (server refuses otherwise); follow-up only for No answer; a draft is kept in the browser for 3 hours; a red banner appears on every page when 2 hours have passed.
- **Logbook** (`logs.js`): types general/cctv/radio; optional **duty tag** (the `DUTIES` list order in `ui.js` is used by Form 1 evidence, so do not reorder it).
- **Incidents** (`incidents.js`): types list in `ui.js`; "initial information" separate from head's "findings"; status Open/Referred/Closed (review: admin/head); contacts called; photos; response time (call received to responders arrived); printable report in the office's sample style; optional map position.
- **CCTV requests** (`cctv.js`): police blotter number required to view or release; releasing a copy also needs the officer's name, data-privacy form signed = Yes, and format (.dav/.mp4). Footage is overwritten after about **30 days** (`RETENTION_DAYS`), so open requests show a deadline and the home page warns 7 days before.
- **Trainings** (`activities.js`): types match the IPCR groups; attendees pasted as "Name, Agency"; "remove" only hides; prints the BFA-FST attendance sheet (31 rows minimum).
- **Documents** (`documents.js`): scanned memos, ordinances, office orders, maps; each upload is a new version; search covers typed details only (no OCR).
- **DTR** (`dtr.js`): Civil Service Form 48 printed as a **replica** (two copies side by side; regular staff also get the overtime record page). Job orders use 1st-15th or 16th-end; regular staff the whole month. Time in goes under AM ARRIVAL, time out under PM DEPARTURE, "-" between. Weekend entries show a warning (weekend or 24-hour days go to the overtime record). Times are typed in from the signed sheets.
- **Accomplishment report, Form No. 1** (`performance.js`): job orders only; ticks and remarks are suggested from roster hours (drivers count as 0), roll calls, incidents prepared and duty tags; people edit; head rates.
- **IPCR** (`performance.js`): starts from the sample rows in the office's IPCR (edit targets per person), later periods copy the person's last targets; "System count" per row; head enters Q/E/T/A; final average = mean of row averages.
- **Supplies** (`supplies.js`): lots by storage place and expiry; issue, borrow, return (partial allowed), count correction with reason; low-stock and expiry alerts; stock CSV.
- **Evacuation centers** (`evacuation.js`): capacity/contacts may be blank until gathered; MOU dates with warning (60 days); last-verified date; status with history; quick-add by pasted lines.
- **Maps** (`maps.js`, `public/map.js`): pins (evacuation centers, incidents, other pins), heatmaps from **scenarios** (weighted points 1-10, typed or clicked) or from incident records, GeoJSON overlay layers, optional offline base map `data/basemap.pmtiles` (Protomaps extract). The map still works without it.
- **Reports** (`reports.js`): counts for incidents (with within-10-minutes), roll calls, activities, CCTV requests, duty tags; incidents CSV.
- **Today** (`app.js`): needs-attention list, roll call due time, who is on duty now, open incidents, latest logbook entries.

## 7. Data

SQLite file `data/mdrrmo.db`. Tables are created at start; new columns are added by checks in `db.js` (so an old database upgrades itself). Full list in Appendix B.

## 8. Decisions made on Evan's behalf, with reasons
- **DTR is a printed replica, not a filled Excel copy.** The office's Excel sheets build the day list with dynamic-array formulas that an automated edit could break silently, and that could not be checked in Excel here.
- **Rosters are never deleted**, and old ones lock after 7 days so the attendance record can be trusted.
- **Individual logins were not built** (Evan chose one login per team because some members are not computer-literate); the person is recorded by name instead.
- **Plain, server-rendered pages** so one front-end developer can maintain it without a build chain.

## 9. Open items awaiting Evan or the office (nothing here is decided)
1. **IPCR rating scale** for averages (`config.js` `scale`; proposed 4.5/3.5/2.5/1.5). The head can pick the adjectival rating by hand.
2. **Signatory titles:** the IPCR prints "Head of Office" and the DTR/Form 1 print "Municipal Mayor" for the same person, as on the templates. Confirm which belongs where (`config.js`).
3. **DTR printing:** 12-hour times with AM/PM, A4 portrait, and "REMARKS" as the overtime column title: compare with the originals.
4. **Wording lists** that are proposals: evacuation statuses (Not activated, Ready, Open, Full, Not usable), hazard types, map pin categories, incident types, activity types, accomplishment indicators.
5. **Designated day off** applies to the date a shift starts (so a Monday-night shift uses the Monday day off).
6. **Rotation counts calendar days**, including days a team is not on duty (this matches Evan's example). Confirm that is wanted for the team that is off on Sunday.
7. **Leader control:** the order is "set by" a marked team leader (admin can also save an order, recorded under the admin login), but with shared logins this is a record, not a lock. Option: a separate leader PIN per team.
8. **Supplies "authorized by"** is optional free text; the office has not said who must approve issues.
9. **Admin unlock** of locked rosters (with a reason) was discussed as an option; for now the only way is to raise the lock days.
10. **Privacy and records rules** to confirm with the data privacy officer / legal office: storing incident details and blotter photos, who may see them, retention of CCTV request papers, how long to keep records.
11. **CCTV overwrite period:** "about 30 days"; confirm per recorder.
12. **GIS files:** Evan will re-extract the hazard maps; only GeoJSON can be overlaid (shapefiles need exporting, for example with QGIS). Check the offline map box covers all barangays.

## 10. Known limits and risks
- Not yet deployed or piloted; the Docker image has not been built in the sandbox. Use `CHECKLIST.md`.
- Sessions are in memory (a restart logs everyone out); no HTTPS (LAN only); default PINs until changed; no brute-force limit on PIN tries.
- One SQLite file: back it up. A VM snapshot on the same machine is not a backup.
- Entries use the server clock; if the VM clock drifts, shift boundaries and times are wrong.
- Search does not read inside scanned files; no OCR.
- Browser-tested only in Chromium at 1366x768; phones and other screens were not checked.
- The navigation has about 17 links; Evan may want it simplified.

## 11. Testing
`npm test` runs `tests/*.test.js` with Node's built-in runner. Each file starts the app on a random port with a temporary `DATA_DIR` and uses `fetch`. Older tests set `ROSTER_LOCK_DAYS=0` so they can save rosters with past dates; the lock tests set the number explicitly. Covered: login and permissions, escaping, audit trails, every module's rules, print views, uploads, maps data, roster schedule, days off, drivers, change log, locking. **Not covered:** the real server and network, printing on the office's printers and paper, real data, usability with staff. Browser scripts used during development (Playwright) are not in the repo.

## 12. Backlog
**From Evan:** he will send recommendations area by area; Roster and Monitoring is done. Areas still to review with him: roll call, logbook, incidents, CCTV requests, DTR, accomplishment/IPCR, supplies, evacuation centers, maps, reports, navigation.
**Ideas raised but not built:** fill the office's Excel DTR copy directly; leader PINs; admin unlock with reason; continue-rotation option; OPCR (the office also prepares it, no template was provided); overtime approval status (the head signs on paper today, so none was built).

## 13. Office documents used (not in the repo; they contain staff names)
IPCR (Jan-Jun 2026), BFA-FST attendance sheet, DTR job order and regular (Excel), Accomplishment Report Form No. 1 for job orders. Their wording is reflected in `config.js`, `routes/dtr.js`, `routes/performance.js` and `routes/activities.js`. Ask Evan for the originals when changing a printed form.

## 14. If a new Claude session continues this
1. Give it the project zip and this file. Ask it to run `npm install && npm test` first.
2. Tell it the method in section 3 and the conventions in 4.1 (nothing deleted, audit with old values, escape output, tests with every change, check pages in a browser).
3. Never change an official format or invent an office rule: list it in section 9 and ask.

## 15. Glossary
MDRRMO: Municipal Disaster Risk Reduction and Management Office. LGU: local government unit. DTR: daily time record (CS Form 48). IPCR / OPCR: individual / office performance commitment and review. BFP: Bureau of Fire Protection. PNP: Philippine National Police. MOU: memorandum of understanding (with schools and other facilities used as evacuation centers). Police blotter: police record the office requires before CCTV footage is viewed or copied. Data privacy form: signed by a police officer before a footage copy is released. Job order: contract (non-plantilla) staff, who use half-month DTRs. Net / roll call: the two-hourly radio check with stakeholders.

## Appendix A: Routes

```
GET /
GET /accomplishment
POST /accomplishment
GET /accomplishment/print
GET /activities
POST /activities
GET /activities/:id
POST /activities/:id
POST /activities/:id/attendees
GET /activities/:id/print
POST /activities/:id/void/:aid
GET /activities/new
POST /attach/:owner/:id
GET /basemap.pmtiles
GET /cctv
POST /cctv
GET /cctv/:id
POST /cctv/:id
GET /cctv/new
GET /documents
POST /documents
GET /documents/:id
POST /documents/:id
GET /documents/new
GET /dtr
POST /dtr
GET /dtr/print
GET /evacuation
POST /evacuation
GET /evacuation.csv
GET /evacuation/:id
POST /evacuation/:id
POST /evacuation/:id/status
POST /evacuation/bulk
GET /evacuation/new
GET /f/:id
GET /files/:id
GET /incidents
POST /incidents
GET /incidents/:id
POST /incidents/:id/contact
POST /incidents/:id/edit
POST /incidents/:id/file
GET /incidents/:id/print
POST /incidents/:id/review
GET /incidents/new
GET /ipcr
GET /ipcr/:id
POST /ipcr/:id
GET /ipcr/:id/print
POST /ipcr/:id/row
POST /ipcr/new
GET /login
POST /login
GET /logout
GET /logs
POST /logs
GET /maps
GET /maps/data.json
GET /maps/layers
POST /maps/layers
GET /maps/layers/:id.geojson
POST /maps/layers/:id/geojson
GET /maps/pins
POST /maps/pins/:id/void
POST /maps/place
POST /maps/points/:id/void
GET /maps/scenarios
POST /maps/scenarios
GET /maps/scenarios/:id
POST /maps/scenarios/:id
POST /maps/scenarios/:id/points
GET /people
POST /people
POST /people/:id
GET /pin
POST /pin
GET /reports
GET /reports/incidents.csv
GET /rollcall
POST /rollcall
GET /roster
POST /roster
POST /roster/attendance
GET /roster/log
POST /roster/morning
POST /roster/order
POST /roster/settings
GET /s.css
GET /stakeholders
POST /stakeholders
POST /stakeholders/:id
GET /supplies
GET /supplies.csv
GET /supplies/items/:id
POST /supplies/items/:id
POST /supplies/items/:id/adjust
POST /supplies/items/:id/borrow
POST /supplies/items/:id/issue
POST /supplies/items/:id/receive
GET /supplies/loans
POST /supplies/loans/:id/return
GET /supplies/locations
POST /supplies/locations
POST /supplies/locations/:id
GET /supplies/new
POST /supplies/new
```

## Appendix B: Tables

```
acc_reports: person_id, ym, period, areas, ticks, other_text, rating, remarks, updated_by, updated_at
activities: id, type, topic, date, venue, group_name, conducted_by, notes, team, created_at
attendees: id, activity_id, name, agency, void
audit: id, at, user, action, entity, ref, detail
cctv_requests: id, received_at, requester, contact, blotter_no, incident_from, incident_to, cameras, status, viewed_on, copy_format, released_on, officer_name, dp_form, copied_files, notes, handled_by, team, created_at
documents: id, category, ref_no, doc_date, title, office, notes, created_at
dtr_entries: person_id, day, time_in, time_out, remarks, ot_in, ot_out, ot_hours, ot_remarks, updated_by, updated_at
evac_centers: id, name, kind, barangay, address, capacity, contact_name, contact_number, facilities, mou_date, mou_valid_until, lat, lng, verified_on, status, notes, active
evac_status_log: id, center_id, at, status, note, person_id, user
files: id, owner, owner_id, name, path, uploaded_at, uploaded_by
handover: team, day, shift, note, by_person
inc_contacts: id, incident_id, who, at, outcome
inc_files: id, incident_id, name, path, uploaded_at
incidents: id, type, called_at, arrived_at, location, parties, injury, info, findings, status, prepared_by, team, reviewed_by, reviewed_at, created_at, lat, lng
ipcr: id, person_id, year, half, ratee_date, comments, final_adj, updated_by, updated_at
ipcr_rows: id, ipcr_id, ord, section, mfo, target, actual, source, q, e, t, a, remarks, void
logs: id, type, at, location, duty, notes, person_id, team, created_by, created_at
map_layers: id, name, color, path, uploaded_at, active
map_pins: id, label, category, lat, lng, notes, void, created_at
map_points: id, scenario_id, lat, lng, weight, label, void
map_scenarios: id, name, hazard, notes, active
order_versions: team, effective, seq, set_by, at, user
personnel: id, name, team, emp_type, role, active, days_off, is_leader, duty
rc_results: rollcall_id, stakeholder_id, status, note
rollcalls: id, at, team, operator_id, created_by
roster: team, day, shift, person_id, status, ord
roster_log: id, at, team, day, shift, kind, person_id, old, new, by_person, user
settings: key, value
stakeholders: id, name, agency, active
stock_items: id, name, category, unit, low_level, active, notes
stock_loans: id, item_id, lot_id, qty, returned_qty, borrower, borrowed_at, due_on, status, notes, recorded_by
stock_locations: id, name, active
stock_log: id, at, item_id, lot_id, kind, qty, party, authorized_by, notes, person_id, user, loan_id
stock_lots: id, item_id, location_id, expiry, qty
team_anchors: week_start, morning_team
users: id, username, role, team, salt, hash
```
