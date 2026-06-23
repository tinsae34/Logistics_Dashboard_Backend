const router = require("express").Router();
const { authenticate, authorize } = require("../middleware/authMiddleware");
const ctrl = require("../controllers/incentiveController");

const ADMIN_LEADER = ["admin", "team-leader"];
const ALL_CRM      = ["admin", "team-leader", "sales-agent"];

router.get("/api/incentives/me",      authenticate, authorize(["sales-agent"]), ctrl.getMyIncentives);
router.get("/api/incentives",         authenticate, authorize(ADMIN_LEADER),    ctrl.listIncentives);
router.post("/api/incentives",        authenticate, authorize(ADMIN_LEADER),    ctrl.createIncentive);
router.put("/api/incentives/:id/approve", authenticate, authorize(ADMIN_LEADER), ctrl.approveIncentive);
router.put("/api/incentives/:id/pay", authenticate, authorize(["admin"]),       ctrl.payIncentive);

module.exports = router;
