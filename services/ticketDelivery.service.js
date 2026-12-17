// services/ticketDelivery.service.js
//
// Shared "registration complete" delivery pipeline, reused by BOTH
// registration flows exactly as required:
//   - services/bookingTicket.service.js#registerUser        (Private Registration, staff-authenticated)
//   - services/publicRegistration.service.js#registerPublicUser (Public Registration, no-login)
//
// For the ONE exact BookingTicket that was just registered, this:
//   1. Generates that specific person's individual ticket PDF (see
//      services/pdf.service.js) — event image/name, that attendee's own
//      photo/name/phone/email, ticket name, and THIS ticket's own
//      already-existing QR image + ticketNumber (never regenerated,
//      never shared with any other ticket).
//   2. Uploads it via the project's existing Cloudinary utility
//      (utils/cloudinary.util.js — no second storage system) so it gets
//      a public, non-localhost/non-blob URL.
//   3. Persists that URL on this exact ticket (ticketPdfUrl /
//      ticketPdfPublicId).
// (The old "Download Ticket" WhatsApp message was removed: only the PDF is
// generated and saved now.)
//
// ================= BEST-EFFORT, NEVER BLOCKS REGISTRATION =================
// Any failure here (PDF generation or Cloudinary) is caught and only
// logged — never re-thrown — so a PDF/Cloudinary outage can
// never turn an already-successful registration into a failed API
// request for the attendee. registerUser / registerPublicUser continue
// to return exactly as before either way.
const BookingTicket = require("../models/bookingTicket.model");
const Booking = require("../models/booking.model");
const Event = require("../models/event.model");
const TicketType = require("../models/ticketType.model");
const pdfService = require("./pdf.service");

// ================= DELIVER ONE TICKET'S PDF (POST-REGISTRATION) =================
// `ticket` must be the exact, just-saved BookingTicket mongoose document
// (isRegistered: true, attendee already filled in by the caller).
// booking/event/ticketType are looked up fresh here rather than relying
// on whatever the caller may already have populated, so this function
// never depends on — or changes the shape of — whatever the calling
// service returns back through its own API response.
const deliverTicketPdf = async (ticket) => {
  try {
    if (!ticket) {
      return null;
    }

    const [booking, event, ticketType] = await Promise.all([
      Booking.findById(ticket.bookingId),
      Event.findById(ticket.eventId),
      TicketType.findById(ticket.ticketTypeId),
    ]);

    if (!booking || !event || !ticketType) {
      console.error(
        `Ticket PDF delivery skipped for ticket ${ticket.ticketNumber}: missing booking/event/ticketType.`
      );
      return null;
    }

    // ===== 1 & 2. Generate THIS attendee's own PDF, upload it =====
    const upload = await pdfService.generateAndUploadTicketPdf({
      event,
      ticketType,
      booking,
      ticket,
    });

    // ===== 3. Persist the PDF URL on THIS ticket only =====
    await BookingTicket.updateOne(
      { _id: ticket._id },
      {
        $set: {
          ticketPdfUrl: upload.url,
          ticketPdfPublicId: upload.public_id,
        },
      }
    );

    // Reflect on the in-memory document too, so a caller that still
    // holds this same `ticket` reference (and returns it in its API
    // response) sees the freshly generated PDF URL without a re-fetch.
    ticket.ticketPdfUrl = upload.url;
    ticket.ticketPdfPublicId = upload.public_id;

    return upload;
  } catch (error) {
    console.error(
      `Ticket PDF delivery failed for ticket ${ticket?.ticketNumber}:`,
      error
    );
    return null;
  }
};

module.exports = {
  deliverTicketPdf,
};