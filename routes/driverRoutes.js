const { Router } = require("express");

module.exports = (io) => {
  const router = Router();
  const ctrl = require("../controllers/driverController")(io);
  const { authenticateDriver } = require("../middleware/authMiddleware");
  const { authLimiter } = require("../middleware/rateLimitMiddleware");

  // Protect all routes
  router.use(authenticateDriver);

  router.get("/api/drivers", ctrl.getDrivers);
  router.post("/api/drivers/add", authLimiter, ctrl.addDriver); // Registering new driver

  // Protected routes
  router.put("/api/drivers/edit/:id", authenticateDriver, ctrl.editDriver);
  router.delete("/api/drivers/:id", authenticateDriver, ctrl.deleteDriver);
  router.post("/api/drivers/wallet/update", authenticateDriver, ctrl.walletUpdate);
  router.get("/api/drivers/wallet/balance/:id", authenticateDriver, ctrl.walletBalance);
  router.post("/api/drivers/register-token", authenticateDriver, ctrl.registerToken);

  return router;
};
