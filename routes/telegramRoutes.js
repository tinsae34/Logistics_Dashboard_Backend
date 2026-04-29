const { Router } = require("express");
const { sendTelegram } = require("../controllers/telegramController");

const router = Router();

router.post("/api/send_telegram", sendTelegram);

module.exports = router;
