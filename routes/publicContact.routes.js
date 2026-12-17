const express = require("express");
const router = express.Router();

const upload = require("../middlewares/upload.middleware");
const publicRateLimit = require("../middlewares/publicRateLimit.middleware");
const CompanyCategory = require("../models/companycategory.model");
const AppError = require("../utils/AppError");
const { isFormOpen } = require("../utils/formSwitch");
const contactService = require("../services/contact.service");
const formLinkService = require("../services/formLink.service");
const contactDuplicateService = require("../services/contactDuplicate.service");
const { sendRegistrationAck } = require("../services/registrationAck.service");
const {
  parseContactFormData,
  createContactValidation,
  validate,
} = require("../validators/contact.validator");

// PUBLIC (no login) contact form, opened at <frontend>/city-lifestyle.
// Same validation + same createContact logic as the admin "Create Contact"
// form; the only differences are: no login, createdBy is empty, the response
// never returns the saved contact, and submissions are rate-limited.

// City Lifestyle app (APP_TAG=creator): ONLY the creator form exists here.
// The Parv form (/form) and its share links are not part of this app.
router.use((req, res, next) => {
  if (require("../config/appTag").APP_TAG === "creator" && req.query.form !== "creator") {
    return res.status(404).json({ success: false, message: "This form is not available." });
  }
  return next();
});

const contactUpload = upload.publicPhotoUpload.fields([
  { name: "profileImage", maxCount: 1 },
  { name: "spouseProfileImage", maxCount: 1 },
]);

// The public form (/form) only offers these two Company Categories, and one
// of them is compulsory. Any other category is refused.
const PUBLIC_CATEGORY_NAMES = [
  /^\s*gen[\s-]*z\s+influencers?\s*$/i,
  /^\s*influencers?\s*(&|and)\s*content\s*creators?\s*$/i,
];

// The /creator page (POST/GET ...?form=creator) has ONE category: "Creator".
// It is created automatically the first time if it does not exist yet.
const CREATOR_CATEGORY_RE = /^\s*creators?\s*$/i;
const isCreatorForm = (req) => req.query.form === "creator";

const findCreatorCategory = async () => {
  const find = async () => {
    const categories = await CompanyCategory.find({ isDeleted: { $ne: true } })
      .select("name")
      .lean();
    return categories.find((c) => CREATOR_CATEGORY_RE.test(c.name || ""));
  };

  let found = await find();
  if (!found) {
    try {
      await CompanyCategory.create({ name: "Creator" });
    } catch (error) {
      // created at the same moment by another request - just read it again
    }
    found = await find();
  }
  return found ? [found] : [];
};

const findPublicCategories = async (creator = false) => {
  if (creator) return findCreatorCategory();

  const categories = await CompanyCategory.find({ isDeleted: { $ne: true } })
    .select("name")
    .lean();
  return PUBLIC_CATEGORY_NAMES.map((re) =>
    categories.find((c) => re.test(c.name || ""))
  ).filter(Boolean);
};

// Category dropdown for the public form (id + name only) - the two allowed categories.
router.get("/categories", async (req, res, next) => {
  try {
    const allowed = await findPublicCategories(isCreatorForm(req));

    return res.status(200).json({ success: true, data: allowed });
  } catch (error) {
    next(error);
  }
});

// Honeypot: real people never fill the hidden `website` field; bots do.
// Pretend success so the bot learns nothing, and save nothing.
const honeypot = (req, res, next) => {
  if (req.body && String(req.body.website || "").trim()) {
    return res.status(201).json({ success: true, message: "Thank you!" });
  }
  return next();
};

// Info for a "Share Form Link" (name + how many places are left), so the
// public page can show the form, or a "closed / full" message.
router.get("/link/:token", async (req, res, next) => {
  try {
    const data = await formLinkService.getPublicInfo(req.params.token);
    return res.status(200).json({ success: true, data });
  } catch (error) {
    next(error);
  }
});

// Per IP per hour. Many people can share ONE IP (venue / office Wi-Fi, mobile
// network), so the old value of 10 would block real guests. Change without a
// code edit: PUBLIC_FORM_LIMIT_PER_HOUR / PUBLIC_FORM_LINK_LIMIT_PER_HOUR in .env.
const envNumber = (name, fallback) => {
  const n = parseInt(process.env[name], 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
const normalLimit = publicRateLimit({
  windowMs: 60 * 60 * 1000,
  max: envNumber("PUBLIC_FORM_LIMIT_PER_HOUR", 100),
});
// One person may fill the form for several people from the same phone, so a
// link (whose quantity is the real limit) gets a higher per-IP allowance.
const linkLimit = publicRateLimit({
  windowMs: 60 * 60 * 1000,
  max: envNumber("PUBLIC_FORM_LINK_LIMIT_PER_HOUR", 300),
});
const rateLimit = (req, res, next) =>
  (req.query.link ? linkLimit : normalLimit)(req, res, next);

// The plain public form (no ?link=<token>) is opened / closed from the admin
// panel (Form Links page -> "Public form /form" switch). A "Share Form Link"
// (?link=<token>) has its own status and is not affected by this switch.
// The /creator form (?form=creator) has its own "creator" switch.
const requireLinkWhileClosed = async (req, res, next) => {
  try {
    // /creator form: opened / closed with its own switch (admin panel -> Contact Book).
    if (isCreatorForm(req)) {
      if (await isFormOpen("creator")) return next();
      return res.status(410).json({
        success: false,
        message: "This form is temporarily closed. Please check back soon.",
      });
    }

    if (req.query.link || (await isFormOpen("contact"))) return next();
    return res.status(410).json({
      success: false,
      message:
        "Registrations are full for this event. Thank you for your interest in Parv - we will meet you at the next event!",
    });
  } catch (error) {
    return next(error);
  }
};

// Tells the public page whether to show the form or the "closed" card.
router.get("/status", async (req, res, next) => {
  try {
    const name = isCreatorForm(req) ? "creator" : "contact";
    return res.status(200).json({ success: true, data: { open: await isFormOpen(name) } });
  } catch (error) {
    return next(error);
  }
});

// Company Category is compulsory on the public form and must be one of the
// two allowed categories (never trusts what the browser sent).
const requirePublicCategory = async (req, res, next) => {
  try {
    const sent = String(req.body.companyCategory || "").trim();
    if (!sent) throw new AppError("Company Category is required.", 400);

    const allowed = await findPublicCategories(isCreatorForm(req));
    if (!allowed.some((c) => String(c._id) === sent)) {
      throw new AppError("Please choose a valid Company Category.", 400);
    }

    delete req.body.professionCategory; // spouse category: not used on this form
    return next();
  } catch (error) {
    return next(error);
  }
};

// /creator form: no Entry Type (always Single = 1 person). Area and Reference
// are optional.
const prepareCreatorForm = (req, res, next) => {
  try {
    if (!isCreatorForm(req)) return next();

    req.body.entryType = "Single";
    delete req.body.persons;

    // City Lifestyle creator form: the Instagram link is COMPULSORY.
    if (require("../config/appTag").APP_TAG === "creator" && !String(req.body.instagramId || "").trim()) {
      throw new AppError("Instagram Link is required.", 400);
    }

    // The shared validator / Contact Book still need a value, so fill a default.
    if (!String(req.body.area || "").trim()) req.body.area = "-";
    if (!Array.isArray(req.body.references) || req.body.references.length === 0) {
      req.body.references = ["City Lifestyle"];
    }

    return next();
  } catch (error) {
    return next(error);
  }
};

// The /creator form never uses a share link (?link=...).
const attachLinkUnlessCreator = (req, res, next) =>
  isCreatorForm(req) ? next() : formLinkService.attachLink(req, res, next);

router.post(
  "/",
  requireLinkWhileClosed,
  rateLimit,
  contactUpload,
  honeypot,
  parseContactFormData,
  prepareCreatorForm,
  // `persons` only means something for Manual (validated 1 - 10 by the
  // validator); for Single / Couple it is ignored.
  (req, res, next) => {
    if (req.body && req.body.entryType !== "Manual") delete req.body.persons;
    next();
  },
  requirePublicCategory,
  attachLinkUnlessCreator, // ?link=<token>: forces the link's name as Reference
  createContactValidation,
  validate,
  // Block List: a blocked number (or blocked spouse number) is STILL saved,
  // so the team can see it in the Guest List "Blocked" tab. It is saved like
  // any other submission (pending, never auto-approved) and gets the normal
  // "Registration received" WhatsApp message + thank-you page. The block /
  // reason stays private.
  async (req, res, next) => {
    try {
      // Same number, OR same full name with a different number.
      const hits = await require("../services/blocklist.service").findBlockedRows(
        [req.body],
        (b) => [b.whatsappNumber, b.spouseMobile],
        (b) => b.fullName
      );
      req.isBlockedSubmission = hits.length > 0;
      return next();
    } catch (error) {
      return next(error);
    }
  },
  async (req, res, next) => {
    try {
      if (isCreatorForm(req)) {
        // /creator form: Contact Book (Member List) ONLY, Source = "City Lifestyle".
        // Nothing is added to the Guest List.
        await formLinkService.saveCreatorToContactBook(req.body, req.files);
      } else if (req.formLink) {
        // Counts one place on the link, then saves in Contact List / Member List.
        await formLinkService.submitThroughLink(req.formLink, req.body, req.files);
      } else {
        // A number that is already in the Guest List is parked in the
        // Guest List "Duplicate" tab (no new row, no pass) - the person
        // still just sees the normal thank-you message.
        const duplicate = await contactDuplicateService.captureIfDuplicate(
          req.body,
          req.files,
          { source: "form" }
        );

        // Public submissions wait for an admin to approve them in Contact List.
        if (!duplicate) {
          try {
            await contactService.createContact(req.body, null, req.files, {
              approvalStatus: "pending",
            });

            // Also save in the Contact Book (Member List) - only if this
            // number is not already there. Never blocks the submit.
            await formLinkService.addToContactBookIfMissing(req.body, null, req.files);
          } catch (error) {
            // Two forms with the SAME new number sent at the same moment: the
            // second one lost the race. It is a duplicate now, so park it in
            // the Duplicate tab instead of showing the person an error.
            const lostRace =
              error?.code === 11000 || /already exists/i.test(error?.message || "");
            const parked = lostRace
              ? await contactDuplicateService.captureIfDuplicate(req.body, req.files, {
                  source: "form",
                })
              : null;
            if (!parked) throw error;
          }
        }
      }

      // "Registration received" WhatsApp message. Fire-and-forget: it never
      // delays or fails the form (errors are logged inside the service).
      // Sent to EVERY submission, blocked numbers included, so a blocked
      // person gets the same reply as everyone else and cannot tell.
      // /creator form: no WhatsApp message is sent.
      if (!isCreatorForm(req)) {
        sendRegistrationAck({
          name: req.body.fullName,
          phone: req.body.whatsappNumber,
          // Link form: the link's name (set by attachLink). Normal form: what they typed.
          references: req.body.references,
        });
      }

      return res.status(201).json({
        success: true,
        message: isCreatorForm(req)
          ? "Thank you! Your details have been received successfully."
          : "Thank you! Your details have been received. Our team will review them and inform you whether your participation in Parv is confirmed.",
      });
    } catch (error) {
      next(error);
    }
  }
);

module.exports = router;