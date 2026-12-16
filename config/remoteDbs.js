// config/remoteDbs.js
//
// Every app has its OWN database. Each app opens extra (read) connections to the
// OTHER apps so that the Contact Book of each app shows the data of all of them.
//
//   tag "cl"      = Parv             .env key  PARV_MONGO_URI
//   tag "creator" = City Lifestyle   .env key  CITY_LIFESTYLE_MONGO_URI
//   tag "lr"      = Let's Run        .env key  LETS_RUN_MONGO_URI
//   tag "cafe"    = Achieve          .env key  CAFE_LAUNCHING_MONGO_URI
//   tag "sparkle" = Sparkle          .env key  SPARKLE_MONGO_URI
//
// Put the addresses of the OTHER apps in .env (never the address of the app itself).
// An address that is not set -> that app is simply not shown (everything else works).
// A connection is opened on first use (not at start-up): a wrong address never stops the server.
const mongoose = require("mongoose");

const ENV_KEY = {
  cl: "PARV_MONGO_URI",
  creator: "CITY_LIFESTYLE_MONGO_URI",
  lr: "LETS_RUN_MONGO_URI",
  cafe: "CAFE_LAUNCHING_MONGO_URI",
  sparkle: "SPARKLE_MONGO_URI",
};

const LABEL = { cl: "Parv", creator: "City Lifestyle", lr: "Let's Run", cafe: "Achieve", sparkle: "Sparkle" };

const promises = {};

const isConfigured = (key) => Boolean(String(process.env[ENV_KEY[key]] || "").trim());

const getConnection = (key) => {
  if (!ENV_KEY[key] || !isConfigured(key)) return null;

  if (!promises[key]) {
    const connection = mongoose.createConnection(process.env[ENV_KEY[key]], {
      serverSelectionTimeoutMS: 8000,
    });
    promises[key] = connection
      .asPromise()
      .then(() => {
        console.log(`[${key}] connected: ${connection.host}/${connection.name}`);
        return connection;
      })
      .catch((error) => {
        promises[key] = null; // try again next time
        throw error;
      });
  }
  return promises[key];
};

module.exports = { getConnection, isConfigured, ENV_KEY, LABEL };
