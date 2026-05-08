const { Router } = require("express");

module.exports = (io) => {
  const router = Router();
  const ctrl = require("../controllers/orderController")(io);
  const { authenticateDriver } = require("../middleware/authMiddleware");

  // All routes in this file are now explicitly protected
  router.get("/api/deliveries", authenticateDriver, ctrl.getDeliveries);
  router.get("/api/referrals", authenticateDriver, ctrl.getReferrals);
  router.post("/api/create_delivery", authenticateDriver, ctrl.createDelivery);
  router.put("/api/update_delivery/:id", authenticateDriver, ctrl.updateDelivery);
  router.delete("/api/delete_order/:id", authenticateDriver, ctrl.deleteOrder);
  router.post("/api/update_delivery_status/:id", authenticateDriver, ctrl.updateDeliveryStatus);
  router.post("/api/update_delivery_field/:id", authenticateDriver, ctrl.updateDeliveryField);
  router.post("/api/assign_driver/:id", authenticateDriver, ctrl.assignDriver);
  router.post("/api/approve_delivery/:id", authenticateDriver, ctrl.approveDelivery);

  return router;
};
