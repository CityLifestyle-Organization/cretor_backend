// services/letsRunContactSync.service.js
//
// Copies the Let's Run Contact Book (people who registered for Let's Run, added
// or imported there) into the City Lifestyle Contact Book (Member), so
// City Lifestyle shows BOTH:
//
//   Member.sources = ["cl"]        City Lifestyle contact
//   Member.sources = ["lr"]        Let's Run contact
//   Member.sources = ["cl","lr"]   the SAME number is in both (one row, two tags)
//
// Same number already in City Lifestyle -> NO second row: it gets the "lr" tag,
// names are merged and EMPTY fields are filled (existing values are never overwritten).
// Only Let's Run rows tagged "lr" are copied (a row that only came FROM City
// Lifestyle is not copied back), so the two systems never loop.
const mongoose = require("mongoose");
const Member = require("../models/member.model");
const SyncMeta = require("../models/contactSyncMeta.model");
const { mergeNames } = require("../utils/mergeNames");
const { toReferenceList } = require("../utils/splitReferences");
const { getLetsRunConnection, isLetsRunConfigured } = require("../config/letsRunDb");

const text = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
const sameText = (a, b) => text(a).toLowerCase() === text(b).toLowerCase();

// Fields that are only FILLED when empty.
const FILL_FIELDS = [
  "email", "profession", "companyName", "area", "city", "state", "designation", "address",
  "instagramId", "spouseName", "spouseMobile", "spouseInstagramId", "spouseProfession",
  "profileImage", "spouseProfileImage", "remark",
];

const getLetsRunContactModel = (connection) =>
  connection.models.ContactBook ||
  connection.model("ContactBook", new mongoose.Schema({}, { strict: false, autoIndex: false }), "contactbooks");

const fromLetsRun = (row) => ({
  name: text(row.name),
  mobile: text(row.mobile),
  email: text(row.email).toLowerCase(),
  profession: text(row.profession),
  companyName: text(row.companyName),
  area: text(row.area),
  city: text(row.city),
  state: text(row.state),
  designation: text(row.designation),
  address: text(row.address),
  instagramId: text(row.instagramId),
  relationship: row.relationship === "Couple" ? "Couple" : "Single",
  spouseName: text(row.spouseName),
  spouseMobile: text(row.spouseMobile),
  spouseInstagramId: text(row.spouseInstagramId),
  spouseProfession: text(row.spouseProfession),
  profileImage: /^https?:\/\//i.test(row.profileImage || "") ? text(row.profileImage) : "",
  spouseProfileImage: /^https?:\/\//i.test(row.spouseProfileImage || "") ? text(row.spouseProfileImage) : "",
  references: Array.isArray(row.references) ? row.references.map(text).filter(Boolean) : [],
  remark: text(row.remark),
  memberStatus: text(row.memberStatus).toLowerCase() === "inactive" ? "Inactive" : "Active",
});

// -> { insert } | { update: { set } } | null
const planMerge = (existing, inc, stamp) => {
  if (!existing) {
    return {
      insert: {
        ...inc,
        relationship: inc.relationship,
        source: "Let's Run",
        mobileStatus: "valid",
        sources: ["lr"],
        lrSyncStamp: stamp,
        movedTo: [],
      },
    };
  }

  const set = {};
  const merged = mergeNames(existing.name, inc.name);
  if (merged && merged !== existing.name) set.name = merged;

  FILL_FIELDS.forEach((f) => {
    if (inc[f] && !text(existing[f])) set[f] = inc[f];
  });
  if (inc.relationship === "Couple" && existing.relationship !== "Couple") set.relationship = "Couple";

  const refs = toReferenceList([...(existing.references || []), ...(inc.references || [])]);
  if (refs.length !== (existing.references || []).length) set.references = refs;

  // A member saved before tags existed is a City Lifestyle member.
  const sources = existing.sources && existing.sources.length ? existing.sources : ["cl"];
  if (!sources.includes("lr")) set.sources = [...sources, "lr"];
  else if (!existing.sources) set.sources = sources;

  set.lrSyncStamp = stamp;
  return { update: { set } };
};

const getMeta = async (key) => (await SyncMeta.findOne({ key }).lean())?.value ?? null;
const setMeta = (key, value) => SyncMeta.updateOne({ key }, { $set: { value } }, { upsert: true });

let running = null;

// full = true  -> every Let's Run contact, and a contact that is no longer in
//                 Let's Run loses its "Let's Run" tag (removed if it has no tag left).
// full = false -> only contacts changed since the last sync (fast).
const syncFromLetsRun = ({ full = false } = {}) => {
  if (!isLetsRunConfigured()) return Promise.resolve({ skipped: "not-configured" });
  if (running) return running;

  running = (async () => {
    const started = new Date();
    const stamp = String(started.getTime());
    const since = full ? null : await getMeta("lastLetsRunSyncAt");

    // Members saved before tags existed are City Lifestyle members.
    await Member.updateMany({ sources: { $exists: false } }, { $set: { sources: ["cl"] } });

    const connection = await getLetsRunConnection();
    const LetsRunContact = getLetsRunContactModel(connection);

    const query = { tags: "lr" };
    if (since) query.updatedAt = { $gt: new Date(since) };

    let created = 0;
    let merged = 0;
    let batch = [];

    const flush = async () => {
      if (batch.length === 0) return;
      const incList = batch;
      batch = [];

      const existingList = await Member.find({ mobile: { $in: incList.map((i) => i.mobile) }, mobileStatus: "valid" }).lean();
      const byMobile = new Map(existingList.map((m) => [m.mobile, m]));

      const ops = [];
      for (const inc of incList) {
        const existing = byMobile.get(inc.mobile) || null;
        const plan = planMerge(existing, inc, stamp);
        if (plan.insert) {
          ops.push({ insertOne: { document: plan.insert } });
          created += 1;
        } else {
          ops.push({ updateOne: { filter: { _id: existing._id }, update: { $set: plan.update.set } } });
          merged += 1;
        }
      }
      if (ops.length) await Member.bulkWrite(ops, { ordered: false });
    };

    for await (const row of LetsRunContact.find(query).lean().cursor()) {
      const inc = fromLetsRun(row);
      if (!/^[6-9]\d{9}$/.test(inc.mobile) || !inc.name) continue;
      batch.push(inc);
      if (batch.length >= 500) await flush();
    }
    await flush();

    let detached = 0;
    if (full) {
      const pulled = await Member.updateMany(
        { sources: "lr", lrSyncStamp: { $ne: stamp } },
        { $pull: { sources: "lr" }, $set: { lrSyncStamp: "" } }
      );
      detached = pulled.modifiedCount || 0;
      await Member.deleteMany({ sources: { $size: 0 } });
    }

    await setMeta("lastLetsRunSyncAt", started);
    return { created, merged, detached, full };
  })()
    .catch((error) => {
      console.error("[lets-run] sync failed:", error.message);
      throw error;
    })
    .finally(() => {
      running = null;
    });

  return running;
};

// Called on every Contact Book list: first time = wait for the copy, later =
// refresh in the background (at most every 2 minutes).
const ensureLetsRunFresh = async () => {
  if (!isLetsRunConfigured()) return;
  try {
    const last = await getMeta("lastLetsRunSyncAt");
    if (!last) {
      await syncFromLetsRun({ full: true });
    } else if (Date.now() - new Date(last).getTime() > 2 * 60 * 1000) {
      syncFromLetsRun({ full: false }).catch(() => {});
    }
  } catch (error) {
    console.error("[lets-run] refresh skipped:", error.message);
  }
};

module.exports = { syncFromLetsRun, ensureLetsRunFresh, isLetsRunConfigured };
