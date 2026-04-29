const axios = require("axios");

const sendTelegram = async (req, res) => {
  try {
    const {
      order_id, pickup, dropoff,
      sender_phone, receiver_phone, price, driver_name, payment_from, item, quantity,
    } = req.body;

    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    const chatId = process.env.TELEGRAM_CHAT_ID;

    if (!botToken || !chatId) {
      return res.status(500).json({ success: false, error: "Telegram credentials missing on server" });
    }

    const message = `
──────────────────
   *Pickup:* ${pickup}
   *Dropoff:* ${dropoff}
   *Sender:* ${sender_phone}
   *Receiver:* ${receiver_phone}
   *Price:* ${price} ETB
   *Assigned Driver:* ${driver_name}
   *payment_from:*${payment_from}
   *item*:${item || "N/A"}
   *quantity:*${quantity || "N/A"}
──────────────────
    `;

    const telegramUrl = `https://api.telegram.org/bot${botToken}/sendMessage`;
    await axios.post(telegramUrl, {
      chat_id: chatId,
      text: message,
      parse_mode: "Markdown",
    });

    console.log(`Telegram notification sent for Order: ${order_id}`);
    res.json({ success: true, message: "Telegram message sent!" });
  } catch (err) {
    console.error("Telegram API Error:", err.response?.data || err.message);
    res.status(500).json({ success: false, error: "Failed to send message to Telegram" });
  }
};

module.exports = { sendTelegram };
