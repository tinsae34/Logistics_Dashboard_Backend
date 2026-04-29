const { Router } = require("express");
const { sendDriverSms, sendCustomerSms } = require("../controllers/smsController");

const router = Router();

router.post("/api/send_driver_sms", sendDriverSms);
router.post("/api/send_customer_sms", sendCustomerSms);

module.exports = router;
