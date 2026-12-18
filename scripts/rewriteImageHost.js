// scripts/rewriteImageHost.js
//
// Changes the address (host) in saved member photo URLs, e.g. photos that still
// say  https://api.citylifestyleindia.com/uploads/contacts/x.webp
// but really live on Parv:  https://parv-api.citylifestyleindia.com/uploads/contacts/x.webp
//
// Dry run (changes nothing):
//   node scripts/rewriteImageHost.js --from https://api.citylifestyleindia.com --to https://parv-api.citylifestyleindia.com --sources cl --exclude-sources creator
// Really do it:
//   ... same line ... --apply
//
//   --from / --to          old and new address (no trailing slash)
//   --sources cl           only members that have this tag (optional)
//   --exclude-sources creator   skip members that ALSO have this tag (optional)
//
// Uses MONGO_URI of the .env in the folder you run it from. Safe to run more than once.
//
// WHERE to run:
//   1) City Lifestyle backend  (members tagged "cl" = Parv contacts):
//        --sources cl --exclude-sources creator
//   2) Parv backend (its own DB, so other apps that read Parv get the right address):
//        no --sources needed
require("dotenv").config();
const mongoose = require("mongoose");

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? String(process.argv[i + 1] || "").trim() : "";
};
const strip = (v) => v.replace(/\/+$/, "");

const FROM = strip(arg("--from"));
const TO = strip(arg("--to"));
const SOURCES = arg("--sources");
const EXCLUDE = arg("--exclude-sources");
const APPLY = process.argv.includes("--apply");
const FIELDS = ["profileImage", "spouseProfileImage"];

(async () => {
  if (!process.env.MONGO_URI) throw new Error("MONGO_URI is not set in .env");
  if (!/^https?:\/\//.test(FROM) || !/^https?:\/\//.test(TO)) {
    throw new Error("Give --from and --to as full addresses, e.g. https://api.example.com");
  }

  const db = await mongoose.createConnection(process.env.MONGO_URI).asPromise();
  console.log(`DB: ${db.host}/${db.name}`);
  const Member = db.model("M", new mongoose.Schema({}, { strict: false, autoIndex: false }), "members");

  const filter = {};
  if (SOURCES) filter.sources = SOURCES;
  if (EXCLUDE) filter.$and = [{ sources: { $ne: EXCLUDE } }];
  filter.$or = FIELDS.map((f) => ({ [f]: { $regex: `^${FROM.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/`, $options: "i" } }));

  const rows = await Member.find(filter).select(FIELDS.join(" ")).lean();
  let changed = 0;
  const sample = [];

  for (const m of rows) {
    const set = {};
    FIELDS.forEach((f) => {
      const v = String(m[f] || "");
      if (v.toLowerCase().startsWith(FROM.toLowerCase() + "/")) {
        set[f] = TO + v.slice(FROM.length);
        changed += 1;
        if (sample.length < 3) sample.push(`${v}\n   -> ${set[f]}`);
      }
    });
    if (APPLY && Object.keys(set).length) await Member.updateOne({ _id: m._id }, { $set: set });
  }

  console.log(`Members matched: ${rows.length} | photo URLs ${APPLY ? "rewritten" : "to rewrite"}: ${changed}`);
  sample.forEach((s) => console.log(" e.g.", s));
  if (!APPLY) console.log("DRY RUN - add --apply to really change.");
  await db.close();
  process.exit(0);
})().catch((e) => {
  console.error("Failed:", e.message);
  process.exit(1);
});