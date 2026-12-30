// PUBLIC (no login) "/form": fill it and the pass is made at once.
const express = require("express");
const router = express.Router();

const publicRateLimit = require("../middlewares/publicRateLimit.middleware");
const AppError = require("../utils/AppError");
const { isFormOpen } = require("../utils/formSwitch");
const { toLocalMobileNumber } = require("../utils/normalizeMobileNumber");
const { MAX_PERSONS } = require("../utils/persons");
const passFormService = require("../services/passForm.service");

const requireOpen = async (req, res, next) => {
  try {
    if (await isFormOpen("pass")) return next();
    return next(new AppError("This form is closed.", 410));
  } catch (error) {
    return next(error);
  }
};

const limit = publicRateLimit({
  windowMs: 60 * 60 * 1000,
  max: Number(process.env.PASS_FORM_LIMIT_PER_HOUR) || 60,
});

// Same two choices as the Guest List form for this event.
const REFERENCES = ["ArtBook", "City Lifestyle"];

const clean = (value) => String(value ?? "").replace(/\s+/g, " ").trim();

router.get("/", requireOpen, async (req, res, next) => {
  try {
    return res.json({ success: true, data: await passFormService.getInfo() });
  } catch (error) {
    return next(error);
  }
});

router.post("/", requireOpen, limit, async (req, res, next) => {
  try {
    const body = req.body || {};
    // Honeypot: only bots fill the hidden field.
    if (clean(body.website)) return res.status(201).json({ success: true, data: { status: "received" } });

    const fullName = clean(body.fullName);
    const mobile = toLocalMobileNumber(clean(body.whatsappNumber));
    const entryType = clean(body.entryType);
    const reference = clean(body.reference);
    const typed = Number(body.persons);

    if (!fullName || fullName.length > 80) throw new AppError("Please enter your full name.", 400);
    if (!mobile) throw new AppError("Please enter a valid 10 digit WhatsApp number.", 400);
    if (!["Single", "Couple", "Manual"].includes(entryType)) throw new AppError("Please choose an Entry Type.", 400);
    // Same limit as the Guest List form; PASS_FORM_MAX_PERSONS in .env can lower it.
    const max = Math.min(Number(process.env.PASS_FORM_MAX_PERSONS) || MAX_PERSONS, MAX_PERSONS);
    if (entryType === "Manual" && (!Number.isInteger(typed) || typed < 1 || typed > max)) {
      throw new AppError(`Persons must be a whole number between 1 and ${max}.`, 400);
    }
    const persons = entryType === "Manual" ? typed : entryType === "Couple" ? 2 : 1;
    if (!REFERENCES.includes(reference)) throw new AppError("Please choose a Reference.", 400);

    const data = await passFormService.submit({ fullName, mobile, entryType, persons, reference });
    return res.status(201).json({ success: true, data });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
