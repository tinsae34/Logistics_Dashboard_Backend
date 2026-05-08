const { Router } = require("express");

module.exports = (io) => {
  const router = Router();
  const ctrl = require("../controllers/internalController")(io);
  const { authenticateInternal } = require("../middleware/authMiddleware");

  // Protect all routes in this file
  router.use(authenticateInternal);

  router.post("/api/status-sync", ctrl.statusSync);
  router.post("/api/internal/driver-status-sync", ctrl.driverStatusSync);
  router.post("/api/internal/driver-location", ctrl.driverLocation);
  router.post("/api/internal/new_order_sync", ctrl.newOrderSync);
  router.post("/api/notify_driver_app", ctrl.notifyDriverApp);
  router.post("/api/internal/sync-availability", ctrl.syncAvailability);
  router.post("/api/driver/:id/availability", ctrl.updateAvailability);
  router.post("/api/internal/broadcast_all", ctrl.broadcastToAllDrivers);

  return router;
};
