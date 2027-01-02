// utils/inviteEvent.js
// Invitation Cards / Invitation QR Cards are event-wise: each event has its own
// guest list, card design and send status.
const mongoose = require("mongoose");
const Event = require("../models/event.model");
const AppError = require("./AppError");
const { getDefaultEvent } = require("./defaultEvent");

// The event picked in the header (`eventId`), otherwise the default event.
const resolveInviteEvent = async (eventId) => {
  if (!eventId) return getDefaultEvent();
  const event = mongoose.Types.ObjectId.isValid(String(eventId))
    ? await Event.findOne({ _id: eventId, isDeleted: { $ne: true } }).lean()
    : null;
  if (!event) throw new AppError("Event not found. Please select the event again.", 404);
  return event;
};

// Key of an event's card design in InviteDesign.
const designKey = (eventId) => (eventId ? `event:${eventId}` : "default");

// Same for the Guest Card (public /guest-card link).
const guestKey = (eventId) => (eventId ? `guest:${eventId}` : "guest");

module.exports = { resolveInviteEvent, designKey, guestKey };
