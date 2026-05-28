const { Router } = require("express");

module.exports = (io) => {
  const router = Router();
  const ctrl = require("../controllers/driverController")(io);
  const { authenticate, authenticateDriver, authenticateEither } = require("../middleware/authMiddleware");
  const { authLimiter } = require("../middleware/rateLimitMiddleware");

  router.get("/api/drivers", authenticate, ctrl.getDrivers);
  router.get("/api/drivers/nearby", authenticate, ctrl.getNearbyDrivers);
  router.post("/api/drivers/add", authenticate, authLimiter, ctrl.addDriver);

  // Protected Admin routes
  router.put("/api/drivers/edit/:id", authenticate, ctrl.editDriver);
  router.delete("/api/drivers/:id", authenticate, ctrl.deleteDriver);
  router.post("/api/drivers/wallet/update", authenticateEither, ctrl.walletUpdate);

  // Driver-only routes
  router.get("/api/drivers/wallet/balance/:id", authenticateDriver, ctrl.walletBalance);
  router.post("/api/drivers/register-token", authenticateDriver, ctrl.registerToken);

  return router;
};
