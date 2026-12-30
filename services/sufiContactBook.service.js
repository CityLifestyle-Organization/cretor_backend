// services/sufiContactBook.service.js
//
// Everyone in the Sufi event's Guest List (added by /form, by an admin or by
// import) is also kept in the Contact Book. Its edition tag comes from
// eventTag.service.js.
const Contact = require("../models/contact.model");
const Member = require("../models/member.model");
const { APP_TAG } = require("../config/appTag");
const { SIMPLE_EVENT_IDS } = require("../config/simpleEvents");
const { toLocalMobileNumber } = require("../utils/normalizeMobileNumber");

const TAG = "sufi";

// Never creates a second row for a number and never overwrites saved details.
const saveToContactBook = async ({ fullName, mobile, entryType, references = [] }) => {
  const member = await Member.findOne({ mobile, mobileStatus: "valid" })
    .select("sources references")
    .lean();

  if (!member) {
    await Member.create({
      name: fullName,
      mobile,
      relationship: entryType === "Couple" ? "Couple" : "Single",
      references,
      source: "Sufi",
      sources: [APP_TAG],
    });
    return;
  }

  const sources = member.sources && member.sources.length ? member.sources : [APP_TAG];
  const saved = member.references || [];
  const have = new Set(saved.map((r) => String(r).trim().toLowerCase()));
  await Member.updateOne(
    { _id: member._id },
    {
      $set: {
        sources: [...new Set([...sources.filter((x) => x !== TAG), APP_TAG])],
        references: [...saved, ...references.filter((r) => !have.has(String(r).trim().toLowerCase()))],
      },
    }
  );
};

// Adds the Sufi guests that are not under the Sufi tag yet.
const syncSufiGuests = async () => {
  // Rows saved under the old "Sufi" tab move to this app's own tab.
  await Member.updateMany({ sources: TAG }, { $addToSet: { sources: APP_TAG } });
  await Member.updateMany({ sources: TAG }, { $pull: { sources: TAG } });

  const guests = await Contact.find({
    editionEventId: { $in: SIMPLE_EVENT_IDS },
    isDeleted: { $ne: true },
    historyOnly: { $ne: true },
  })
    .select("fullName whatsappNumber entryType relationship references")
    .lean();
  if (!guests.length) return;

  const tagged = new Set(await Member.distinct("mobile", { mobileStatus: "valid" }));

  for (const guest of guests) {
    const mobile = toLocalMobileNumber(guest.whatsappNumber);
    if (!mobile || tagged.has(mobile)) continue;
    try {
      await saveToContactBook({
        fullName: guest.fullName,
        mobile,
        entryType: guest.entryType || guest.relationship,
        references: guest.references || [],
      });
      tagged.add(mobile);
    } catch (error) {
      console.error(`Sufi Contact Book: ${guest.fullName}:`, error.message);
    }
  }
};

module.exports = { saveToContactBook, syncSufiGuests };
