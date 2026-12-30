// Event (edition) tags of the Contact Book. A contact gets the tag of every
// edition whose Guest List has the same mobile number. Computed from the Guest
// List, so old data is tagged too.
const Contact = require("../models/contact.model");
const { toLocalMobileNumber } = require("../utils/normalizeMobileNumber");

const getEventTags = async () => {
  const names = await Contact.distinct("editionName", { isDeleted: { $ne: true } });
  return names.filter(Boolean).sort((a, b) => a.localeCompare(b));
};

// Adds the numbers of the picked tags to the list filters. Several tags are
// joined with "|~|"; a contact with ANY of them matches.
const withEventTag = async (query = {}) => {
  if (!query.eventTag) return query;
  const numbers = await Contact.distinct("whatsappNumber", {
    editionName: { $in: String(query.eventTag).split("|~|").filter(Boolean) },
    isDeleted: { $ne: true },
  });
  return { ...query, eventTagMobiles: numbers.map(toLocalMobileNumber).filter(Boolean) };
};

const attachEventTags = async (members) => {
  const mobiles = members.map((m) => String(m.mobile || "").trim()).filter(Boolean);
  if (!mobiles.length) return;
  const rows = await Contact.find({
    whatsappNumber: { $in: mobiles.flatMap((n) => [n, `91${n}`, `+91${n}`]) },
    isDeleted: { $ne: true },
  })
    .select("whatsappNumber editionName")
    .lean();

  const byMobile = new Map();
  rows.forEach((row) => {
    if (!row.editionName) return;
    const key = toLocalMobileNumber(row.whatsappNumber);
    byMobile.set(key, (byMobile.get(key) || new Set()).add(row.editionName));
  });
  members.forEach((m) => {
    m.eventTags = [...(byMobile.get(String(m.mobile || "").trim()) || [])];
  });
};

module.exports = { getEventTags, withEventTag, attachEventTags };