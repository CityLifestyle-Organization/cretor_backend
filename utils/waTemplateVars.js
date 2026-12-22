// WhatsApp template variables of an event (City Lifestyle).
//
// A template can have ANY number of variables in ANY order. In Create / Edit Event the
// admin lists, in order, what {{1}}, {{2}}, {{3}} ... of the approved template are, using
// the keys below (comma separated), e.g.
//     name, title, date, time, venueName, mapLink, passLink
// so a new approved template never needs a code change.
//
// Blank list = the DEFAULT order below (exactly what was hard coded before), so every
// existing event keeps working without touching anything.
const AppError = require("./AppError");

const WA_VAR_KEYS = [
  { key: "name", label: "Guest name" },
  { key: "title", label: "Event title" },
  { key: "edition", label: "Edition (e.g. Parv 6)" },
  { key: "editionName", label: "Edition name, else event title" },
  { key: "date", label: "Date 13-12-2026" },
  { key: "longDate", label: "Date 13 December 2026" },
  { key: "time", label: "Start time" },
  { key: "ordinalDate", label: "Date 11th December 2026" },
  { key: "timeRange", label: "Start - end time" },
  { key: "venue", label: "Venue name + address" },
  { key: "venueName", label: "Venue name only" },
  { key: "address", label: "Address only" },
  { key: "mapLink", label: "Google Maps link" },
  { key: "dressCode", label: "Dress code" },
  { key: "passLink", label: "Pass link (/ticket?qr=...)" },
  { key: "invitationId", label: "Invitation ID" },
  { key: "bookingNumber", label: "Booking number" },
  { key: "guests", label: "Number of guests" },
  { key: "invitedBy", label: "Invited by (reference)" },
];

const byLower = new Map(WA_VAR_KEYS.map((v) => [v.key.toLowerCase(), v.key]));

// What each message had hard coded before (used when the event's list is blank).
const DEFAULT_REGISTRATION_VARS = ["name", "invitedBy"]; // original template: {{1}} name {{2}} invited by
const DEFAULT_REGISTRATION_EVENT_VARS = ["name", "title", "invitedBy"]; // event-name template
const DEFAULT_INVITATION_VARS = [
  "name",
  "title",
  "name",
  "guests",
  "date",
  "time",
  "venueName",
  "dressCode",
  "invitationId",
  "passLink",
  "mapLink",
];
const DEFAULT_REMINDER_VARS = ["name", "title", "longDate", "time", "venueName"];
const DEFAULT_INVITE_CARD_VARS = ["name"];
const DEFAULT_REJECTION_VARS = ["name"];
const DEFAULT_PASS_CANCEL_VARS = ["name", "editionName"];
const DEFAULT_GUEST_CARD_VARS = ["name"];

// "Name, title ,date" -> { keys: ["name","title","date"], invalid: [] }
const parseVarKeys = (value) => {
  const keys = [];
  const invalid = [];
  String(value || "")
    .split(/[,\n]+/)
    .map((x) => x.trim())
    .filter(Boolean)
    .forEach((raw) => {
      const key = byLower.get(raw.toLowerCase());
      if (key) keys.push(key);
      else invalid.push(raw);
    });
  return { keys, invalid };
};

// Throws for a typo so the admin sees it when saving the event instead of a failed message.
const normalizeVarKeys = (value, fieldLabel) => {
  const { keys, invalid } = parseVarKeys(value);
  if (invalid.length) {
    throw new AppError(
      `${fieldLabel}: unknown variable "${invalid.join('", "')}". Allowed: ${WA_VAR_KEYS.map((v) => v.key).join(", ")}`,
      400
    );
  }
  return keys.join(", ");
};

// WhatsApp rejects empty variables, line breaks and long space runs.
const cleanValue = (value) =>
  String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/ {2,}/g, " ")
    .trim();

// keysText = the event's "variables" text (blank -> defaults). Returns the body values in order.
// map = { key: value } built by the caller for the message at hand.
const resolveWaVars = (keysText, defaults, map) => {
  const { keys } = parseVarKeys(keysText);
  return (keys.length ? keys : defaults).map((key) => {
    const value = cleanValue(map[key]);
    return value === "" ? "-" : value;
  });
};

// WhatsApp template names are lowercase (a-z, 0-9, _). Whatever is typed (or an old event saved
// with capitals) is turned into that: "Event_Invitation " -> "event_invitation".
const normalizeTemplateName = (value) =>
  String(value || "").trim().replace(/\s+/g, "_").toLowerCase();

// Language code: "EN" / "En" -> "en"; the region part keeps the form WhatsApp needs ("en_us" -> "en_US").
const normalizeLanguageCode = (value) => {
  const raw = String(value || "").trim().replace(/-/g, "_");
  if (!raw) return "";
  const [lang, region, ...rest] = raw.split("_");
  const out = [lang.toLowerCase()];
  if (region) out.push(region.toUpperCase());
  return [...out, ...rest].join("_");
};

module.exports = {
  normalizeTemplateName,
  normalizeLanguageCode,
  WA_VAR_KEYS,
  DEFAULT_REGISTRATION_VARS,
  DEFAULT_REGISTRATION_EVENT_VARS,
  DEFAULT_INVITATION_VARS,
  DEFAULT_REMINDER_VARS,
  DEFAULT_INVITE_CARD_VARS,
  DEFAULT_REJECTION_VARS,
  DEFAULT_PASS_CANCEL_VARS,
  DEFAULT_GUEST_CARD_VARS,
  parseVarKeys,
  normalizeVarKeys,
  resolveWaVars,
};
