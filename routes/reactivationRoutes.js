const router = require("express").Router();
const { authenticate, authorize } = require("../middleware/authMiddleware");
const ctrl = require("../controllers/reactivationController");

const ALL_CRM      = ["admin", "team-leader", "sales-agent"];
const ADMIN_LEADER = ["admin", "team-leader"];

router.get("/api/reactivations",                  authenticate, authorize(ALL_CRM),      ctrl.listReactivations);
router.post("/api/reactivations",                 authenticate, authorize(ALL_CRM),      ctrl.createReactivation);
router.put("/api/reactivations/:id/approve",      authenticate, authorize(ADMIN_LEADER), ctrl.approveReactivation);
router.put("/api/reactivations/:id/reject",       authenticate, authorize(ADMIN_LEADER), ctrl.rejectReactivation);
router.put("/api/reactivations/:id/complete",     authenticate, authorize(ADMIN_LEADER), ctrl.completeReactivation);

module.exports = router;
