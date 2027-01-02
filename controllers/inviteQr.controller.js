const asyncHandler = require("../utils/asyncHandler");
const service = require("../services/inviteQrSend.service");
const sharp = require("sharp");

exports.list = asyncHandler(async (req, res) => res.json(await service.list(req.query)));

exports.send = asyncHandler(async (req, res) => res.json(await service.send({ ...req.body, eventId: req.query.eventId })));

exports.resetStuck = asyncHandler(async (req, res) => res.json(await service.resetStuck()));

// GET /preview?name=Rahul  -> sample card with a sample QR (JPG)
exports.preview = asyncHandler(async (req, res) => {
  const { name, top, x, size, color } = req.query;
  const png = await service.preview(String(name || "Guest Name").slice(0, 60), {
    topPct: top,
    centerXPct: x,
    fontSizePct: size,
    color,
  }, req.query.eventId);
  const jpg = await sharp(png).flatten({ background: "#ffffff" }).jpeg({ quality: 90 }).toBuffer();
  res.set("Content-Type", "image/jpeg").set("Cache-Control", "no-store").send(jpg);
});