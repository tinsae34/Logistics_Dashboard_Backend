const router = require("express").Router();
const { authenticate, authorize } = require("../middleware/authMiddleware");
const ctrl = require("../controllers/salesAgentController");

const ADMIN_LEADER = ["admin", "team-leader"];
const ALL_CRM     = ["admin", "team-leader", "sales-agent", "hr"];

router.get("/api/agents/me/dashboard", authenticate, authorize(["sales-agent"]), ctrl.getMyDashboard);
router.get("/api/agents/team-dashboard", authenticate, authorize(ADMIN_LEADER), ctrl.getTeamDashboard);
router.get("/api/agents/:id/stats",   authenticate, authorize(ADMIN_LEADER), ctrl.getAgentStats);
router.get("/api/agents",             authenticate, authorize(ADMIN_LEADER), ctrl.listAgents);
router.post("/api/agents",            authenticate, authorize(["admin"]),     ctrl.createAgent);
router.put("/api/agents/:id",         authenticate, authorize(["admin"]),     ctrl.updateAgent);
router.delete("/api/agents/:id",      authenticate, authorize(["admin"]),     ctrl.deleteAgent);

module.exports = router;
