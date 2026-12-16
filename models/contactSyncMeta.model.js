const mongoose = require("mongoose");

// Tiny key/value store: e.g. "lastLetsRunSyncAt" = when the Let's Run contacts
// were last copied into the Contact Book.
const contactSyncMetaSchema = new mongoose.Schema(
  { key: { type: String, required: true, unique: true }, value: { type: mongoose.Schema.Types.Mixed, default: null } },
  { timestamps: true }
);

module.exports = mongoose.model("ContactSyncMeta", contactSyncMetaSchema);
