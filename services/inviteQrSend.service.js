// services/inviteQrSend.service.js
//
// "Invitation QR Cards": sends each guest of the Invitation Cards list the
// invitation card (name on it) with THEIR unique QR under it, on WhatsApp.
// The normal Invitation Cards sending is not touched - this is a separate
// feature with its own send button / status.
//
// .env:
//   CHATBOX_INVITE_QR_CARD_TEMPLATE_NAME      approved image-header template, body {{1}} = guest name
//                                             (falls back to CHATBOX_INVITE_CARD_TEMPLATE_NAME)
//   CHATBOX_INVITE_QR_CARD_TEMPLATE_LANGUAGE  default: CHATBOX_INVITE_CARD_TEMPLATE_LANGUAGE or "en"
const InviteGuest = require("../models/inviteGuest.model");
const InviteCardQr = require("../models/inviteCardQr.model");
const AppError = require("../utils/AppError");
const uploadToLocal = require("../utils/localUpload.util");
const whatsappService = require("./whatsapp.service");
const { generateCard } = require("./inviteCard.service"); // existing, unchanged
const { getOrCreate } = require("./inviteCardQr.service");
const { resolveInviteEvent, designKey } = require("../utils/inviteEvent");
const { resolveWaVars, DEFAULT_INVITE_CARD_VARS } = require("../utils/waTemplateVars");
const { buildEventVarMap, getEventTemplate } = require("../utils/eventWaVars");
const { buildQrCardPng } = require("../utils/inviteQrStrip");

// The message of the SELECTED EVENT wins (Create / Edit Event -> tab 2 "Invitation card message":
// template, language and variables). It must be an approved image-header template, because the
// card + QR is sent as its header image. Blank on the event = the .env template below.
const getTemplate = async (event) => {
  const own = event ? getEventTemplate(event, "InviteCard") : null;
  if (own) return { name: own.name, language: own.language, event };

  const name = String(
    process.env.CHATBOX_INVITE_QR_CARD_TEMPLATE_NAME || process.env.CHATBOX_INVITE_CARD_TEMPLATE_NAME || ""
  ).trim();
  if (!name) {
    throw new AppError(
      "No template found. Set \"Invitation card message\" in Create / Edit Event (tab 2) with an approved image-header WhatsApp template (or CHATBOX_INVITE_QR_CARD_TEMPLATE_NAME in the backend .env).",
      500
    );
  }
  return {
    name,
    language: String(
      process.env.CHATBOX_INVITE_QR_CARD_TEMPLATE_LANGUAGE || process.env.CHATBOX_INVITE_CARD_TEMPLATE_LANGUAGE || "en"
    ).trim(),
    // Same template as Invite Cards -> same event variables. A separate QR template keeps name only.
    event: String(process.env.CHATBOX_INVITE_QR_CARD_TEMPLATE_NAME || "").trim() ? null : event,
  };
};

const cleanTemplateName = (name) =>
  String(name || "").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, 60) || "Guest";

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/* ------------------------------ list ------------------------------ */
// Guests come from the Invitation Cards list (read only); the QR + QR-send
// status of each is merged in.
const list = async ({ page = 1, limit = 10, search = "", status = "", eventId: picked }) => {
  const p = Math.max(1, Number(page) || 1);
  const l = Math.min(100000, Math.max(1, Number(limit) || 10));

  const eventId = (await resolveInviteEvent(picked))?._id || null;
  const filter = { eventId };
  if (search && String(search).trim()) {
    const s = escapeRegex(String(search).trim());
    filter.$or = [{ name: new RegExp(s, "i") }, { mobileNumber: new RegExp(s) }];
  }

  if (["sending", "sent", "failed", "scanned"].includes(status)) {
    const qrFilter = status === "scanned" ? { scannedAt: { $ne: null } } : { status };
    const ids = await InviteCardQr.find({ eventId, ...qrFilter }).distinct("sourceId");
    filter._id = { $in: ids };
  } else if (status === "pending") {
    const done = await InviteCardQr.find({ eventId, status: { $in: ["sending", "sent", "failed"] } }).distinct("sourceId");
    filter._id = { $nin: done };
  }

  const [guests, total, totalGuests, grouped, scanned] = await Promise.all([
    InviteGuest.find(filter).sort({ createdAt: -1, _id: -1 }).skip((p - 1) * l).limit(l).select("name mobileNumber").lean(),
    InviteGuest.countDocuments(filter),
    InviteGuest.countDocuments({ eventId }),
    InviteCardQr.aggregate([{ $match: { eventId } }, { $group: { _id: "$status", count: { $sum: 1 } } }]),
    InviteCardQr.countDocuments({ eventId, scannedAt: { $ne: null } }),
  ]);

  const qrs = await InviteCardQr.find({ sourceType: "inviteGuest", sourceId: { $in: guests.map((g) => g._id) } }).lean();
  const byGuest = new Map(qrs.map((q) => [String(q.sourceId), q]));

  const items = guests.map((g) => {
    const q = byGuest.get(String(g._id));
    return {
      _id: g._id,
      name: g.name,
      mobileNumber: g.mobileNumber,
      qrValue: q?.qrValue || "",
      status: q?.status || "pending",
      error: q?.error || "",
      sentAt: q?.sentAt || null,
      cardUrl: q?.cardUrl || "",
      scannedAt: q?.scannedAt || null,
      guestsCount: q?.guestsCount || 0,
    };
  });

  const counts = { all: totalGuests, pending: 0, sending: 0, sent: 0, failed: 0, scanned };
  grouped.forEach((g) => {
    counts[g._id] = g.count;
  });
  counts.pending = Math.max(0, totalGuests - counts.sending - counts.sent - counts.failed);

  return { success: true, data: { items, total, page: p, limit: l, counts } };
};

/* ------------------------------ send ------------------------------ */
const sendOne = async (guest, template) => {
  const qr = await getOrCreate({ sourceId: guest._id, eventId: guest.eventId, name: guest.name, mobileNumber: guest.mobileNumber });

  // the existing invitation card (name on the design) ...
  const cardJpg = await generateCard(guest.name, {}, null, designKey(guest.eventId));
  // ... + this guest's unique QR strip under it
  const png = await buildQrCardPng(cardJpg, qr.qrValue);

  const saved = await uploadToLocal(png, "event-management/qr-codes", "image", {
    format: "png",
    public_id: `invite-qr-${guest._id}-${Date.now()}`,
  });

  try {
    await whatsappService.sendMediaTemplateMessage({
      phone: guest.mobileNumber,
      templateName: template.name,
      languageCode: template.language,
      imageUrl: saved.url.replace("/uploads/", "/api/uploads/"),
      bodyParams: buildBodyParams(guest, template),
    });
  } catch (err) {
    err.cardUrl = saved.url;
    throw err;
  }
  return { qr, saved };
};

// {{1}}, {{2}} ... of the template: the variables listed on the event (blank = guest name only).
const buildBodyParams = (guest, template) =>
  template.event
    ? resolveWaVars(
        template.event.waInviteCardVars,
        DEFAULT_INVITE_CARD_VARS,
        buildEventVarMap({ event: template.event, name: cleanTemplateName(guest.name) })
      )
    : [cleanTemplateName(guest.name)];

const processOne = async (id, template) => {
  const guest = await InviteGuest.findById(id).lean();
  if (!guest) return;

  const qrDoc = await InviteCardQr.findOne({ sourceType: "inviteGuest", sourceId: id });
  try {
    const { qr, saved } = await sendOne(guest, template);
    await InviteCardQr.updateOne(
      { _id: qr._id },
      { $set: { status: "sent", error: "", sentAt: new Date(), cardUrl: saved.url }, $inc: { attempts: 1 } }
    );
  } catch (err) {
    const base = String(err?.message || "Failed to send").slice(0, 150);
    const set = { status: "failed", error: err?.cardUrl ? `Card URL: ${err.cardUrl} | ${base}` : base };
    if (err?.cardUrl) set.cardUrl = err.cardUrl;
    const target = qrDoc || (await InviteCardQr.findOne({ sourceType: "inviteGuest", sourceId: id }));
    if (target) await InviteCardQr.updateOne({ _id: target._id }, { $set: set, $inc: { attempts: 1 } });
  }
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let workerRunning = false;

const runQueue = async (ids, template) => {
  if (workerRunning) return;
  workerRunning = true;
  try {
    for (const id of ids) {
      await processOne(id, template);
      await sleep(250); // gentle pace towards the WhatsApp API
    }
  } finally {
    workerRunning = false;
  }
};

// POST /send  { ids?: [], all?: true, includeSent?: false }
const send = async ({ ids, all, includeSent = false, eventId: picked }) => {
  const event = await resolveInviteEvent(picked);
  const template = await getTemplate(event);
  if (workerRunning) throw new AppError("QR cards are already being sent. Please wait for it to finish.", 409);

  const guestFilter = { eventId: event?._id || null };
  if (!all) {
    if (!Array.isArray(ids) || !ids.length) throw new AppError("Select at least one guest.", 400);
    guestFilter._id = { $in: ids };
  }
  const guests = await InviteGuest.find(guestFilter).select("_id name mobileNumber eventId").sort({ createdAt: 1 }).lean();

  // skip guests that already got their QR card (unless includeSent)
  const sentIds = includeSent
    ? []
    : (await InviteCardQr.find({ status: "sent", sourceId: { $in: guests.map((g) => g._id) } }).distinct("sourceId")).map(String);
  const queue = guests.filter((g) => !sentIds.includes(String(g._id)));
  if (!queue.length) throw new AppError("No guests to send (already sent or nothing selected).", 400);

  // mark as "sending" (creates the QR of every guest right now)
  for (const g of queue) {
    const qr = await getOrCreate({ sourceId: g._id, eventId: g.eventId, name: g.name, mobileNumber: g.mobileNumber });
    await InviteCardQr.updateOne({ _id: qr._id }, { $set: { status: "sending", error: "" } });
  }

  runQueue(queue.map((g) => g._id), template).catch((e) => console.error("Invite QR queue crashed:", e));

  return {
    success: true,
    message: `Sending to ${queue.length} guest${queue.length === 1 ? "" : "s"}...`,
    data: { queued: queue.length },
  };
};

const resetStuck = async () => {
  if (workerRunning) return { success: true, data: { reset: 0 } };
  const r = await InviteCardQr.updateMany({ status: "sending" }, { $set: { status: "pending" } });
  return { success: true, data: { reset: r.modifiedCount || 0 } };
};

// A sample card with a SAMPLE QR (not saved anywhere) so the admin can see the layout.
// styleOverride = name position / size / colour the admin is trying in the preview popup.
const preview = async (name, styleOverride = {}, picked) => {
  const key = designKey((await resolveInviteEvent(picked))?._id);
  return buildQrCardPng(await generateCard(name, styleOverride, null, key), "12345678");
};

module.exports = { list, send, resetStuck, preview };