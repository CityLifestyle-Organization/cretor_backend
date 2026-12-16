// services/contactSync.service.js
//
// Three apps, three databases, ONE shared Contact Book:
//
//   tag "cl"   = City Lifestyle      tag "lr" = Let's Run      tag "cafe" = Cafe Launching
//
// This app is "cl". Its Contact Book (Member) also shows the contacts of the
// OTHER two apps, copied in here (read-only copy of THEIR own contacts):
//
//   Member.sources = ["cl"]            contact of this app only
//   Member.sources = ["lr"]                 contact of another app
//   Member.sources = ["cl","lr"]       the SAME number is in both (one row, two tags)
//
// A number that already exists gets the extra tag (no second row): names are merged
// and EMPTY fields are filled - existing values are never overwritten.
// Only contacts that really BELONG to the other app are copied (the other app's own
// tag), a contact that only came to it from a third app is not copied again - so the
// three apps never loop.
//
// Import: a contact imported with another app as "Source" is saved in THAT app's
// database (writeToSystem) and shown here with that app's tag.
const mongoose = require("mongoose");
const Member = require("../models/member.model");
const SyncMeta = require("../models/contactSyncMeta.model");
const AppError = require("../utils/AppError");
const { mergeNames } = require("../utils/mergeNames");
const { toReferenceList } = require("../utils/splitReferences");
const { getConnection, isConfigured, LABEL } = require("../config/remoteDbs");
const { APP_TAG } = require("../config/appTag");

// This app's own tag comes from APP_TAG in .env ("cl" = Parv, "creator" = City Lifestyle).
const SELF = APP_TAG;
const ALL_TAGS = ["cl", "creator", "lr", "cafe", "sparkle"];
const REMOTES = ALL_TAGS.filter((t) => t !== SELF);
const FULL_EVERY_MS = 10 * 60 * 1000; // a full check (also removes deleted contacts)
const FRESH_EVERY_MS = 2 * 60 * 1000; // a quick check of changed contacts

const text = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
const stampField = (tag) => `${tag}SyncStamp`;
const metaKey = (tag) => (tag === "lr" ? "lastLetsRunSyncAt" : `lastSyncAt_${tag}`);
const fullMetaKey = (tag) => `lastFullSyncAt_${tag}`;

// Fields that are only FILLED when empty.
const FILL_FIELDS = [
  "email", "profession", "companyName", "area", "city", "state", "designation", "address",
  "instagramId", "spouseName", "spouseMobile", "spouseInstagramId", "spouseProfession",
  "profileImage", "spouseProfileImage", "remark",
];

/* =========================================================
   READ THE OTHER APP'S CONTACTS
   ========================================================= */

const looseSchema = () => new mongoose.Schema({}, { strict: false, autoIndex: false });

// Collection that holds the contacts of each app.
//   Let's Run -> contactbooks, Sparkle -> sparkle_entries, the others -> members.
const READ_COLLECTION = { lr: "contactbooks", sparkle: "sparkle_entries" };

const getReadModel = (connection, tag) =>
  connection.models.ContactRead ||
  connection.model("ContactRead", looseSchema(), READ_COLLECTION[tag] || "members");

// Only the contacts that BELONG to that app.
//   Let's Run   : contactbooks with tag "lr"
//   CL / Cafe   : members whose sources has their own tag (no sources = their own)
//   Sparkle     : sparkle_entries marked "fit" (not deleted)
const nativeQuery = (tag) =>
  tag === "sparkle"
    ? { status: "fit", isDeleted: { $ne: true } }
    : tag === "lr"
    ? { tags: "lr" }
    : { mobileStatus: "valid", $or: [{ sources: tag }, { sources: { $exists: false } }] };

const httpOnly = (v) => (/^https?:\/\//i.test(v || "") ? text(v) : "");

// Sparkle saves the photo as a relative path (/uploads/sparkle/x.jpg). Other apps
// cannot open that, so it is turned into a full address with SPARKLE_PUBLIC_URL
// (e.g. https://api.sparkle-domain.com). Not set -> no photo is copied.
const sparkleImage = (v) => {
  const s = text(v);
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  const base = String(process.env.SPARKLE_PUBLIC_URL || "").trim().replace(/\/+$/, "");
  return base ? `${base}${s.startsWith("/") ? "" : "/"}${s}` : "";
};

// Sparkle row (SparkleEntry) -> the same shape as a Contact Book member.
const fromSparkle = (row) => ({
  name: text(row.fullName),
  mobile: text(row.whatsappNumber),
  email: text(row.email).toLowerCase(),
  profession: text(row.companyCategory),
  companyName: text(row.companyName),
  area: text(row.area),
  city: "",
  state: "",
  designation: text(row.designation),
  address: text(row.address),
  instagramId: text(row.instagramId),
  relationship: "Single",
  spouseName: "",
  spouseMobile: "",
  spouseInstagramId: "",
  spouseProfession: "",
  profileImage: sparkleImage(row.profileImage),
  spouseProfileImage: "",
  references: Array.isArray(row.references) ? row.references.map(text).filter(Boolean) : [],
  remark: "",
  memberStatus: "Active",
});

const fromMember = (row) => ({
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
  profileImage: httpOnly(row.profileImage),
  spouseProfileImage: httpOnly(row.spouseProfileImage),
  references: Array.isArray(row.references) ? row.references.map(text).filter(Boolean) : [],
  remark: text(row.remark),
  memberStatus: text(row.memberStatus).toLowerCase() === "inactive" ? "Inactive" : "Active",
});

const fromRemote = (row, tag) => (tag === "sparkle" ? fromSparkle(row) : fromMember(row));

// -> { insert } | { update: { set } }
// inc = cleaned incoming contact, tag = which app it belongs to.
const planMerge = (existing, inc, tag, stamp) => {
  if (!existing) {
    return {
      insert: {
        ...inc,
        relationship: inc.relationship === "Couple" ? "Couple" : "Single",
        source: text(inc.source) || LABEL[tag],
        mobileStatus: "valid",
        sources: [tag],
        [stampField(tag)]: stamp,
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

  // A member saved before tags existed belongs to this app.
  const sources = existing.sources && existing.sources.length ? existing.sources : [SELF];
  if (!sources.includes(tag)) set.sources = [...sources, tag];
  else if (!existing.sources) set.sources = sources;

  if (stamp) set[stampField(tag)] = stamp;
  return { update: { set } };
};

const getMeta = async (key) => (await SyncMeta.findOne({ key }).lean())?.value ?? null;
const setMeta = (key, value) => SyncMeta.updateOne({ key }, { $set: { value } }, { upsert: true });

const running = {};

// full = true  -> every contact of that app, and a contact that is no longer there
//                 loses its tag (removed if it has no tag left).
// full = false -> only contacts changed since the last sync (fast).
const syncFrom = (tag, { full = false } = {}) => {
  if (!REMOTES.includes(tag) || !isConfigured(tag)) return Promise.resolve({ skipped: "not-configured" });
  if (running[tag]) return running[tag];

  running[tag] = (async () => {
    const started = new Date();
    const stamp = String(started.getTime());
    const since = full ? null : await getMeta(metaKey(tag));

    // Members saved before tags existed belong to this app.
    await Member.updateMany({ sources: { $exists: false } }, { $set: { sources: [SELF] } });

    const connection = await getConnection(tag);
    const Remote = getReadModel(connection, tag);

    const query = nativeQuery(tag);
    if (since) query.updatedAt = { $gt: new Date(since) };

    let created = 0;
    let merged = 0;
    let batch = [];

    const flush = async () => {
      if (batch.length === 0) return;
      const incList = batch;
      batch = [];

      const existingList = await Member.find({
        mobile: { $in: incList.map((i) => i.mobile) },
        mobileStatus: "valid",
      }).lean();
      const byMobile = new Map(existingList.map((m) => [m.mobile, m]));

      const ops = [];
      for (const inc of incList) {
        const existing = byMobile.get(inc.mobile) || null;
        const plan = planMerge(existing, inc, tag, stamp);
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

    for await (const row of Remote.find(query).lean().cursor()) {
      const inc = fromRemote(row, tag);
      if (!/^[6-9]\d{9}$/.test(inc.mobile) || !inc.name) continue;
      batch.push(inc);
      if (batch.length >= 500) await flush();
    }
    await flush();

    let detached = 0;
    if (full) {
      const pulled = await Member.updateMany(
        { sources: tag, [stampField(tag)]: { $ne: stamp } },
        { $pull: { sources: tag }, $set: { [stampField(tag)]: "" } }
      );
      detached = pulled.modifiedCount || 0;
      await Member.deleteMany({ sources: { $size: 0 } });
      await setMeta(fullMetaKey(tag), started);
    }

    await setMeta(metaKey(tag), started);
    return { created, merged, detached, full };
  })()
    .catch((error) => {
      console.error(`[contact-sync] ${LABEL[tag]} sync failed:`, error.message);
      throw error;
    })
    .finally(() => {
      running[tag] = null;
    });

  return running[tag];
};

// Both other apps, one after the other. A failing app never blocks the other one.
// -> { lr: {created,merged,detached}|{skipped}|{error}, cafe: {...} }
const syncAll = async ({ full = true } = {}) => {
  const out = {};
  for (const tag of REMOTES) {
    try {
      out[tag] = await syncFrom(tag, { full });
    } catch (error) {
      out[tag] = { error: error.message };
    }
  }
  return out;
};

// Called on every Contact Book list: first time = wait for the copy, later =
// refresh in the background (quick check every 2 minutes, full check every 10).
const ensureFresh = async () => {
  for (const tag of REMOTES) {
    if (!isConfigured(tag)) continue;
    try {
      const last = await getMeta(metaKey(tag));
      if (!last) {
        await syncFrom(tag, { full: true });
        continue;
      }
      if (Date.now() - new Date(last).getTime() <= FRESH_EVERY_MS) continue;

      const lastFull = await getMeta(fullMetaKey(tag));
      const needFull = !lastFull || Date.now() - new Date(lastFull).getTime() > FULL_EVERY_MS;
      syncFrom(tag, { full: needFull }).catch(() => {});
    } catch (error) {
      console.error(`[contact-sync] ${LABEL[tag]} refresh skipped:`, error.message);
    }
  }
};

// { cl: true|false, lr: ..., cafe: ... }  (this app is always true)
const connectedSystems = () =>
  Object.fromEntries(ALL_TAGS.map((t) => [t, t === SELF ? true : isConfigured(t)]));

/* =========================================================
   SAVE IN THE OTHER APP'S DATABASE (import with another Source)
   ========================================================= */

const memberWriteSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    mobile: { type: String, trim: true, default: "" },
    mobileStatus: { type: String, enum: ["valid", "invalid", "duplicate"], default: "valid" },
    importNote: { type: String, default: "" },
    email: { type: String, default: "" },
    profession: { type: String, default: "" },
    companyName: { type: String, default: "" },
    area: { type: String, default: "" },
    city: { type: String, default: "" },
    state: { type: String, default: "" },
    designation: { type: String, default: "" },
    address: { type: String, default: "" },
    instagramId: { type: String, default: "" },
    relationship: { type: String, enum: ["Single", "Couple"], default: "Single" },
    spouseName: { type: String, default: "" },
    spouseMobile: { type: String, default: "" },
    spouseInstagramId: { type: String, default: "" },
    spouseProfession: { type: String, default: "" },
    profileImage: { type: String, default: "" },
    profileImagePublicId: { type: String, default: "" },
    spouseProfileImage: { type: String, default: "" },
    spouseProfileImagePublicId: { type: String, default: "" },
    references: { type: [String], default: [] },
    source: { type: String, default: "" },
    remark: { type: String, default: "" },
    memberStatus: { type: String, default: "Active" },
    movedTo: { type: Array, default: [] },
    sources: { type: [String], default: undefined },
    createdBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  },
  { timestamps: true, autoIndex: false, strict: false }
);

const contactBookWriteSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    mobile: { type: String, required: true, trim: true },
    tags: { type: [String], default: [] },
    namesSeen: { type: [String], default: [] },
    registrationCount: { type: Number, default: 0 },
  },
  { timestamps: true, autoIndex: false, strict: false }
);

// the same fields in the other app's name for the "note" column
const NOTE_FIELD = { lr: "sourceNote", cl: "source", creator: "source", cafe: "source" };

// -> { blocked: true } | { created: true } | { merged: true }
const writeToSystem = async (target, inc, adminId = null) => {
  if (target === "sparkle") {
    throw new AppError("Contacts cannot be imported into Sparkle from here. Sparkle contacts come from its own form.", 400);
  }
  if (target === SELF || !REMOTES.includes(target)) throw new AppError("Invalid Source.", 400);
  if (!isConfigured(target)) {
    throw new AppError(
      `${LABEL[target]} database is not connected. Add its MONGO address to the .env of this app and restart the server.`,
      400
    );
  }
  const connection = await getConnection(target);
  const isLr = target === "lr";

  const Model = isLr
    ? connection.models.ContactWrite || connection.model("ContactWrite", contactBookWriteSchema, "contactbooks")
    : connection.models.MemberWrite || connection.model("MemberWrite", memberWriteSchema, "members");

  if (!isLr) {
    const Blocked =
      connection.models.BlockedRead ||
      connection.model("BlockedRead", new mongoose.Schema({ mobileNumber: String }, { strict: false, autoIndex: false }), "blockedpeople");
    if (await Blocked.exists({ mobileNumber: `91${inc.mobile}` })) return { blocked: true };
  }

  const note = NOTE_FIELD[target];
  const findQuery = isLr ? { mobile: inc.mobile } : { mobile: inc.mobile, mobileStatus: "valid" };
  let doc = await Model.findOne(findQuery);

  if (!doc) {
    const base = {
      name: inc.name,
      mobile: inc.mobile,
      email: inc.email || "",
      profession: inc.profession || "",
      companyName: inc.companyName || "",
      area: inc.area || "",
      city: inc.city || "",
      state: inc.state || "",
      designation: inc.designation || "",
      address: inc.address || "",
      instagramId: inc.instagramId || "",
      relationship: inc.relationship === "Couple" ? "Couple" : "Single",
      spouseName: inc.spouseName || "",
      spouseMobile: inc.spouseMobile || "",
      spouseInstagramId: inc.spouseInstagramId || "",
      spouseProfession: inc.spouseProfession || "",
      profileImage: inc.profileImage || "",
      spouseProfileImage: inc.spouseProfileImage || "",
      references: inc.references || [],
      remark: inc.remark || "",
      memberStatus: inc.memberStatus === "Inactive" ? "Inactive" : "Active",
      [note]: inc.source || "",
    };
    try {
      if (isLr) await Model.create({ ...base, tags: ["lr"], namesSeen: [inc.name] });
      else await Model.create({ ...base, sources: [target], createdBy: adminId || null });
      return { created: true };
    } catch (error) {
      if (error.code !== 11000) throw error;
      doc = await Model.findOne(findQuery);
      if (!doc) throw error;
    }
  }

  // Number already there -> merge (names joined, empty fields filled, tag added).
  const set = {};
  const merged = mergeNames(doc.name, inc.name);
  if (merged && merged !== doc.name) set.name = merged;
  FILL_FIELDS.forEach((f) => {
    if (inc[f] && !text(doc[f])) set[f] = inc[f];
  });
  if (inc.source && !text(doc[note])) set[note] = inc.source;
  if (inc.relationship === "Couple" && doc.relationship !== "Couple") set.relationship = "Couple";
  const refs = toReferenceList([...(doc.references || []), ...(inc.references || [])]);
  if (refs.length !== (doc.references || []).length) set.references = refs;

  if (isLr) {
    if (!(doc.tags || []).includes("lr")) set.tags = [...(doc.tags || []), "lr"];
    if (!(doc.namesSeen || []).some((n) => text(n).toLowerCase() === inc.name.toLowerCase())) {
      set.namesSeen = [...(doc.namesSeen || []), inc.name];
    }
  } else if (doc.sources && doc.sources.length && !doc.sources.includes(target)) {
    set.sources = [...doc.sources, target];
  }

  if (Object.keys(set).length) await Model.updateOne({ _id: doc._id }, { $set: set });
  return { merged: true };
};

// Show a contact that was just saved in another app in THIS Contact Book right
// away (the next sync would bring it anyway). inc = cleaned contact, tag = its app.
const applyIncoming = async (inc, tag) => {
  const existing = await Member.findOne({ mobile: inc.mobile, mobileStatus: "valid" }).lean();
  const plan = planMerge(existing, inc, tag, "");
  if (plan.insert) {
    try {
      await Member.create(plan.insert);
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
    return;
  }
  if (Object.keys(plan.update.set).length) {
    await Member.updateOne({ _id: existing._id }, { $set: plan.update.set });
  }
};

module.exports = {
  SELF,
  LABEL,
  ALL_TAGS,
  REMOTES,
  syncFrom,
  syncAll,
  ensureFresh,
  connectedSystems,
  writeToSystem,
  applyIncoming,
};
