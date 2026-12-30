// Events where a guest needs only Name + Number, and the pass shows only
// Name, Mobile and Entry Type. Every other event works as before.
const SIMPLE_EVENT_IDS = ["6b3489917dd05303b31fba0b"]; // New Year's Eve Sufi Night with ISHQ

const isSimpleEvent = (id) => SIMPLE_EVENT_IDS.includes(String(id || ""));

module.exports = { isSimpleEvent, SIMPLE_EVENT_IDS };
