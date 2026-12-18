// After moving contacts to the City Lifestyle database the PHOTOS are still on the
// Parv server's disk (uploads/contacts/...) and the saved URL still points to Parv.
// This script (1) copies the photo files and (2) rewrites every photo URL so it opens
// from THIS (City Lifestyle) backend: <PUBLIC_API_URL>/uploads/<publicId>.
//
//   node scripts/fixMigratedMemberImages.js --from "G:\parv\uploads"          -> dry run
//   node scripts/fixMigratedMemberImages.js --from "G:\parv\uploads" --apply  -> really do it
//
//   --from   = the Parv backend's uploads folder (the one that has contacts/ inside)
//              Leave it out to only rewrite the URLs (files already copied by hand).
//   --only-creator = only members with the "creator" tag (default: every member)
//
// Run from the City Lifestyle backend folder. .env needs MONGO_URI (City Lifestyle DB)
// and PUBLIC_API_URL (this backend's public address). Safe to run more than once.
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");
const { UPLOAD_ROOT, PUBLIC_BASE_URL } = require("../config/uploadPaths");

const APPLY = process.argv.includes("--apply");
const ONLY_CREATOR = process.argv.includes("--only-creator");
const fromIdx = process.argv.indexOf("--from");
const FROM = fromIdx > -1 ? path.resolve(process.argv[fromIdx + 1] || "") : "";

const PAIRS = [
  ["profileImage", "profileImagePublicId"],
  ["spouseProfileImage", "spouseProfileImagePublicId"],
];

(async () => {
  if (!process.env.MONGO_URI) throw new Error("MONGO_URI is not set in .env");
  if (FROM && !fs.existsSync(FROM)) throw new Error(`--from folder not found: ${FROM}`);

  const db = await mongoose.createConnection(process.env.MONGO_URI).asPromise();
  const Member = db.model("M", new mongoose.Schema({}, { strict: false, autoIndex: false }), "members");
  console.log(`DB: ${db.host}/${db.name}`);
  console.log(`Photos will open from: ${PUBLIC_BASE_URL}/uploads/...   (files saved in ${UPLOAD_ROOT})`);
  if (!process.env.PUBLIC_API_URL) {
    console.log("WARNING: PUBLIC_API_URL is not set in .env - the default address is used above.");
  }

  const filter = ONLY_CREATOR ? { sources: "creator" } : {};
  const members = await Member.find(filter).select(PAIRS.flat()).lean();

  let copied = 0, alreadyThere = 0, missing = 0, urlFixed = 0, noPhoto = 0;
  const missingList = [];

  for (const m of members) {
    const set = {};
    for (const [urlKey, idKey] of PAIRS) {
      const publicId = String(m[idKey] || "").replace(/\\/g, "/").replace(/^\/+/, "");
      if (!publicId) { if (m[urlKey]) noPhoto += 1; continue; }

      const dst = path.join(UPLOAD_ROOT, publicId);
      if (fs.existsSync(dst)) {
        alreadyThere += 1;
      } else if (FROM && fs.existsSync(path.join(FROM, publicId))) {
        if (APPLY) {
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.copyFileSync(path.join(FROM, publicId), dst);
        }
        copied += 1;
      } else {
        missing += 1;
        if (missingList.length < 10) missingList.push(publicId);
        continue; // file is not here: keep the old URL, do not point to a missing file
      }

      const newUrl = `${PUBLIC_BASE_URL}/uploads/${publicId}`;
      if (m[urlKey] !== newUrl) { set[urlKey] = newUrl; urlFixed += 1; }
    }
    if (APPLY && Object.keys(set).length) await Member.updateOne({ _id: m._id }, { $set: set });
  }

  console.log(`Members checked: ${members.length}`);
  console.log(`Files copied: ${copied} | already on this server: ${alreadyThere} | NOT FOUND: ${missing}`);
  console.log(`Photo URLs ${APPLY ? "rewritten" : "to rewrite"}: ${urlFixed}`);
  if (noPhoto) console.log(`Members with a photo URL but no publicId (not touched): ${noPhoto}`);
  if (missingList.length) console.log("Example files not found:", missingList.join(", "));
  if (!APPLY) console.log("DRY RUN - add --apply to really copy / rewrite.");
  await db.close();
  process.exit(0);
})().catch((e) => { console.error("Failed:", e.message); process.exit(1); });
