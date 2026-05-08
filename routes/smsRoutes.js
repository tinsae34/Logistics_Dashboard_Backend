const { Router } = require("express");
const { sendDriverSms, sendCustomerSms } = require("../controllers/smsController");
const { authenticateInternal } = require("../middleware/authMiddleware");

const router = Router();

router.post("/api/send_driver_sms", authenticateInternal, sendDriverSms);
router.post("/api/send_customer_sms", authenticateInternal, sendCustomerSms);

module.exports = router;
