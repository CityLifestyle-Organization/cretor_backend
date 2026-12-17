const mongoose = require("mongoose");

const eventSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true,
    },
    // Stable, human-readable event identifier used as the prefix for
    // that event's booking numbers (e.g. "EVT001-BK001"). Assigned once,
    // atomically, from the shared EVENT_SEQ counter (see
    // utils/generateEventCode.js) — at creation time for new events via
    // eventService.createEvent, or lazily/self-healingly for pre-existing
    // events that predate this field via eventService.getOrCreateEventCode
    // (called from bookingService.createBooking). Never reassigned once
    // set, so it stays stable for the lifetime of the event.
    // `sparse: true` lets existing documents with no eventCode yet
    // coexist under the `unique` index until they're backfilled.
    // Edition label of this event (e.g. "Parv 6"). Shown in Event History
    // instead of the event title. Optional at schema level so events that
    // existed before this field was added keep working (the UI falls back
    // to the title when it is empty).
    edition: {
      type: String,
      trim: true,
      default: "",
    },
    eventCode: {
      type: String,
      unique: true,
      sparse: true,
      trim: true,
    },
    description: {
      type: String,
      required: true,
    },
    startDateTime: {
      type: Date,
      required: true,
    },
    endDateTime: {
      type: Date,
      required: true,
    },
    venueName: {
      type: String,
      required: true,
      trim: true,
    },
    latitude: {
      type: String,
      required: true,
    },
    longitude: {
      type: String,
      required: true,
    },
    address: {
      type: String,
      required: true,
    },
    // Shown in the WhatsApp invitation ({{8}} Dress Code) and on /ticket.
    dressCode: {
      type: String,
      trim: true,
      default: "Traditional",
    },
    // Optional short Google Maps link for {{11}} Venue Location. When empty,
    // a Google Maps link is built from latitude/longitude instead.
    mapLink: {
      type: String,
      trim: true,
      default: "",
    },
    image: {
      type: String,
      default: "",
    },
    imagePublicId: {
      type: String,
      default: "",
    },
    // ---- Messages & pass design of this event (set in Create / Edit Event, tab 2) ----
    // Every field is OPTIONAL. Blank = what the .env / website already used, so existing
    // events keep working and a new event needs NO code change or restart.
    //
    // For each WhatsApp message: approved template name + language, and "vars" = what
    // {{1}}, {{2}} ... of that template are, in order (comma separated keys, see
    // utils/waTemplateVars.js).
    //   waRegistration* -> "registration received" message after the public form
    //   waInvitation*   -> invitation / pass message (digital pass link)
    //   waReminder*     -> attendance Yes / No reminder
    //   waInviteCard*   -> message sent together with the invitation card (Invite Cards)
    waRegistrationTemplate: { type: String, trim: true, default: "" },
    waRegistrationLanguage: { type: String, trim: true, default: "" },
    waRegistrationVars: { type: String, trim: true, default: "" },
    waInvitationTemplate: { type: String, trim: true, default: "" },
    waInvitationLanguage: { type: String, trim: true, default: "" },
    waInvitationVars: { type: String, trim: true, default: "" },
    waReminderTemplate: { type: String, trim: true, default: "" },
    waReminderLanguage: { type: String, trim: true, default: "" },
    waReminderVars: { type: String, trim: true, default: "" },
    waInviteCardTemplate: { type: String, trim: true, default: "" },
    waInviteCardLanguage: { type: String, trim: true, default: "" },
    waInviteCardVars: { type: String, trim: true, default: "" },
    // More messages (same meaning as above). Rejection / pass-cancel / guest invitation card
    // use the event of the person's pass or edition, else the active event.
    //   waRejection*  -> "Rejected" message to a contact
    //   waPassCancel* -> "Pass cancelled" message
    //   waGuestCard*  -> Guest List -> "Send Invitation Card" message
    waRejectionTemplate: { type: String, trim: true, default: "" },
    waRejectionLanguage: { type: String, trim: true, default: "" },
    waRejectionVars: { type: String, trim: true, default: "" },
    waPassCancelTemplate: { type: String, trim: true, default: "" },
    waPassCancelLanguage: { type: String, trim: true, default: "" },
    waPassCancelVars: { type: String, trim: true, default: "" },
    waGuestCardTemplate: { type: String, trim: true, default: "" },
    waGuestCardLanguage: { type: String, trim: true, default: "" },
    waGuestCardVars: { type: String, trim: true, default: "" },
    // Pass (/ticket) and Yes / No page (/rsvp) pictures. Empty = the website's default.
    //   passBgDesktop / passBgMobile -> background behind the pass (mobile empty = desktop)
    //   passLogo                     -> logo at the top of the pass
    //   passAssociationLogos         -> "In association with" logos strip on the pass
//   passSupporterLogos           -> "Supported by" logos strip on the pass
//   rsvpLogo                     -> logo at the top of the Yes / No page
    eventImages: {
      passBgDesktop: { url: { type: String, default: "" }, publicId: { type: String, default: "" } },
      passBgMobile: { url: { type: String, default: "" }, publicId: { type: String, default: "" } },
      passLogo: { url: { type: String, default: "" }, publicId: { type: String, default: "" } },
      rsvpLogo: { url: { type: String, default: "" }, publicId: { type: String, default: "" } },
      passAssociationLogos: { url: { type: String, default: "" }, publicId: { type: String, default: "" } },
      passSupporterLogos: { url: { type: String, default: "" }, publicId: { type: String, default: "" } },
    },
    termsConditions: {
      type: String,
      required: true,
    },

    videoLinks: [
      {
        type: String,
      },
    ],
    isActive: {
      type: Boolean,
      default: true,
    },
    // Explicit, persisted lifecycle status — separate from `isActive`
    // (which stays a manually-controlled admin flag and is never touched
    // by expiry logic; see changeEventStatus/updateEvent in
    // event.service.js). This field only ever tracks time-based expiry:
    // "Expired" once endDateTime has passed, "Active" otherwise. Kept in
    // sync lazily (no cron/scheduler) — see
    // eventService.syncEventExpiryStatus, called from the read/update
    // paths where an Event is loaded.
    status: {
      type: String,
      enum: ["Active", "Expired"],
      default: "Active",
    },
    // Tracks which Admin created this event. Not required so existing
    // documents created before this field was added continue to work —
    // they simply resolve to createdBy: null / not populated.
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admin",
      default: null,
    },

    // Soft-delete fields, matching the same pattern already used on
    // Booking (isDeleted / deletedAt / deletedBy). Deleting an event
    // never hard-removes the document — see eventService.deleteEvent.
    isDeleted: {
      type: Boolean,
      default: false,
    },
    deletedAt: {
      type: Date,
      default: null,
    },
    deletedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admin",
      default: null,
    },
  },
  {
    timestamps: true,
  }

);

module.exports = mongoose.model("Event", eventSchema);