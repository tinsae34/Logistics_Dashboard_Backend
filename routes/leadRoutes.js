const router = require("express").Router();
const { authenticate, authorize } = require("../middleware/authMiddleware");
const ctrl = require("../controllers/leadController");

const ALL_CRM = ["admin", "team-leader", "sales-agent", "hr", "call-center"];

router.get("/api/leads",              authenticate, authorize(ALL_CRM),   ctrl.listLeads);
router.post("/api/leads",             authenticate, authorize(ALL_CRM),   ctrl.createLead);
router.post("/api/leads/import",      authenticate, authorize(["admin", "team-leader", "hr"]), ctrl.importLeads);
router.put("/api/leads/:id/convert",  authenticate, authorize(ALL_CRM),   ctrl.convertLead);
router.put("/api/leads/:id",          authenticate, authorize(ALL_CRM),   ctrl.updateLead);
router.delete("/api/leads/:id",       authenticate, authorize(["admin", "team-leader"]), ctrl.deleteLead);

module.exports = router;
