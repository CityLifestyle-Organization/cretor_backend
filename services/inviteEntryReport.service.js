// services/inviteEntryReport.service.js
//
// Entry Report -> "Invitation" tab: every Invitation QR Card that was scanned
// at the gate, with how many people came in on it. Same row shape as the
// Guest / Crew tabs, so the existing table shows it unchanged.
const mongoose = require("mongoose");
const InviteCardQr = require("../models/inviteCardQr.model");
const User = require("../models/user.model");
const Admin = require("../models/admin.model");

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const istStartUtc = (d) => new Date(new Date(d).getTime() - IST_OFFSET_MS);
const istEndUtc = (d) => new Date(istStartUtc(d).getTime() + 24 * 60 * 60 * 1000 - 1);

const escapeRegex = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const toTenDigit = (v) => String(v || "").replace(/\D/g, "").slice(-10);

// Admin sees every scan; a Checker only the scans he did himself (same rule as the other tabs).
const buildFilter = ({ eventId, search, name, mobileNumber, invitationId, startDate, endDate }, currentUser) => {
  const filter = { scannedAt: { $ne: null } };
  // ObjectId (not string): the same filter is used in aggregate().
  if (mongoose.Types.ObjectId.isValid(String(eventId || ""))) {
    filter.eventId = new mongoose.Types.ObjectId(String(eventId));
  }

  if (currentUser && currentUser.role !== "admin") filter.scannedBy = currentUser._id;

  const and = [];
  const text = String(search || "").trim();
  if (text) {
    const rx = new RegExp(escapeRegex(text), "i");
    and.push({ $or: [{ name: rx }, { mobileNumber: rx }, { qrValue: rx }] });
  }
  if (String(name || "").trim()) and.push({ name: new RegExp(escapeRegex(String(name).trim()), "i") });
  if (String(mobileNumber || "").trim()) {
    and.push({ mobileNumber: new RegExp(escapeRegex(toTenDigit(mobileNumber))) });
  }
  if (String(invitationId || "").trim()) and.push({ qrValue: String(invitationId).trim() });
  if (and.length) filter.$and = and;

  // startDate / endDate = "YYYY-MM-DD" (IST) -> the day the QR was scanned
  if (startDate || endDate) {
    filter.scannedAt = { $ne: null };
    const range = {};
    if (startDate) range.$gte = istStartUtc(startDate);
    if (endDate) range.$lte = istEndUtc(endDate);
    filter.$and = [...(filter.$and || []), { scannedAt: range }];
  }
  return filter;
};

const nameMapOf = async (docs) => {
  const ids = [...new Set(docs.map((d) => d.scannedBy).filter(Boolean).map(String))];
  if (!ids.length) return {};
  const [users, admins] = await Promise.all([
    User.find({ _id: { $in: ids } }).select("_id name").lean(),
    Admin.find({ _id: { $in: ids } }).select("_id name").lean(),
  ]);
  const map = {};
  [...users, ...admins].forEach((p) => {
    map[String(p._id)] = p.name;
  });
  return map;
};

const toRow = (d, names) => ({
  _id: d._id,
  profileImage: "",
  bookingId: "-",
  invitationId: d.qrValue,
  ticketId: d.qrValue,
  qrImage: null,
  passUrl: "",
  name: d.name || "-",
  companyName: "",
  mobileNumber: toTenDigit(d.mobileNumber) || "-",
  guests: d.guestsCount || 1, // people who came in on this scan
  passDate: null,
  passDates: [],
  scannedAt: d.scannedAt || null,
  scannedBy: d.scannedBy ? names[String(d.scannedBy)] || "-" : "-",
});

// returns the same { rows, pagination, ... } the other tabs return
const getInviteEntryReport = async (query, currentUser) => {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.max(1, parseInt(query.limit, 10) || 10);
  const filter = buildFilter(query, currentUser);

  const [docs, total, sums] = await Promise.all([
    InviteCardQr.find(filter).sort({ scannedAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    InviteCardQr.countDocuments(filter),
    InviteCardQr.aggregate([{ $match: filter }, { $group: { _id: null, people: { $sum: "$guestsCount" } } }]),
  ]);
  const names = await nameMapOf(docs);

  return {
    rows: docs.map((d) => toRow(d, names)),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    // QRs scanned and total people who entered through them
    summary: { scans: total, people: sums[0]?.people || 0 },
  };
};

const exportInviteEntryReport = async (query, res, currentUser) => {
  const filter = buildFilter(query, currentUser);
  const docs = await InviteCardQr.find(filter).sort({ scannedAt: -1, _id: -1 }).lean();
  const names = await nameMapOf(docs);

  const ExcelJS = require("exceljs");
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Event Management CRM";
  workbook.created = new Date();
  const ws = workbook.addWorksheet("Invitation Entries");

  ws.columns = [
    { header: "Invitation QR ID", key: "id", width: 18 },
    { header: "Name", key: "name", width: 25 },
    { header: "Mobile Number", key: "mobile", width: 18 },
    { header: "People Entered", key: "guests", width: 16 },
    { header: "Scanned By", key: "by", width: 22 },
    { header: "Scanned At", key: "at", width: 24 },
  ];
  ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "1F4E78" } };
  ws.getRow(1).alignment = { vertical: "middle", horizontal: "center" };

  let people = 0;
  docs.forEach((d) => {
    const row = toRow(d, names);
    people += row.guests;
    ws.addRow({
      id: d.qrValue,
      name: row.name,
      mobile: row.mobileNumber,
      guests: row.guests,
      by: row.scannedBy,
      at: d.scannedAt ? new Date(d.scannedAt).toLocaleString("en-GB") : "-",
    });
  });
  const total = ws.addRow({ name: "Total", guests: people });
  total.font = { bold: true };

  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename=InvitationEntries_${Date.now()}.xlsx`);
  await workbook.xlsx.write(res);
  res.end();
};

module.exports = { getInviteEntryReport, exportInviteEntryReport };
