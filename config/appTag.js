// config/appTag.js
//
// WHICH app is this backend?  (set APP_TAG in .env)
//
//   APP_TAG=cl        Parv              (default - the existing app, nothing to change)
//   APP_TAG=creator   City Lifestyle    (the new, separate City Lifestyle app)
//
// The tag decides:
//   - which tag a contact created in THIS app gets in the Contact Book
//   - which other apps are read (every other tag = another app's database)
const VALID = ["cl", "creator", "lr", "cafe", "sparkle"];
const raw = String(process.env.APP_TAG || "creator").trim().toLowerCase();
const APP_TAG = VALID.includes(raw) ? raw : "cl";

module.exports = { APP_TAG, VALID };
