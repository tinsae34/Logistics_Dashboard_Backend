const { Router } = require("express");
const ctrl = require("../controllers/merchantUserController");
const { authenticate, authorize } = require("../middleware/authMiddleware");

const router = Router();

// All routes require authentication + HR, call-center, or admin role
const hrOrAdmin = [authenticate, authorize(["hr", "admin", "call-center"])];

router.get("/api/merchant-users", ...hrOrAdmin, ctrl.listUsers);
router.post("/api/merchant-users", ...hrOrAdmin, ctrl.createUser);
router.put("/api/merchant-users/:id", ...hrOrAdmin, ctrl.updateUser);
router.delete("/api/merchant-users/:id", ...hrOrAdmin, ctrl.deleteUser);
router.get("/api/merchant-users/:id/analytics", ...hrOrAdmin, ctrl.getUserAnalytics);
router.post("/api/merchant-users/migrate-from-orders", ...hrOrAdmin, ctrl.migrateFromOrders);

module.exports = router;
