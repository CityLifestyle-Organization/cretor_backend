// config/inviteQr.js
//
// Settings of the "Invitation QR Cards" feature (separate from the normal
// Invitation Cards). The card DESIGN is the same one uploaded in
// Invitation Cards; this feature only adds a unique QR strip below it.
//
// .env (optional):
//   CHATBOX_INVITE_QR_CARD_TEMPLATE_NAME=...     (falls back to CHATBOX_INVITE_CARD_TEMPLATE_NAME)
//   CHATBOX_INVITE_QR_CARD_TEMPLATE_LANGUAGE=en  (falls back to CHATBOX_INVITE_CARD_TEMPLATE_LANGUAGE)
const base = require("./inviteDesign");

module.exports = {
  FONT_FILE: base.FONT_FILE,
  FONT_FAMILY: base.FONT_FAMILY,

  QR: {
    sizePct: 30, // QR size as % of the card WIDTH
    background: "#FFFFFF", // colour of the strip under the card
    textColor: "#333333",
    label: "Scan this QR code at the entry",
  },

  // WhatsApp image width (the card is resized to this width first, then the strip is added)
  SEND_WIDTH: 1080,
};
