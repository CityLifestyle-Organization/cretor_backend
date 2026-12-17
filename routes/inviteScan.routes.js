const express = require("express");
const router = express.Router();

const { protect } = require("../middlewares/auth.middleware");
const authorize = require("../middlewares/authorize.middleware");
const controller = require("../controllers/inviteScan.controller");

// Same access rule as the normal QR scanner: Admin always, a Checker needs the "QR Pass" permission.
router.use(protect, authorize("admin", "checker", { permission: "QR Pass" }));

router.post("/verify", controller.verify);
router.post("/check-in", controller.checkIn);
router.post("/undo", controller.undo);

module.exports = router;
