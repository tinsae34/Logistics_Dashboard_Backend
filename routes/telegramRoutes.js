const { Router } = require("express");
const { sendTelegram } = require("../controllers/telegramController");
const { authenticateInternal } = require("../middleware/authMiddleware");

const router = Router();

// Protect with internal key
router.use(authenticateInternal);

router.post("/api/send_telegram", sendTelegram);

module.exports = router;
