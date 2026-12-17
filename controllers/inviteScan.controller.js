const asyncHandler = require("../utils/asyncHandler");
const service = require("../services/inviteCardQr.service");
const AppError = require("../utils/AppError");

const qrOf = (req) => {
  const v = String(req.body?.qrValue || "").trim();
  if (!/^\d{8}$/.test(v)) throw new AppError("This is not an Invitation card QR.", 400);
  return v;
};

// POST /verify   { qrValue }            -> who is it, is it still valid (nothing is checked in)
exports.verify = asyncHandler(async (req, res) =>
  res.json({ success: true, message: "QR verified successfully", data: await service.verifyInviteQr(qrOf(req)) })
);

// POST /check-in { qrValue, guests }    -> checks in `guests` people (1..5)
exports.checkIn = asyncHandler(async (req, res) =>
  res.json({
    success: true,
    message: "Ticket checked in successfully.",
    data: await service.checkInInviteQr(qrOf(req), req.user._id, req.body?.guests),
  })
);

// POST /undo     { qrValue }            -> staff scanned / counted wrong: scan again
exports.undo = asyncHandler(async (req, res) =>
  res.json({
    success: true,
    message: "Entry reverted. You can scan again with the correct count.",
    data: await service.undoInviteCheckIn(qrOf(req)),
  })
);
