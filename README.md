# MDRRMO Kauswagan Operations System (v1 prototype)
Local-network only. No internet needed to run (internet only for the first `docker compose build`).

## Run (Ubuntu VM)
    docker compose up -d --build
Open `http://<vm-ip>:8080` from the office PCs. Check port 8080 is free (the tracker uses 8000) and that the VM network lets the PCs reach it.

## First steps
1. Log in as `admin`, PIN `1234`. **Change every PIN** (Change PIN): accounts are `team-a`, `team-b`, `admin`, `head`.
2. Personnel: add each member (team, regular or job order, role). Stakeholders: add the roll call list.
3. Roster: team leader saves the shift roster. Everyone records "Recorded by" so entries show a name even on a shared team login.

## Backup
All data is in `./data` (database + uploads). Copy it nightly to another drive, and test a restore.
Records are never deleted; edits are kept in the `audit` table.

## Layout
`db.js` schema/audit · `auth.js` login/roles · `ui.js` layout/helpers · `routes/` roster, logs+roll call, incidents, reports.
Not in v1: CCTV request log, trainings, scanned documents, supplies, evacuation centers, maps, DTR/IPCR/OPCR output.

## Tests
`npm install && npm test` runs the automated checks (temporary database, nothing touches ./data).
See CHECKLIST.md for the server and pilot checks.

## Version 2 added
CCTV request log (30-day overwrite warnings), trainings/activities with printable attendance sheet, scanned official documents with versions and search. Add the new checks in CHECKLIST.md: print one attendance sheet and compare with the office template; upload one scan of each document type.

## DTR (version 3, first part)
`/dtr`: type times from the signed sheet, print Civil Service Form No. 48 (two copies) and, for regular staff, the overtime record. Signatories are in `config.js`. Job orders use 1st-15th / 16th-end. Print on A4 portrait; change the paper size in the print dialog if you use long bond.

## Accomplishment report and IPCR (version 3)
`/accomplishment` (job order Form No. 1) and `/ipcr`: the system suggests ticks, remarks and counts from the records; people edit; only the head (head login) rates. Rating scale and signatory titles are in `config.js` and need confirming.

## Supplies (version 3)
`/supplies`: items by category, storage places, lots with expiry, issue / borrow / return, low-stock and expiry alerts on the home page, and a stock-list CSV. Every movement is kept in the history; nothing is deleted. Expiry warning days are in `config.js`.

## Evacuation centers (version 3)
`/evacuation`: list with kind, barangay, capacity (blank until gathered), contact, facilities, MOU dates (with expiry warning), last-verified date, status with history. Team logins update status; admin/head edit details and attach MOU scans. Status wording is proposed; edit `STATUS` in `routes/evacuation.js` if needed.

## Maps (version 3)
`/maps`: pins (evacuation centers, incidents, other pins), heatmaps drawn from scenarios you enter (weighted points), and GeoJSON overlay layers. Everything runs without internet; Leaflet and the other libraries are installed by `npm install` / the Docker build.

### Offline base map (optional but recommended)
Without it the map shows your pins on a plain background. To add streets and places:
1. On a computer with internet, install the `pmtiles` command-line tool (https://github.com/protomaps/go-pmtiles/releases).
2. Cut a small area out of the Protomaps OpenStreetMap build (pick a recent build date from https://maps.protomaps.com/builds/ ):
   `pmtiles extract https://build.protomaps.com/YYYYMMDD.pmtiles basemap.pmtiles --bbox=123.95,7.95,124.25,8.30 --maxzoom=15`
   The bounding box (west, south, east, north) is a rough box around Kauswagan: check it covers all 13 barangays. Add `--dry-run` first to see the size.
3. Copy `basemap.pmtiles` into the server's `data/` folder. Reload the Maps page; no restart is needed.
Map data is from OpenStreetMap contributors (credit is shown under the map). Update the file every year or two.

## Roster and team schedule
One team is the morning team for a week (Monday to Sunday) and the teams switch every Monday. The morning team works days Monday to Saturday and the 24-hour duty on Sunday; the other team works nights. Admin/head can switch the morning team on the Roster page (starts as Team A for the week the system is first opened). Personnel have designated days off (up to two) and an assignment: CCTV monitor or driver only (drivers are not in the monitoring order).

## Roster tabs, change log and locking
The roster has four tabs: Attendance (status of each member, handover note), Monitoring order (set by the team leader; mark leaders on the Personnel page), Change log, and Month attendance (built from saved rosters). Every change is written to the roster change log with who and when. A roster cannot be changed more than N days after its date (default 7; admin sets N on the Roster page; 0 = never lock).

## Monitoring order
The order is saved once per team and starts on the date it is saved (Roster, Monitoring order tab). Each later day follows it, moving one step a day (last name to the top), until a new order is saved. Earlier dates are never changed. Drivers are not in the order.
