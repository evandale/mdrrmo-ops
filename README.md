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
`db.js` schema/audit · `auth.js` login/roles · `ui.js` layout/helpers · `routes/` roster, logs+roll call, incidents, CCTV, activities, documents, reports, and DTR.
Not yet available: maps and OPCR output.

## Tests
`npm install && npm test` runs the automated checks (temporary database, nothing touches ./data).
See CHECKLIST.md for the server and pilot checks.

## Version 2 added
CCTV request log (30-day overwrite warnings), trainings/activities with printable attendance sheet, scanned official documents with versions and search. Add the new checks in CHECKLIST.md: print one attendance sheet and compare with the office template; upload one scan of each document type.

## Version 3: DTR
Use `/dtr` to enter daily attendance and overtime for personnel. Regular staff can print two copies of Civil Service Form No. 48 plus an overtime record; job orders use 1st-15th or 16th-end periods and do not have an overtime record. Signatories are configured in `config.js`. Print on A4 portrait and confirm the layout with the office template before using it for official records.

## Performance reports
`/accomplishment` creates the job-order Form No. 1, and `/ipcr` manages semiannual IPCRs. System counts and remarks are suggestions to review and edit; only the head account can rate. Confirm the signatories and proposed rating scale in `config.js` with the office before official use.

## Supplies
`/supplies` tracks items, locations, expiring lots, issues, loans and returns. It keeps movement history and provides low-stock, expiry and overdue-loan alerts plus a CSV stock list. The expiry warning period is set in `config.js`.

## Evacuation centers
`/evacuation` stores center details, capacity, facilities, contacts, MOU dates, verification dates and status history. Team accounts can update status; admin/head accounts manage center details and MOU scans. Confirm the proposed status wording and warning period with the office.
