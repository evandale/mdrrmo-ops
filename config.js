// Text printed on the DTR and overtime record. Edit here if a signatory or title changes.
module.exports = {
  office: ['Republic of the Philippines', 'Region X', 'Province of Lanao del Norte', 'Municipal Disaster Risk Reduction and Management Office'],
  verifier: { name: 'SONIA A. ARNADO', title: 'MUNICIPAL MAYOR', note: 'INCHARGE' }, // as printed on the DTR template
  otSigner: { name: 'JACOB G. SALISE', title: 'MDRRMO' },                           // as printed on the overtime record
  mouWarnDays: 60,    // MOUs ending within this many days are flagged
  expiryWarnDays: 30, // supplies expiring within this many days are flagged
  ipcr: { lgu: 'LGU-KAUSWAGAN', supervisor: 'JACOB G. SALISE, RN, MPA', head: 'SONIA A. ARNADO' }, // as printed on the IPCR template
  // PROPOSED rating scale for the final IPCR average (please confirm); the head can always choose the adjectival rating by hand.
  scale: [[4.5, 'Outstanding'], [3.5, 'Very Satisfactory'], [2.5, 'Satisfactory'], [1.5, 'Unsatisfactory'], [0, 'Poor']],
};
