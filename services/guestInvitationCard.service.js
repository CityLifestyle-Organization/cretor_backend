// services/guestInvitationCard.service.js
//
// Guest List -> select guests -> "Send Invitation Card".
// Sends the already-approved WhatsApp template "invition_card_template":
//   image header = the invitation card design with the guest's NAME on it
//   body {{1}}.. = the event's "Guest List invitation card" variables
//                  (Create / Edit Event, tab 2); blank = {{1}} guest name only
// (the same card + template shape the Invitation Cards page uses).
//
// .env (optional - the default is the template name below):
//   CHATBOX_GUEST_INVITE_CARD_TEMPLATE_NAME=invition_card_template
//   CHATBOX_GUEST_INVITE_CARD_TEMPLATE_LANGUAGE=en
const mongoose = require("mongoose");
const sharp = require("sharp");
const Contact = require("../models/contact.model");
const AppError = require("../utils/AppError");
const uploadToLocal = require("../utils/localUpload.util");
const whatsappService = require("./whatsapp.service");
const { generateCard } = require("./inviteCard.service");
const { designKey } = require("../utils/inviteEvent");
const { resolveWaVars, DEFAULT_GUEST_CARD_VARS } = require("../utils/waTemplateVars");
const { buildEventVarMap, getEventTemplate, getEventForPerson } = require("../utils/eventWaVars");

const DEFAULT_TEMPLATE = "invition_card_template";

const getConfig = () => ({
  templateName:
    String(process.env.CHATBOX_GUEST_INVITE_CARD_TEMPLATE_NAME || "").trim() || DEFAULT_TEMPLATE,
  languageCode:
    String(process.env.CHATBOX_GUEST_INVITE_CARD_TEMPLATE_LANGUAGE || "").trim() || "en",
});

// WhatsApp rejects an empty body variable, newlines/tabs, or 4+ spaces in a row.
const cleanName = (name) =>
  String(name || "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, 60) || "Guest";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// POST /api/contacts/send-invitation-card   body: { ids: [...] }
// One guest at a time, so one failure never stops the rest.
const sendInvitationCardsToContacts = async ({ ids }) => {
  const { templateName: envTemplateName, languageCode: envLanguageCode } = getConfig();

  const contactIds = Array.isArray(ids)
    ? [...new Set(ids.map(String))].filter((id) => mongoose.Types.ObjectId.isValid(id))
    : [];

  if (!contactIds.length) {
    throw new AppError("Please select at least one guest.", 400);
  }

  const contacts = await Contact.find({
    _id: { $in: contactIds },
    isDeleted: { $ne: true },
    historyOnly: { $ne: true },
  }).select("fullName whatsappNumber editionEventId passEventId");

  const byId = new Map(contacts.map((c) => [String(c._id), c]));
  const results = [];

  for (const id of contactIds) {
    const contact = byId.get(id);

    if (!contact) {
      results.push({ id, name: "-", status: "failed", message: "Guest not found." });
      continue;
    }

    const base = { id, name: contact.fullName };

    if (!String(contact.whatsappNumber || "").trim()) {
      results.push({ ...base, status: "failed", message: "No WhatsApp number." });
      continue;
    }

    try {
      // Template of the guest's event (Create / Edit Event -> tab 2) wins; blank = .env.
      const event = await getEventForPerson(contact);
      const own = event ? getEventTemplate(event, "GuestCard") : null;
      const templateName = own ? own.name : envTemplateName;
      const languageCode = own ? own.language : envLanguageCode;
      // Variables apply even when the template name is blank on the event
      // (= default template). Blank variables = {{1}} guest name only.
      const bodyParams = event
        ? resolveWaVars(
            event.waGuestCardVars,
            DEFAULT_GUEST_CARD_VARS,
            buildEventVarMap({ event, name: cleanName(contact.fullName) })
          )
        : [cleanName(contact.fullName)];

      // Fixed banner for everyone (e.g. CaratLane x Ratnam). Set
      // CHATBOX_INVITE_FIXED_HEADER_IMAGE_URL; leave it empty to keep the
      // per-guest card with the name written on it.
      const fixedHeader = String(process.env.CHATBOX_INVITE_FIXED_HEADER_IMAGE_URL || "").trim();

      if (fixedHeader) {
        await whatsappService.sendMediaTemplateMessage({
          phone: contact.whatsappNumber,
          templateName,
          languageCode,
          imageUrl: fixedHeader,
          bodyParams,
        });
        results.push({ ...base, status: "sent", message: "Sent." });
        await sleep(250);
        continue;
      }

      // The admin's uploaded design with this guest's name on it (JPG), sent
      // the same way the Invitation Cards page sends it: a JPG <= 1080px.
      const fullJpg = await generateCard(contact.fullName, {}, null, designKey(event?._id));
      const base1080 = sharp(fullJpg).resize({
        width: 1080,
        height: 1080,
        fit: "inside",
        withoutEnlargement: true,
      });

      // JPG is much smaller than PNG: quicker to make and to download.
      const jpg = await base1080.jpeg({ quality: 85 }).toBuffer();

      const saved = await uploadToLocal(jpg, "event-management/qr-codes", "image", {
        format: "jpg",
        public_id: `guest-invite-${contact._id}-${Date.now()}`,
      });

      await whatsappService.sendMediaTemplateMessage({
        phone: contact.whatsappNumber,
        templateName,
        languageCode,
        imageUrl: saved.url.replace("/uploads/", "/api/uploads/"),
        bodyParams,
      });

      results.push({ ...base, status: "sent", message: "Sent." });
    } catch (err) {
      results.push({
        ...base,
        status: "failed",
        message: String(err?.message || "Failed to send.").slice(0, 200),
      });
    }

    await sleep(250); // gentle pace towards the WhatsApp API
  }

  const sent = results.filter((r) => r.status === "sent").length;
  const failed = results.filter((r) => r.status === "failed").length;

  return {
    success: sent > 0,
    message: `Invitation card sent to ${sent} guest${sent === 1 ? "" : "s"}${failed ? `, ${failed} failed` : ""}.`,
    data: { sent, failed, results },
  };
};

module.exports = { sendInvitationCardsToContacts };