// services/inviteCardQr.service.js
//
// The unique QR of every guest of "Invitation QR Cards".
//  - getOrCreate()  : one QR per guest (same QR on a re-send)
//  - isInviteQr / verifyInviteQr / checkInInviteQr / undoInviteCheckIn :
//      called from qr.service.js, so the normal gate scanner works unchanged.
const crypto = require("crypto");
const InviteCardQr = require("../models/inviteCardQr.model");
const Booking = require("../models/booking.model");
const RunRegistration = require("../models/runRegistration.model");
const Event = require("../models/event.model");
const AppError = require("../utils/AppError");

const EIGHT_DIGITS = /^\d{8}$/;
const ALREADY_SCANNED = "This ticket has already been checked in.";

// Radio buttons 1..MAX in the scanner app (the app reads maxGuests from verify).
const MAX_GUESTS = Math.max(1, parseInt(process.env.INVITE_QR_MAX_GUESTS, 10) || 5);

// Unique across bookings, run people AND invite QRs, so the scanner can never
// confuse one kind of QR with another.
const generateQrValue = async () => {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const candidate = String(crypto.randomInt(10000000, 100000000));
    const [invite, run, booking] = await Promise.all([
      InviteCardQr.exists({ qrValue: candidate }),
      RunRegistration.exists({ qrValue: candidate }),
      Booking.exists({ invitationId: candidate }),
    ]);
    if (!invite && !run && !booking) return candidate;
  }
  throw new AppError("Could not generate a unique QR. Please retry.", 500);
};

const getOrCreate = async ({ sourceId, eventId = null, name = "", mobileNumber = "" }) => {
  const key = { sourceType: "inviteGuest", sourceId };

  const existing = await InviteCardQr.findOne(key);
  if (existing) {
    if (existing.name !== name || existing.mobileNumber !== mobileNumber) {
      existing.name = name;
      existing.mobileNumber = mobileNumber;
      await existing.save();
    }
    return existing;
  }

  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return await InviteCardQr.create({ ...key, eventId, name, mobileNumber, qrValue: await generateQrValue() });
    } catch (error) {
      if (error.code !== 11000) throw error;
      const again = await InviteCardQr.findOne(key); // created by a parallel request
      if (again) return again;
    }
  }
  throw new AppError("Could not create the QR for this guest.", 500);
};

/* ----------------------------- scanner side ----------------------------- */

const isInviteQr = async (value) => {
  const v = String(value || "").trim();
  if (!EIGHT_DIGITS.test(v)) return false;
  return Boolean(await InviteCardQr.exists({ qrValue: v }));
};

const testMode = () => String(process.env.QR_TEST_MODE || "").toLowerCase() === "true";

// The QR belongs to its guest's event.
const loadScannable = async (qrValue) => {
  const doc = await InviteCardQr.findOne({ qrValue: String(qrValue).trim() });
  if (!doc) throw new AppError("QR ticket not found.", 404);

  const event = doc.eventId
    ? await Event.findOne({ _id: doc.eventId, isDeleted: { $ne: true } }).lean()
    : await Event.findOne({ isActive: true, isDeleted: { $ne: true } }).sort({ startDateTime: -1 }).lean();
  if (doc.eventId && !event) throw new AppError("The event of this card no longer exists.", 400);

  if (event && !testMode() && event.endDateTime && new Date() > new Date(event.endDateTime)) {
    throw new AppError("This event has ended.", 400);
  }
  return { doc, event };
};

// Same shape the scanner already understands for a booking / run ticket.
const scannerDto = (doc, event, { status, scannedAt }) => ({
  bookingId: null,
  bookingNumber: doc.qrValue,
  ticketId: doc._id,
  ticketNumber: doc.qrValue,
  status,
  isRegistered: true,
  scannedAt: scannedAt || null,
  qrToken: doc.qrValue,
  attendee: { name: doc.name, mobileNumber: doc.mobileNumber, email: "", profileImage: "" },
  isInviteCard: true,
  isGroupEntry: false,
  guests: status === "Used" ? doc.guestsCount || 1 : 1,
  maxGuests: MAX_GUESTS,
  remaining: status === "Used" ? 0 : 1,
  alreadyEntered: 0,
  totalGuests: 1,
  booking: {
    name: doc.name,
    mobileNumber: doc.mobileNumber,
    invitationId: doc.qrValue,
    quantity: status === "Used" ? doc.guestsCount || 1 : 1,
    amount: 0,
    discount: 0,
  },
  event: {
    id: event?._id || null,
    title: event?.title || "Invitation",
    venueName: event?.venueName || "",
    address: event?.address || "",
    startDateTime: event?.startDateTime || null,
    endDateTime: event?.endDateTime || null,
  },
  ticketType: { id: null, ticketName: "Invitation Card", amount: 0 },
});

const verifyInviteQr = async (qrValue) => {
  const { doc, event } = await loadScannable(qrValue);
  if (doc.scannedAt) throw new AppError(ALREADY_SCANNED, 400);
  return scannerDto(doc, event, { status: "Active" });
};

// guests = how many people are entering on this scan (1..MAX_GUESTS)
const checkInInviteQr = async (qrValue, scannedBy, guests = 1) => {
  const count = Number(guests);
  if (!Number.isInteger(count) || count < 1 || count > MAX_GUESTS) {
    throw new AppError(`Select how many people are entering (1 to ${MAX_GUESTS}).`, 400);
  }

  const { doc, event } = await loadScannable(qrValue);

  const scannedAt = new Date();
  // Atomic: two phones scanning the same QR at the same moment -> only one gets in.
  const marked = await InviteCardQr.findOneAndUpdate(
    { _id: doc._id, scannedAt: null },
    { $set: { scannedAt, scannedBy: scannedBy || null, guestsCount: count } },
    { new: true }
  );
  if (!marked) throw new AppError(ALREADY_SCANNED, 400);

  return scannerDto(marked, event, { status: "Used", scannedAt });
};

const undoInviteCheckIn = async (qrValue) => {
  const doc = await InviteCardQr.findOneAndUpdate(
    { qrValue: String(qrValue).trim(), scannedAt: { $ne: null } },
    { $set: { scannedAt: null, scannedBy: null, guestsCount: 0 } },
    { new: true }
  );
  if (!doc) throw new AppError("This ticket is not checked in.", 400);
  return { undone: 1, remaining: 1, alreadyEntered: 0, totalGuests: 1, isGroupEntry: false };
};

module.exports = { MAX_GUESTS, getOrCreate, isInviteQr, verifyInviteQr, checkInInviteQr, undoInviteCheckIn };
