const admin = require("../config/firebase");

/**
 * Send an FCM push notification.
 */
const sendPushNotification = async (token, title, body, data = {}) => {
  if (!token) return;
  const message = {
    notification: { title, body },
    data: data,
    token: token,
  };

  try {
    await admin.messaging().send(message);
    console.log("🚀 Push notification sent successfully");
  } catch (error) {
    console.error("❌ FCM Error:", error);
  }
};

module.exports = { sendPushNotification };
