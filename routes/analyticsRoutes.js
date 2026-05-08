const { Router } = require("express");
const ctrl = require("../controllers/analyticsController");
const { authenticate } = require("../middleware/authMiddleware");

const router = Router();

router.get("/api/analytics/detailed", authenticate, ctrl.getDetailedAnalytics);
router.get("/api/export/master-report", authenticate, ctrl.exportMasterReport);
router.get("/api/export/daily-report", authenticate, ctrl.exportDailyReport);
router.get("/api/export/drivers-report", authenticate, ctrl.exportDriversReport);
router.get("/api/export/customers-report", authenticate, ctrl.exportCustomersReport);

module.exports = router;
