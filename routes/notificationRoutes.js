const router = require("express").Router();
const { authenticate } = require("../middleware/authMiddleware");
const ctrl = require("../controllers/notificationController");

// All authenticated users can read their own notifications
router.get("/api/notifications",          authenticate, ctrl.getNotifications);
router.put("/api/notifications/:id/read", authenticate, ctrl.markRead); // :id can be "all"

module.exports = router;
