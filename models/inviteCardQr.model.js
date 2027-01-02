const mongoose = require("mongoose");

// "Invitation QR Cards": ONE unique QR per guest of the Invitation Cards list
// (InviteGuest). qrValue is what is printed in the QR under the card: a random
// 8-digit number (same style as a pass Invitation ID, so the existing gate
// scanner reads it). A re-send re-uses the SAME QR.
const inviteCardQrSchema = new mongoose.Schema(
  {
    qrValue: { type: String, required: true, unique: true, index: true },

    sourceType: { type: String, enum: ["inviteGuest"], default: "inviteGuest" },
    sourceId: { type: mongoose.Schema.Types.ObjectId, required: true },

    // The guest's event.
    eventId: { type: mongoose.Schema.Types.ObjectId, ref: "Event", default: null, index: true },

    // Copied from the guest so the scanner can show who is entering.
    name: { type: String, default: "", trim: true },
    mobileNumber: { type: String, default: "", trim: true },

    // sending status of the QR card (this feature only)
    status: {
      type: String,
      enum: ["pending", "sending", "sent", "failed"],
      default: "pending",
      index: true,
    },
    error: { type: String, default: "" },
    attempts: { type: Number, default: 0 },
    sentAt: { type: Date, default: null },
    cardUrl: { type: String, default: "" },

    // gate scan
    scannedAt: { type: Date, default: null },
    // how many people came in on this scan (chosen by staff in the app: 1, 2, 3 ...)
    guestsCount: { type: Number, default: 0 },
    scannedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  },
  { timestamps: true }
);

inviteCardQrSchema.index({ sourceType: 1, sourceId: 1 }, { unique: true });

module.exports = mongoose.model("InviteCardQr", inviteCardQrSchema);
