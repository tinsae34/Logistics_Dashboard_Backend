const router = require("express").Router();
const { authenticate, authorize } = require("../middleware/authMiddleware");
const ctrl = require("../controllers/exportController");

const ALL_ADMIN = ["admin", "team-leader", "hr"];

router.get("/api/export/merchants",      authenticate, authorize(ALL_ADMIN), ctrl.exportMerchants);
router.get("/api/export/leads",          authenticate, authorize(ALL_ADMIN), ctrl.exportLeads);
router.get("/api/export/agents",         authenticate, authorize(ALL_ADMIN), ctrl.exportAgents);
router.get("/api/export/reactivations",  authenticate, authorize(ALL_ADMIN), ctrl.exportReactivations);

module.exports = router;
