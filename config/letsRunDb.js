// config/letsRunDb.js
//
// Let's Run has its OWN database. The City Lifestyle Contact Book shows the Let's
// Run contacts too, so a SECOND (read-only) connection is opened to the Let's Run
// database (collection "contactbooks").
//
// .env:
//   LETS_RUN_MONGO_URI=mongodb+srv://user:pass@cluster/<lets-run-db-name>
//
// Not set  -> the Let's Run part is switched off, City Lifestyle works as before.
// Opened on first use (not at start-up): a wrong address never stops the server.
const mongoose = require("mongoose");

let connectionPromise = null;

const isLetsRunConfigured = () => Boolean(String(process.env.LETS_RUN_MONGO_URI || "").trim());

const getLetsRunConnection = () => {
  if (!isLetsRunConfigured()) return null;

  if (!connectionPromise) {
    const connection = mongoose.createConnection(process.env.LETS_RUN_MONGO_URI, {
      serverSelectionTimeoutMS: 8000,
    });
    connectionPromise = connection
      .asPromise()
      .then(() => {
        console.log(`[lets-run] connected: ${connection.host}/${connection.name}`);
        return connection;
      })
      .catch((error) => {
        connectionPromise = null; // try again next time
        throw error;
      });
  }
  return connectionPromise;
};

module.exports = { getLetsRunConnection, isLetsRunConfigured };
