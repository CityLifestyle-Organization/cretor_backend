// Builds the { key: value } map a message of ONE event can use (keys: utils/waTemplateVars.js)
// and picks the template of that message: the event's own, otherwise the .env one.
//
//   const map = buildEventVarMap({ event, name, guests, invitationId, ... });
//   resolveWaVars(event.waInvitationVars, DEFAULT_INVITATION_VARS, map)  -> body values in order
const { normalizeTemplateName, normalizeLanguageCode } = require("./waTemplateVars");
const {
  formatEventDate,
  formatEventTime,
  buildInvitationUrl,
  buildVenueLocationUrl,
} = require("./buildInvitationBodyParams");
const { formatEventDate: formatLongDate } = require("./buildReminderBodyParams");

const safeInvitationUrl = (invitationId) => {
  if (!invitationId) return "";
  try {
    return buildInvitationUrl(invitationId);
  } catch (error) {
    return ""; // PUBLIC_INVITE_URL_BASE missing: the message will show "-" instead of failing here
  }
};

const buildEventVarMap = ({
  event = {},
  name = "",
  guests = 1,
  invitationId = "",
  bookingNumber = "",
  invitedBy = "",
} = {}) => {
  const hasStart = Boolean(event.startDateTime);
  const venue = [event.venueName, event.address].filter((x) => x && String(x).trim()).join(", ");
  return {
    name: String(name || "").trim() || "Guest",
    title: String(event.title || "").trim() || "the event",
    edition: String(event.edition || "").trim(),
    editionName: String(event.edition || event.title || "").trim(),
    date: hasStart ? formatEventDate(event.startDateTime) : "",
    longDate: hasStart ? formatLongDate(event.startDateTime) : "",
    time: hasStart ? formatEventTime(event.startDateTime) : "",
    venue,
    venueName: event.venueName || "",
    address: event.address || "",
    mapLink: buildVenueLocationUrl(event) || event.address || "",
    dressCode: event.dressCode || "Traditional",
    passLink: safeInvitationUrl(invitationId),
    invitationId: invitationId ? String(invitationId) : "",
    bookingNumber: bookingNumber ? String(bookingNumber) : "",
    guests: String(guests ?? 1),
    invitedBy: String(invitedBy || ""),
  };
};

// Template of one message of the event. kind = "Registration" | "Invitation" | "Reminder" | "InviteCard".
// Returns { name, language, fromEvent } or null when the event has none (caller uses .env).
const getEventTemplate = (event, kind) => {
  // also cleans events saved earlier with capitals
  const name = normalizeTemplateName(event && event[`wa${kind}Template`]);
  if (!name) return null;
  return {
    name,
    language: normalizeLanguageCode(event[`wa${kind}Language`]) || "en",
    fromEvent: true,
  };
};

// The event a message to a Contact / Crew member is about: the event of their pass or edition,
// otherwise the active (default) event. Never throws (returns null).
// explicitEventId wins (e.g. the pass event read BEFORE a pass is cancelled).
const getEventForPerson = async (person, explicitEventId = null) => {
  try {
    const Event = require("../models/event.model");
    const id =
      explicitEventId || person?.passEventId || person?.editionEventId || person?.eventId || null;
    if (id) {
      const found = await Event.findOne({ _id: id, isDeleted: { $ne: true } }).lean();
      if (found) return found;
    }
    return await require("./defaultEvent").getDefaultEvent();
  } catch (error) {
    console.error("Could not read the event of a message:", error?.message || error);
    return null;
  }
};

module.exports = { buildEventVarMap, getEventTemplate, getEventForPerson };
