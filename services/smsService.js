const axios = require("axios");

const AFRO_TOKEN = process.env.AFRO_TOKEN;
const AFRO_SENDER_ID = process.env.AFRO_SENDER_ID;

/**
 * Send SMS via AfroMessage API.
 * @returns {boolean} true if sent successfully
 */
async function sendSms(phoneNumber, message) {
  try {
    const res = await axios.post(
      "https://api.afromessage.com/api/send",
      {
        callback: "YOUR_CALLBACK",
        from: AFRO_SENDER_ID,
        sender: "Tolo ET",
        to: phoneNumber,
        message: message,
      },
      {
        headers: {
          Authorization: `Bearer ${AFRO_TOKEN}`,
          "Content-Type": "application/json",
        },
      }
    );

    if (res.status === 200 && res.data.acknowledge === "success") return true;
    return false;
  } catch (err) {
    console.error(" SMS send failed:", err.response?.data || err.message);
    return false;
  }
}

module.exports = { sendSms };
