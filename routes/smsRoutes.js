const { Router } = require("express");
const { sendDriverSms, sendCustomerSms } = require("../controllers/smsController");
const { authenticateInternal } = require("../middleware/authMiddleware");

const router = Router();

// Protect with internal key (usually called by Python backend or similar)
router.use(authenticateInternal);

router.post("/api/send_driver_sms", sendDriverSms);
router.post("/api/send_customer_sms", sendCustomerSms);

module.exports = router;
