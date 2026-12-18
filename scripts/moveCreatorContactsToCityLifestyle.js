// One-time move: copy the City Lifestyle (tag "creator") contacts that were saved in the
// PARV database (via the old /creator form) into the NEW City Lifestyle database.
//
//   node scripts/moveCreatorContactsToCityLifestyle.js --diagnose -> only shows how the contacts are tagged
//   node scripts/moveCreatorContactsToCityLifestyle.js            -> dry run (nothing written)
//   node scripts/moveCreatorContactsToCityLifestyle.js --copy     -> copy into City Lifestyle DB
//   node scripts/moveCreatorContactsToCityLifestyle.js --copy --clean
//        -> after copying, remove the "creator" tag from the Parv rows (rows that have
//           no other tag are deleted). Run --clean only after you checked the copy.
//
// .env, from the CITY LIFESTYLE (creator) backend (easiest):
//   MONGO_URI=<city lifestyle database>             (its own database = target)
//   PARV_MONGO_URI=<parv database>                  (source)
// .env, from the PARV backend:
//   MONGO_URI=<parv database>
//   CITY_LIFESTYLE_MONGO_URI=<city lifestyle database>
// Safe to run more than once (a number that already exists is skipped / tag added).
require("dotenv").config();
const mongoose = require("mongoose");

const COPY = process.argv.includes("--copy");
const CLEAN = process.argv.includes("--clean");
const DIAGNOSE = process.argv.includes("--diagnose");

// A City Lifestyle contact is found in TWO ways:
//   1. tagged  : sources contains "creator"
//   2. legacy  : saved before the tag existed -> Source text says "City Lifestyle"
//                (and has no "creator" tag yet). These get the "creator" tag in the new DB.
const CL_TEXT = /city\s*-?\s*lifestyle/i;
const TAGGED = { sources: "creator" };
const LEGACY = { sources: { $ne: "creator" }, source: CL_TEXT };

(async () => {
  // Which database is which:
  //   run from the CITY LIFESTYLE (creator) backend:  PARV_MONGO_URI = Parv (source),
  //                                                   MONGO_URI      = City Lifestyle (target)
  //   run from the PARV backend:                      MONGO_URI = Parv (source),
  //                                                   CITY_LIFESTYLE_MONGO_URI = target
  const parvUri = String(process.env.PARV_MONGO_URI || "").trim();
  const sourceUri = parvUri || String(process.env.MONGO_URI || "").trim();
  const target = parvUri
    ? String(process.env.MONGO_URI || "").trim()
    : String(process.env.CITY_LIFESTYLE_MONGO_URI || "").trim();
  if (!sourceUri) throw new Error("Parv database address missing (PARV_MONGO_URI or MONGO_URI).");
  if (!target) throw new Error("City Lifestyle database address missing (MONGO_URI or CITY_LIFESTYLE_MONGO_URI).");
  if (sourceUri === target) throw new Error("Source and target are the SAME database - check the .env.");

  const src = await mongoose.createConnection(sourceUri).asPromise();
  const dst = await mongoose.createConnection(target).asPromise();
  const loose = new mongoose.Schema({}, { strict: false, autoIndex: false });
  const From = src.model("M", loose, "members");
  const To = dst.model("M", loose, "members");

  console.log(`Source DB: ${src.host}/${src.name}  (this is MONGO_URI of the .env you ran this from)`);
  console.log(`Target DB: ${dst.host}/${dst.name}`);

  if (DIAGNOSE) {
    console.log("Total members in source DB:", await From.countDocuments({}));
    console.log("tagged  (sources has 'creator'):", await From.countDocuments(TAGGED));
    console.log("legacy  (Source text 'City Lifestyle', no tag):", await From.countDocuments(LEGACY));
    const bySources = await From.aggregate([
      { $group: { _id: "$sources", n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 10 },
    ]);
    console.log("members grouped by `sources` value:", JSON.stringify(bySources));
    const bySource = await From.aggregate([
      { $group: { _id: "$source", n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 10 },
    ]);
    console.log("members grouped by `source` text:", JSON.stringify(bySource));
    await src.close();
    await dst.close();
    process.exit(0);
  }

  const tagged = await From.find(TAGGED).lean();
  const legacy = await From.find(LEGACY).lean();
  const rows = [...tagged, ...legacy];
  console.log(`Source DB (${src.name}): ${tagged.length} tagged + ${legacy.length} legacy (Source = City Lifestyle) = ${rows.length} contacts.`);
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
      // Only the TAGGED rows are cleaned here. Legacy rows (no tag) are left alone:
      // check them by hand before deleting anything.
      const pulled = await From.updateMany({ sources: "creator" }, { $pull: { sources: "creator" } });
      const gone = await From.deleteMany({ sources: { $size: 0 } });
      console.log(`Parv DB cleaned: ${pulled.modifiedCount} tags removed, ${gone.deletedCount} rows deleted.`);
    }
  }
  await src.close();
  await dst.close();
  process.exit(0);
})().catch((e) => { console.error("Failed:", e.message); process.exit(1); });
