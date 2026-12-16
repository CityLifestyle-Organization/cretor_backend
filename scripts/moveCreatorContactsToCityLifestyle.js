// One-time move: copy the City Lifestyle (tag "creator") contacts that were saved in the
// PARV database (via the old /creator form) into the NEW City Lifestyle database.
//
//   node scripts/moveCreatorContactsToCityLifestyle.js            -> dry run (nothing written)
//   node scripts/moveCreatorContactsToCityLifestyle.js --copy     -> copy into City Lifestyle DB
//   node scripts/moveCreatorContactsToCityLifestyle.js --copy --clean
//        -> after copying, remove the "creator" tag from the Parv rows (rows that have
//           no other tag are deleted). Run --clean only after you checked the copy.
//
// .env (of the PARV backend):
//   MONGO_URI=<parv database>                       (already there)
//   CITY_LIFESTYLE_MONGO_URI=<city lifestyle database>
// Safe to run more than once (a number that already exists is skipped / tag added).
require("dotenv").config();
const mongoose = require("mongoose");

const COPY = process.argv.includes("--copy");
const CLEAN = process.argv.includes("--clean");

(async () => {
  const target = String(process.env.CITY_LIFESTYLE_MONGO_URI || "").trim();
  if (!target) throw new Error("CITY_LIFESTYLE_MONGO_URI is not set in .env");

  const src = await mongoose.createConnection(process.env.MONGO_URI).asPromise();
  const dst = await mongoose.createConnection(target).asPromise();
  const loose = new mongoose.Schema({}, { strict: false, autoIndex: false });
  const From = src.model("M", loose, "members");
  const To = dst.model("M", loose, "members");

  const rows = await From.find({ sources: "creator" }).lean();
  console.log(`Parv DB (${src.name}): ${rows.length} contacts with the City Lifestyle (creator) tag.`);
  console.log(`City Lifestyle DB (${dst.name}) is the target.`);
  if (!COPY) {
    console.log("DRY RUN - add --copy to really copy.");
  } else {
    let created = 0, tagged = 0;
    for (const r of rows) {
      const { _id, clSyncStamp, lrSyncStamp, cafeSyncStamp, movedTo, createdBy, ...rest } = r;
      const exists = await To.findOne({ mobile: r.mobile, mobileStatus: "valid" });
      if (exists) {
        if (!(exists.sources || []).includes("creator")) {
          await To.updateOne({ _id: exists._id }, { $set: { sources: [...(exists.sources || []), "creator"] } });
          tagged += 1;
        }
        continue;
      }
      await To.create({ ...rest, sources: ["creator"], movedTo: [], createdAt: r.createdAt, updatedAt: r.updatedAt });
      created += 1;
    }
    console.log(`Copied: ${created} new, ${tagged} existing numbers tagged.`);
    if (CLEAN) {
      const pulled = await From.updateMany({ sources: "creator" }, { $pull: { sources: "creator" } });
      const gone = await From.deleteMany({ sources: { $size: 0 } });
      console.log(`Parv DB cleaned: ${pulled.modifiedCount} tags removed, ${gone.deletedCount} rows deleted.`);
    }
  }
  await src.close();
  await dst.close();
  process.exit(0);
})().catch((e) => { console.error("Failed:", e.message); process.exit(1); });
