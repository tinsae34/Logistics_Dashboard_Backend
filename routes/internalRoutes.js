const { Router } = require("express");

module.exports = (io) => {
  const router = Router();
  const ctrl = require("../controllers/internalController")(io);
  const { authenticateInternal, authenticateDriver } = require("../middleware/authMiddleware");

  router.post("/api/status-sync", authenticateInternal, ctrl.statusSync);
  router.post("/api/internal/driver-status-sync", authenticateInternal, ctrl.driverStatusSync);
  router.post("/api/internal/driver-location", authenticateInternal, ctrl.driverLocation);
  router.post("/api/internal/new_order_sync", authenticateInternal, ctrl.newOrderSync);
  router.post("/api/notify_driver_app", authenticateDriver, ctrl.notifyDriverApp);
  router.post("/api/internal/sync-availability", authenticateInternal, ctrl.syncAvailability);
  router.post("/api/driver/:id/availability", authenticateInternal, ctrl.updateAvailability);
  router.post("/api/internal/broadcast_all", authenticateDriver, ctrl.broadcastToAllDrivers);

  return router;
};
