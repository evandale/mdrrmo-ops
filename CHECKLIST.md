# Server and pilot checklist (tests cannot check these)
- [ ] `docker compose up -d --build` works and the app opens at http://<vm-ip>:8080 from all three office PCs
- [ ] Port 8080 is free (the tracker uses 8000) and still works
- [ ] Time and time zone on the server and in the VM are correct (entries use this clock); check again after a reboot
- [ ] All four PINs changed from 1234
- [ ] Reboot the server: the app comes back by itself and the data is still there
- [ ] Nightly copy of the `data` folder to another drive is set up, and one restore has been tried on a spare folder
- [ ] A team leader and a less computer-confident member each did: roster, log entry, roll call, incident with a photo
- [ ] Printed one incident; the head confirmed the layout is acceptable
- [ ] Data privacy officer / legal office asked about storing incident details and how long to keep records
