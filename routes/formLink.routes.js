const express = require("express");
const router = express.Router();

const { protect } = require("../middlewares/auth.middleware");
const asyncHandler = require("../utils/asyncHandler");
const authorize = require("../middlewares/authorize.middleware");
const formLinkService = require("../services/formLink.service");
const formSwitch = require("../utils/formSwitch");

// Admin side of "Share Form Link" (Contact List / Member List).
router.use(protect);

// Open / Close switches of the public forms: { contact: { open }, letsRun: { open } }.
// contact = /form, letsRun = /lets-run. Only an admin can change them.
router.get(
  "/switches",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await formSwitch.getAllSwitches() });
  })
);

router.put(
  "/switches/:name",
  authorize("admin"),
  asyncHandler(async (req, res) => {
    const open = req.body?.open === true;
    await formSwitch.setFormOpen(req.params.name, open, req.user?._id || req.user?.id);
    res.json({
      success: true,
      message: open ? "Form is now open." : "Form is now closed.",
      data: await formSwitch.getAllSwitches(),
    });
  })
);

router.get(
  "/",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await formLinkService.listFormLinks(req.query) });
  })
);

router.post(
  "/",
  asyncHandler(async (req, res) => {
    const data = await formLinkService.createFormLink(req.body, req.user?.id);
    res.status(201).json({ success: true, message: "Form link created.", data });
  })
);

// Excel of everyone who filled this link.
router.get(
  "/:id/export",
  asyncHandler(async (req, res) => {
    await formLinkService.exportFormLinkEntries(req.params.id, res);
  })
);

router.put(
  "/:id",
  asyncHandler(async (req, res) => {
    const data = await formLinkService.updateFormLink(req.params.id, req.body);
    res.json({ success: true, message: "Form link updated.", data });
  })
);

router.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    await formLinkService.deleteFormLink(req.params.id);
    res.json({ success: true, message: "Form link deleted." });
  })
);

module.exports = router;