const mongoose = require("mongoose");

// One row per public form that the admin can open / close from the panel
// (key "contactForm" = /form, "letsRunForm" = /lets-run). No row yet = the
// default of utils/formSwitch.js applies.
const formSettingSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, trim: true },
    open: { type: Boolean, required: true },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Admin", default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model("FormSetting", formSettingSchema);