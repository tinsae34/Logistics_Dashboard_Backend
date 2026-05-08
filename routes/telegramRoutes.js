const { Router } = require("express");
const { sendTelegram } = require("../controllers/telegramController");
const { authenticateInternal } = require("../middleware/authMiddleware");

const router = Router();

router.post("/api/send_telegram", authenticateInternal, sendTelegram);

module.exports = router;
