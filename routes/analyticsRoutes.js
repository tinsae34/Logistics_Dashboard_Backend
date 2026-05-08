const { Router } = require("express");
const ctrl = require("../controllers/analyticsController");
const { authenticateDriver } = require("../middleware/authMiddleware");

const router = Router();

router.get("/api/analytics/detailed", authenticateDriver, ctrl.getDetailedAnalytics);
router.get("/api/export/master-report", authenticateDriver, ctrl.exportMasterReport);
router.get("/api/export/daily-report", authenticateDriver, ctrl.exportDailyReport);
router.get("/api/export/drivers-report", authenticateDriver, ctrl.exportDriversReport);
router.get("/api/export/customers-report", authenticateDriver, ctrl.exportCustomersReport);

module.exports = router;
