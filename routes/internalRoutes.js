const { Router } = require("express");

module.exports = (io) => {
  const router = Router();
  const ctrl = require("../controllers/internalController")(io);
  const { authenticateInternal, authenticateDriver, authenticate } = require("../middleware/authMiddleware");

  router.post("/api/internal/status-sync", authenticateInternal, ctrl.statusSync);
  router.post("/api/internal/driver-status-sync", authenticateInternal, ctrl.driverStatusSync);
  router.post("/api/internal/driver-location", authenticateInternal, ctrl.driverLocation);
  router.get("/api/internal/driver/:driverId/location", authenticateInternal, ctrl.getDriverLocation);
  router.get("/api/internal/drivers/online", authenticateInternal, ctrl.getOnlineDrivers);
  router.post("/api/internal/new_order_sync", authenticateInternal, ctrl.newOrderSync);
  router.post("/api/notify_driver_app", authenticate, ctrl.notifyDriverApp);
  router.post("/api/internal/sync-availability", authenticateInternal, ctrl.syncAvailability);
  router.post("/api/driver/:id/availability", authenticateDriver, ctrl.updateAvailability);
  router.post("/api/internal/broadcast_all", authenticate, ctrl.broadcastToAllDrivers);
  router.post("/api/internal/broadcast_nearby", authenticate, ctrl.broadcastNearbyDrivers);

  return router;
};
