const { Router } = require("express");
const { sendDriverSms, sendCustomerSms } = require("../controllers/smsController");
const { authenticate } = require("../middleware/authMiddleware");

const router = Router();

router.post("/api/send_driver_sms", authenticate, sendDriverSms);
router.post("/api/send_customer_sms", authenticate, sendCustomerSms);

module.exports = router;
