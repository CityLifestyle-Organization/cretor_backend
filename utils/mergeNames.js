// utils/mergeNames.js
//
// One name per mobile number in the Contact Book. When the same number comes
// again with a different name, the names are MERGED:
//
//   "Karan"          + "Karan Patel"   -> "Karan Patel"       (fuller name wins)
//   "Mr. Karan"      + "Karan Patel"   -> "Karan Patel"
//   "Karan Patel"    + "karan"         -> "Karan Patel"       (nothing new)
//   "Karan Patel"    + "Ramesh Shah"   -> "Karan Patel / Ramesh Shah"
//   "Karan / Ramesh" + "Ramesh Shah"   -> "Karan / Ramesh Shah"
//
// Pure function (no database): the rule can be changed in this one place.
const MAX_PARTS = 5;
const TITLES = new Set(["mr", "mrs", "ms", "miss", "dr", "shri", "smt", "kum"]);

const clean = (v) => String(v ?? "").replace(/\s+/g, " ").trim();

const key = (v) =>
  clean(v)
    .toLowerCase()
    .replace(/[.,'"()\-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

// words of a name, without titles like "Mr." / "Dr."
const words = (v) => key(v).split(" ").filter((w) => w && !TITLES.has(w));

// every word of `small` is also a word of `big`
const isPartOf = (small, big) => {
  const s = words(small);
  const b = new Set(words(big));
  return s.length > 0 && s.every((w) => b.has(w));
};

const mergeNames = (existingName, incomingName) => {
  const existing = clean(existingName);
  const incoming = clean(incomingName);

  if (!incoming) return existing;
  if (!existing) return incoming;
  if (key(existing) === key(incoming)) return existing;

  const parts = existing.split(/\s*\/\s*/).map(clean).filter(Boolean);

  for (let i = 0; i < parts.length; i += 1) {
    // new name is already inside a saved name -> nothing to add
    if (isPartOf(incoming, parts[i])) return existing;
    // saved name is the shorter version of the new one -> use the fuller one
    if (isPartOf(parts[i], incoming)) {
      parts[i] = incoming;
      return [...new Set(parts)].join(" / ");
    }
  }

  // a really different name -> keep both
  if (parts.length >= MAX_PARTS) return existing;
  return [...parts, incoming].join(" / ");
};

module.exports = { mergeNames };
