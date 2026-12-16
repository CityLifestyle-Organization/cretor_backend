// Copies the Contact Books of the other two apps into this Contact Book.
//   npm run members:sync-lets-run      (same command as before)
// Needs the MONGO address(es) of the other apps in .env. Safe to run more than once.
require("dotenv").config();

const mongoose = require("mongoose");
const connectDB = require("../config/db");
const contactSync = require("../services/contactSync.service");

(async () => {
  await connectDB();
  const data = await contactSync.syncAll({ full: true });
  contactSync.REMOTES.forEach((tag) => {
    const r = data[tag] || {};
    const label = contactSync.LABEL[tag];
    if (r.skipped) console.log(`${label}: skipped (its MONGO address is not set in .env).`);
    else if (r.error) console.log(`${label}: FAILED - ${r.error}`);
    else console.log(`${label} synced: ${r.created} added, ${r.merged} merged (same number), ${r.detached} removed.`);
  });
  await mongoose.disconnect();
  process.exit(0);
})().catch((error) => {
  console.error("Sync failed:", error.message);
  process.exit(1);
});
