const { Router } = require("express");

module.exports = (io) => {
  const router = Router();
  const ctrl = require("../controllers/internalController")(io);
  const { authenticateInternal, authenticateDriver, authenticate } = require("../middleware/authMiddleware");

  router.post("/api/status-sync", authenticateInternal, ctrl.statusSync);
  router.post("/api/internal/driver-status-sync", authenticateInternal, ctrl.driverStatusSync);
  router.post("/api/internal/driver-location", authenticateInternal, ctrl.driverLocation);
  router.post("/api/internal/new_order_sync", authenticateInternal, ctrl.newOrderSync);
  router.post("/api/notify_driver_app", authenticate, ctrl.notifyDriverApp);
  router.post("/api/internal/sync-availability", authenticateInternal, ctrl.syncAvailability);
  router.post("/api/driver/:id/availability", authenticateDriver, ctrl.updateAvailability);
  router.post("/api/internal/broadcast_all", authenticate, ctrl.broadcastToAllDrivers);
  // Public test endpoint — open in browser to verify socket pipeline (no auth)
  router.get("/api/internal/test-broadcast", ctrl.testBroadcast);
  router.post("/api/internal/test-broadcast", ctrl.testBroadcast);

  return router;
};
