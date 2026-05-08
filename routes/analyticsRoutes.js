const { Router } = require("express");
const ctrl = require("../controllers/analyticsController");
const { authenticateDriver } = require("../middleware/authMiddleware");

const router = Router();

// router.use(authenticateDriver); // Disabled for dashboard compatibility

router.get("/api/analytics/detailed", ctrl.getDetailedAnalytics);
router.get("/api/export/master-report", ctrl.exportMasterReport);
router.get("/api/export/daily-report", ctrl.exportDailyReport);
router.get("/api/export/drivers-report", ctrl.exportDriversReport);
router.get("/api/export/customers-report", ctrl.exportCustomersReport);

module.exports = router;
