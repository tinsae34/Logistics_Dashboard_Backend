const { Router } = require("express");

module.exports = (io) => {
  const router = Router();
  const ctrl = require("../controllers/driverController")(io);

  router.get("/api/drivers", ctrl.getDrivers);
  router.post("/api/drivers/add", ctrl.addDriver);
  router.put("/api/drivers/edit/:id", ctrl.editDriver);
  router.delete("/api/drivers/:id", ctrl.deleteDriver);
  router.post("/api/drivers/wallet/update", ctrl.walletUpdate);
  router.get("/api/drivers/wallet/balance/:id", ctrl.walletBalance);
  router.post("/api/drivers/register-token", ctrl.registerToken);

  return router;
};
