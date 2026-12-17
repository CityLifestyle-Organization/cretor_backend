const mongoose = require("mongoose");
const Event = require("../models/event.model");
const { notRunEvent } = require("../utils/runEvent");
const TicketType = require("../models/ticketType.model");
const Booking = require("../models/booking.model");
const BookingTicket = require("../models/bookingTicket.model");
const ContactEventHistory = require("../models/contactEventHistory.model");
const Contact = require("../models/contact.model");
const uploadImage = require("../utils/localUpload.util");
const deleteLocalFile = require("../utils/deleteLocalFile");
const generateEventCode = require("../utils/generateEventCode");
const { cleanupAfterEventDelete } = require("./eventCleanup.service");
const {
  normalizeVarKeys,
  normalizeTemplateName,
  normalizeLanguageCode,
} = require("../utils/waTemplateVars");

// ================= EVENT EXPIRY STATUS SYNC (NO CRON) =================
// Persists the derived expiry status onto the Event document itself,
// without any scheduler/cron/background job — it is called inline from
// the existing read/update paths below (getEventById, getAllEvents,
// updateEvent), so the stored `status` field self-heals to the correct
// value the next time the event is touched by the app, and the database
// explicitly reflects "Expired" once endDateTime has passed.
//
// Deliberately independent of `isActive`: `isActive` remains a manual
// admin-controlled flag (changed only via changeEventStatus) and is
// never read or written here.
//
// Only issues a write when the stored value actually needs to change,
// so a normal (non-expired) read path costs zero extra writes. Works on
// both a full Mongoose document and a lean object — either way `event`
// is mutated in place so the caller's already-fetched object reflects
// the corrected value immediately, with no second read required.
const syncEventExpiryStatus = async (event) => {
  const expectedStatus =
    event.endDateTime && new Date(event.endDateTime) < new Date()
      ? "Expired"
      : "Active";

  if (event.status === expectedStatus) {
    return event;
  }

  await Event.updateOne({ _id: event._id }, { $set: { status: expectedStatus } });
  event.status = expectedStatus;

  return event;
};

// ================= MESSAGES & PASS DESIGN (per event) =================
// Optional settings of tab 2 in Create / Edit Event (see event.model.js).
// Files come from multer `upload.fields` as { image: [file], passBgDesktop: [file], ... }.
// A body flag  remove<Name>=true  clears one picture (back to the website default).
const EVENT_IMAGE_KEYS = [
  "passBgDesktop",
  "passBgMobile",
  "passLogo",
  "rsvpLogo",
  "passAssociationLogos",
  "passSupporterLogos",
];
const firstFile = (files, key) => (files && files[key] && files[key][0]) || null;

// [field name, label used in an error message]
const WA_TEXT_FIELDS = [
  ["waRegistrationTemplate"],
  ["waRegistrationLanguage"],
  ["waInvitationTemplate"],
  ["waInvitationLanguage"],
  ["waReminderTemplate"],
  ["waReminderLanguage"],
  ["waInviteCardTemplate"],
  ["waInviteCardLanguage"],
  ["waRejectionTemplate"],
  ["waRejectionLanguage"],
  ["waPassCancelTemplate"],
  ["waPassCancelLanguage"],
  ["waGuestCardTemplate"],
  ["waGuestCardLanguage"],
];
const WA_VAR_FIELDS = [
  ["waRegistrationVars", "Registration message variables"],
  ["waInvitationVars", "Invitation message variables"],
  ["waReminderVars", "Reminder message variables"],
  ["waInviteCardVars", "Invitation card message variables"],
  ["waRejectionVars", "Rejection message variables"],
  ["waPassCancelVars", "Pass cancelled message variables"],
  ["waGuestCardVars", "Guest invitation card message variables"],
];

// current = the event's existing values (undefined on create). A field that is not in the
// request keeps its current value, so old clients / old events are never wiped.
const buildWaSettings = (data = {}, current = {}) => {
  const out = {};
  for (const [field] of WA_TEXT_FIELDS) {
    // template name -> lowercase, language -> "en" / "en_US" (no accidental capitals)
    const clean = field.endsWith("Language") ? normalizeLanguageCode : normalizeTemplateName;
    out[field] = data[field] !== undefined ? clean(data[field]) : current[field] || "";
  }
  for (const [field, label] of WA_VAR_FIELDS) {
    out[field] = data[field] !== undefined ? normalizeVarKeys(data[field], label) : current[field] || "";
  }
  return out;
};

// current: the event's existing eventImages (plain object). Returns the new eventImages
// and the old public ids that must be deleted from disk after the save.
const buildEventImages = async (current = {}, files = {}, body = {}) => {
  const next = {};
  const toDelete = [];

  for (const key of EVENT_IMAGE_KEYS) {
    const old = (current && current[key]) || {};
    let entry = { url: old.url || "", publicId: old.publicId || "" };

    const file = firstFile(files, key);
    const remove = String(body[`remove${key[0].toUpperCase()}${key.slice(1)}`] || "") === "true";

    if (file) {
      const uploaded = await uploadImage(file, "event-management/events");
      if (entry.publicId) toDelete.push(entry.publicId);
      entry = { url: uploaded.url, publicId: uploaded.public_id };
    } else if (remove) {
      if (entry.publicId) toDelete.push(entry.publicId);
      entry = { url: "", publicId: "" };
    }
    next[key] = entry;
  }
  return { eventImages: next, toDelete };
};

// Create Event
exports.createEvent = async (data, files, adminId) => {
  const file = firstFile(files, "image");
  let imageUrl = "";
  let imagePublicId = "";

  if (file) {
    const uploadedImage = await uploadImage(
      file,
      "event-management/events"
    );

    imageUrl = uploadedImage.url;
    imagePublicId = uploadedImage.public_id;
  }

  // Assigned once, atomically, and never changed afterward — see
  // eventCode's comment in event.model.js.
  const eventCode = await generateEventCode();

  // Validated BEFORE anything is saved, so a typo in a variable list is shown to the admin.
  const waSettings = buildWaSettings(data);
  const { eventImages } = await buildEventImages({}, files, data);

  const event = await Event.create({
    title: data.title,
    edition: data.edition,
    description: data.description,
    startDateTime: data.startDateTime,
    endDateTime: data.endDateTime,
    venueName: data.venueName,
    latitude: data.latitude,
    longitude: data.longitude,
    address: data.address,
    termsConditions: data.termsConditions,
    dressCode: (data.dressCode || "").trim() || "Traditional",
    mapLink: (data.mapLink || "").trim(),
    videoLinks: data.videoLinks ? JSON.parse(data.videoLinks) : [],
    image: imageUrl,
    imagePublicId: imagePublicId,
    ...waSettings,
    eventImages,
    createdBy: adminId || null,
    eventCode,
    // Written explicitly (not left to the schema default alone) so every
    // new event is guaranteed to have this field stored in MongoDB from
    // the moment it's created, regardless of the schema default.
    isDeleted: false,
  });

  return event;
};

// ================= GET OR CREATE EVENT CODE (LEGACY BACKFILL) =================
// Only relevant for events created before the eventCode field existed.
// Every event created via createEvent() above already has one. Called
// from bookingService.createBooking right before generating that
// booking's number, so a legacy event's code is assigned lazily, exactly
// once, the first time someone books it after this change is deployed.
//
// Concurrency-safe: if two bookings for the same legacy event are being
// created at the same moment, both may generate a candidate code, but
// only one findOneAndUpdate can match `eventCode: { $exists: false }` and
// actually persist it — the loser simply re-reads whichever code won and
// uses that instead, so the event can never end up stamped with two
// different codes. `eventDoc` is a Mongoose document from within the
// caller's transaction; passing the same `session` keeps this update
// inside that same transaction.
exports.getOrCreateEventCode = async (eventDoc, session) => {
  if (eventDoc.eventCode) {
    return eventDoc.eventCode;
  }

  const candidateCode = await generateEventCode(session);

  const updated = await Event.findOneAndUpdate(
    { _id: eventDoc._id, eventCode: { $exists: false } },
    { $set: { eventCode: candidateCode } },
    { new: true, session }
  );

  if (updated) {
    eventDoc.eventCode = updated.eventCode;
    return updated.eventCode;
  }

  // Someone else won the race between our read and this update — use
  // the code they set instead of the one we generated (which is simply
  // left unused, same as any other rolled-back counter increment).
  const existing = await Event.findById(eventDoc._id)
    .select("eventCode")
    .session(session);

  eventDoc.eventCode = existing.eventCode;
  return existing.eventCode;
};

// Get Event By Id
exports.getEventById = async (id) => {
  const event = await Event.findOne({ _id: id, isDeleted: { $ne: true } })
    .populate("createdBy", "name")
    .lean();

  if (!event) {
    return null;
  }

  await syncEventExpiryStatus(event);

  const tickets = await TicketType.find(
    { eventId: id, isDeleted: false },
    { ticketName: 1, _id: 0 }
  );

  return {
    ...event,
    ticketTypes: tickets.map((ticket) => ticket.ticketName),
  };
};

// Get All Events
exports.getAllEvents = async (query) => {
  const page = parseInt(query.page) || 1;
  const limit = parseInt(query.limit) || 10;
  const search = query.search || "";

  const filter = { isDeleted: { $ne: true } };

  // "Let's Run" events only appear on the Add Event page (includeRun=true) so
  // they can be created / edited. Every dropdown and report asks without it.
  if (String(query.includeRun) !== "true") {
    filter.$and = [notRunEvent()];
  }

  if (search) {
    filter.title = {
      $regex: search,
      $options: "i",
    };
  }

  const total = await Event.countDocuments(filter);

  const events = await Event.find(filter)
    .populate("createdBy", "name")
    .sort({ createdAt: -1 })
    .skip((page - 1) * limit)
    .limit(limit);

  // Self-heals each event's persisted `status` before returning — see
  // syncEventExpiryStatus. Does not touch isActive.
  await Promise.all(events.map((event) => syncEventExpiryStatus(event)));

  return {
    success: true,
    message: "Events fetched successfully.",
    data: events,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
  };
};

// Update Event
exports.updateEvent = async (id, data, files) => {
  const file = firstFile(files, "image");
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new Error("Invalid Event ID");
  }

  const event = await Event.findOne({ _id: id, isDeleted: { $ne: true } });

  if (!event) {
    throw new Error("Event not found");
  }

  let imageUrl = event.image;
  let imagePublicId = event.imagePublicId;

  const waSettings = buildWaSettings(data, event.toObject());
  const { eventImages, toDelete } = await buildEventImages(
    event.eventImages ? event.eventImages.toObject?.() || event.eventImages : {},
    files,
    data
  );

  if (file) {
    const uploadedImage = await uploadImage(
      file,
      "event-management/events"
    );

    imageUrl = uploadedImage.url;
    imagePublicId = uploadedImage.public_id;
  }

  // isActive is intentionally left untouched here — it is only ever
  // changed through changeEventStatus. This guarantees that editing an
  // event that is already expired/inactive can never flip it back to
  // Active as a side effect of the update.
  const updatedEvent = await Event.findByIdAndUpdate(
    id,
    {
      title: data.title,
      edition: data.edition !== undefined ? data.edition : event.edition,
      description: data.description,
      startDateTime: data.startDateTime,
      endDateTime: data.endDateTime,
      venueName: data.venueName,
      latitude: data.latitude,
      longitude: data.longitude,
      address: data.address,
      termsConditions: data.termsConditions,
      dressCode:
        data.dressCode !== undefined
          ? (data.dressCode || "").trim() || "Traditional"
          : event.dressCode,
      mapLink: data.mapLink !== undefined ? (data.mapLink || "").trim() : event.mapLink,
      videoLinks: data.videoLinks
        ? JSON.parse(data.videoLinks)
        : event.videoLinks,
      image: imageUrl,
      imagePublicId: imagePublicId,
      ...waSettings,
      eventImages,
    },
    {
      new: true,
      runValidators: true,
    }
  ).populate("createdBy", "name");

  // replaced / removed pass pictures are no longer needed
  for (const publicId of toDelete) {
    await deleteLocalFile(publicId);
  }

  // endDateTime may have just changed (earlier or later), so re-resolve
  // and persist the correct expiry status immediately rather than
  // waiting for the next read.
  await syncEventExpiryStatus(updatedEvent);

  return updatedEvent;
};

// Delete Event
// ================= MANUAL EVENT DELETE (SOFT DELETE - NOTHING ELSE IS REMOVED) =================
// Only ever called from eventController.deleteEvent (an Admin explicitly
// deletes an Event). The Event is just hidden (isDeleted = true, same
// convention as Contact / Booking); EVERYTHING else is left exactly as it is:
//
//     - Bookings, BookingTickets and TicketTypes
//     - Guest List (Contact) rows, their passes / approval / edition
//     - Contact Book (Member) rows and their "Past: <edition>" tag
//     - Event History rows
//     - Form Links and their progress
//     - every file (QR images, ticket PDFs, photos, event banner)
//
// So no data is lost and nothing needs to be rebuilt. The event no longer
// shows in the Events list / dropdowns and can no longer be picked for new
// records.
exports.deleteEvent = async (id, adminId) => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new Error("Invalid Event ID");
  }

  const event = await Event.findOne({ _id: id, isDeleted: { $ne: true } });

  if (!event) {
    throw new Error("Event not found");
  }

  await Event.updateOne(
    { _id: id },
    {
      $set: {
        isDeleted: true,
        deletedAt: new Date(),
        deletedBy: adminId || null,
        isActive: false,
      },
    }
  );

  return {
    success: true,
    message: "Event deleted successfully.",
    data: {
      filesRemoved: 0,
      historyRowsKept: 0,
      guestListRemoved: 0,
      guestListHidden: 0,
      contactBookCleared: 0,
    },
  };
};

// Change Event Status
exports.changeEventStatus = async (id) => {
  const event = await Event.findOne({ _id: id, isDeleted: { $ne: true } });

  if (!event) {
    throw new Error("Event not found");
  }

  const updatedEvent = await Event.findByIdAndUpdate(
    id,
    {
      isActive: !event.isActive,
    },
    {
      new: true,
      runValidators: false,
    }
  ).populate("createdBy", "name");

  await syncEventExpiryStatus(updatedEvent);

  return {
    success: true,
    message: "Event status updated successfully.",
    data: updatedEvent,
  };
};