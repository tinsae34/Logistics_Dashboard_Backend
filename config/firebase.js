const admin = require("firebase-admin");

let serviceAccount;
const firebaseKeyEnv = process.env.FIREBASE_KEY;

if (firebaseKeyEnv) {
  try {
    serviceAccount = JSON.parse(firebaseKeyEnv);
  } catch (err) {
    console.error("⚠️ Failed to parse FIREBASE_KEY env var:", err.message);
    serviceAccount = require("../firebase-key.json");
  }
} else {
  serviceAccount = require("../firebase-key.json");
}

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
});

module.exports = admin;
