// Event (edition) tags of the Contact Book, from ALL apps: City Lifestyle, Parv
// and Achieve Guest Lists + Let's Run registrations (read-only). Another app is
// included only when its Mongo address is set in .env (see config/remoteDbs.js).
const mongoose = require("mongoose");
const { getConnection, isConfigured, LABEL } = require("../config/remoteDbs");

const SELF = require("../config/appTag").APP_TAG;
const REFRESH_MS = 60 * 1000;
const local = (v) => String(v || "").replace(/\D/g, "").slice(-10);
const loose = () => new mongoose.Schema({}, { strict: false, autoIndex: false });
const read = (connection, collection) =>
  connection.models[`Tag_${collection}`] || connection.model(`Tag_${collection}`, loose(), collection);

// [{ name, numbers: [] }] of one app
const readApp = async (tag) => {
  const connection = tag === SELF ? mongoose.connection : await getConnection(tag);
  if (tag !== "lr") {
    const rows = await read(connection, "contacts").aggregate([
      { $match: { isDeleted: { $ne: true }, editionName: { $nin: ["", null] } } },
      { $group: { _id: "$editionName", numbers: { $addToSet: "$whatsappNumber" } } },
    ]);
    return rows.map((r) => ({ name: r._id, numbers: r.numbers }));
  }
  const [rows, events] = await Promise.all([
    read(connection, "runregistrations").aggregate([
      { $match: { status: "registered" } },
      { $group: { _id: "$eventId", numbers: { $addToSet: "$mobileNumber" } } },
    ]),
    read(connection, "events").find({}).select("edition title").lean(),
  ]);
  const names = new Map(events.map((e) => [String(e._id), e.edition || e.title]));
  return rows.map((r) => ({ name: names.get(String(r._id)), numbers: r.numbers }));
};

let cache = null; // { byTag: Map(name -> Set), byMobile: Map(mobile -> Set) }
let loadedAt = 0;
let loading = null;
const saved = {}; // last good data per app, kept if that app cannot be read

const build = async () => {
  const apps = ["cl", "creator", "cafe", "lr"].filter((t) => t === SELF || isConfigured(t));
  await Promise.all(
    apps.map(async (tag) => {
      try {
        saved[tag] = await readApp(tag);
      } catch (error) {
        console.error(`[event-tags] ${LABEL[tag]} skipped:`, error.message);
      }
    })
  );
  const byTag = new Map();
  const byMobile = new Map();
  apps.forEach((tag) => {
    (saved[tag] || []).forEach(({ name, numbers }) => {
      const title = String(name || "").trim();
      if (!title) return;
      numbers.map(local).filter((n) => n.length === 10).forEach((n) => {
        byTag.set(title, (byTag.get(title) || new Set()).add(n));
        byMobile.set(n, (byMobile.get(n) || new Set()).add(title));
      });
    });
  });
  cache = { byTag, byMobile };
  loadedAt = Date.now();
  return cache;
};

const load = () => {
  if (cache && Date.now() - loadedAt < REFRESH_MS) return cache;
  loading = loading || build().finally(() => (loading = null));
  return loading;
};

const getEventTags = async () => [...(await load()).byTag.keys()].sort((a, b) => a.localeCompare(b));

// Several tags are joined with "|~|"; a contact with ANY of them matches.
const withEventTag = async (query = {}) => {
  if (!query.eventTag) return query;
  const { byTag } = await load();
  const numbers = String(query.eventTag).split("|~|").flatMap((t) => [...(byTag.get(t.trim()) || [])]);
  return { ...query, eventTagMobiles: [...new Set(numbers)] };
};

const attachEventTags = async (contacts) => {
  const { byMobile } = await load();
  contacts.forEach((c) => {
    c.eventTags = [...(byMobile.get(local(c.mobile)) || [])];
  });
};

module.exports = { getEventTags, withEventTag, attachEventTags };
