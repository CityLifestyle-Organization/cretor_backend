// utils/migrateInvitesToEvent.js
const InviteGuest = require("../models/inviteGuest.model");
const InviteCardQr = require("../models/inviteCardQr.model");
const InviteDesign = require("../models/inviteDesign.model");
const { getDefaultEvent } = require("./defaultEvent");
const { designKey, guestKey } = require("./inviteEvent");

module.exports = async () => {
  const indexes = await InviteGuest.collection.indexes().catch(() => []);
  if (indexes.some((i) => i.name === "mobileNumber_1" && i.unique)) {
    await InviteGuest.collection.dropIndex("mobileNumber_1");
  }
  await InviteGuest.createIndexes();

  const event = await getDefaultEvent();
  if (!event) return;

  // eventId: null also matches old documents that do not have the field.
  const guests = await InviteGuest.updateMany({ eventId: null }, { $set: { eventId: event._id } });
  await InviteCardQr.updateMany({ eventId: null }, { $set: { eventId: event._id } });

  // The old single designs become this event's designs (only the first time).
  const designs = [
    { oldKey: "default", done: /^event:/, newKey: designKey(event._id) },
    { oldKey: "guest", done: /^guest:/, newKey: guestKey(event._id) },
  ];
  for (const { oldKey, done, newKey } of designs) {
    if (await InviteDesign.exists({ key: done })) continue;
    const old = await InviteDesign.findOne({ key: oldKey }).lean();
    if (!old?.image) continue;
    const { _id, createdAt, updatedAt, __v, ...copy } = old;
    await InviteDesign.create({ ...copy, image: Buffer.from(old.image.buffer || old.image), key: newKey });
  }

  if (guests.modifiedCount) {
    console.log(`Invitation Cards: ${guests.modifiedCount} old guest(s) moved to event "${event.title}".`);
  }
};
