const express = require("express");
const router = express.Router();

const { protect } = require("../middlewares/auth.middleware");
const authorize = require("../middlewares/authorize.middleware");
const controller = require("../controllers/inviteQr.controller");

// Admin only.
router.use(protect, authorize("admin"));

router.get("/", controller.list);
router.get("/preview", controller.preview);
router.post("/send", controller.send);
router.post("/reset-stuck", controller.resetStuck);

module.exports = router;
