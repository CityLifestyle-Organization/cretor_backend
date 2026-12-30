const FormSetting = require("../models/formSetting.model");
const AppError = require("./AppError");

// Open / close switch of the public forms, set from the admin panel (no code
// change, no restart).
//   contact -> /form        (the plain form; "Share Form Link" links have their own status)
//   creator -> /creator     (the City Lifestyle creator form)
// Until the admin touches a switch, the default below is used:
//   contact : open   (PUBLIC_FORM_OPEN=false in .env makes the default closed)
//   creator : open   (CREATOR_FORM_OPEN=false in .env makes the default closed)
const FORMS = {
  pass: {
    key: "passForm",
    defaultOpen: () => String(process.env.PASS_FORM_OPEN || "").trim().toLowerCase() !== "false",
  },
  contact: {
    key: "contactForm",
    defaultOpen: () => String(process.env.PUBLIC_FORM_OPEN || "").trim().toLowerCase() !== "false",
  },
  creator: {
    key: "creatorForm",
    defaultOpen: () => String(process.env.CREATOR_FORM_OPEN || "").trim().toLowerCase() !== "false",
  },
};

const formOf = (name) => {
  const form = FORMS[name];
  if (!form) throw new AppError("Unknown form.", 400);
  return form;
};

const isFormOpen = async (name) => {
  const form = formOf(name);
  const row = await FormSetting.findOne({ key: form.key }).lean();
  return row ? row.open === true : form.defaultOpen();
};

const setFormOpen = async (name, open, adminId = null) => {
  const form = formOf(name);
  await FormSetting.updateOne(
    { key: form.key },
    { $set: { open: open === true, updatedBy: adminId || null } },
    { upsert: true }
  );
  return open === true;
};

const getAllSwitches = async () => {
  const result = {};
  for (const name of Object.keys(FORMS)) result[name] = { open: await isFormOpen(name) };
  return result;
};

module.exports = { isFormOpen, setFormOpen, getAllSwitches, FORM_NAMES: Object.keys(FORMS) };