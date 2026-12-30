// services/passForm.service.js
//
// Public /form page: Full Name, Number, Entry Type, Reference -> the person is
// saved in the Sufi event's Guest List (approved), the pass is sent at once,
// and the person is added to the Contact Book with the "sufi" tag.
const Contact = require("../models/contact.model");
const Booking = require("../models/booking.model");
const TicketType = require("../models/ticketType.model");
const AppError = require("../utils/AppError");
const Event = require("../models/event.model");
const { SIMPLE_EVENT_IDS } = require("../config/simpleEvents");
const contactService = require("./contact.service");
const { saveToContactBook } = require("./sufiContactBook.service");


// This form is ONLY for the Sufi event, whichever event is active in the dashboard.
const getOpenEvent = async () => {
  const event = await Event.findOne({
    _id: { $in: SIMPLE_EVENT_IDS },
    isActive: true,
    isDeleted: { $ne: true },
  }).lean();
  if (!event || new Date(event.endDateTime) < new Date()) {
    throw new AppError("Registration for this event is closed.", 410);
  }
  return event;
};

// PASS_FORM_TICKET_TYPE_ID in .env wins; otherwise a free ticket of the event,
// otherwise its oldest ticket that still has enough stock.
const pickTicketType = async (eventId, quantity) => {
  const base = { eventId, isDeleted: false, availableCount: { $gte: quantity } };
  const chosen = String(process.env.PASS_FORM_TICKET_TYPE_ID || "").trim();
  if (/^[0-9a-f]{24}$/i.test(chosen)) {
    const ticket = await TicketType.findOne({ ...base, _id: chosen }).lean();
    if (ticket) return ticket;
  }
  return (
    (await TicketType.findOne({ ...base, amount: 0 }).sort({ createdAt: 1 }).lean()) ||
    TicketType.findOne(base).sort({ createdAt: 1 }).lean()
  );
};

const getInfo = async () => {
  const event = await getOpenEvent();
  return { eventTitle: event.title };
};

const ALREADY = {
  status: "already",
  message: "This number is already registered for this event. Our team will help if you have not received your pass.",
};
const PENDING_PASS = {
  status: "received",
  message: "Your details are saved. Our team will send your pass shortly.",
};

// One submission per number at a time (double tap on Submit).
const busy = new Set();

const submit = async ({ fullName, mobile, entryType, persons: quantity, reference }) => {
  if (busy.has(mobile)) throw new AppError("Your form is already being submitted. Please wait.", 429);
  busy.add(mobile);

  try {
    const event = await getOpenEvent();
    const data = {
      fullName,
      whatsappNumber: mobile,
      entryType,
      ...(entryType === "Manual" ? { persons: quantity } : {}),
      references: [reference],
      editionEventId: String(event._id),
    };

    // Ghost List: saved for the team, never gets a pass.
    const blocked = await require("./blocklist.service").findBlockedRows(
      [data],
      (row) => [row.whatsappNumber],
      (row) => row.fullName
    );

    let contact = await Contact.findOne({
      editionEventId: event._id,
      isDeleted: { $ne: true },
      historyOnly: { $ne: true },
      whatsappNumber: { $in: [mobile, `91${mobile}`] },
    });
    const isNew = !contact;

    if (isNew) {
      contact = await contactService.createContact(data, null, {}, {
        approvalStatus: blocked.length ? "pending" : "approved",
      });
    }

    try {
      await saveToContactBook({ fullName, mobile, entryType, references: [reference] });
    } catch (error) {
      console.error("Pass form: could not save to Contact Book:", error.message);
    }

    if (blocked.length) return PENDING_PASS;

    // Existing guests: a pending / rejected one stays for the admin to decide,
    // and one who has a pass does not get a second one.
    if (!isNew && (contact.passSentAt || (contact.approvalStatus || "approved") !== "approved")) {
      return ALREADY;
    }

    const ticket = await pickTicketType(event._id, isNew ? quantity : contact.persons || quantity);
    if (!ticket) {
      console.error(`Pass form: no ticket with enough stock for event ${event._id}`);
      return PENDING_PASS;
    }

    const sent = await contactService.sendPassToContacts(
      { ids: [String(contact._id)], eventId: String(event._id), ticketTypeId: String(ticket._id) },
      null
    );
    if (!sent.data.sent) {
      console.error("Pass form: pass not made:", sent.data.results[0]?.message);
      return PENDING_PASS;
    }

    // The pass link is shown only for a brand new guest. For a number that was
    // already saved it goes to that WhatsApp number only, so nobody can open
    // another person's pass by typing their number.
    let invitationId = "";
    if (isNew) {
      const saved = await Contact.findById(contact._id).select("passBookingId").lean();
      const booking = await Booking.findById(saved.passBookingId).select("invitationId").lean();
      invitationId = booking?.invitationId || "";
    }

    return { status: "pass", message: "Your pass is ready. It is also being sent on WhatsApp.", invitationId };
  } finally {
    busy.delete(mobile);
  }
};

module.exports = { getInfo, submit };