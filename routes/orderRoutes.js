const { Router } = require("express");

module.exports = (io) => {
  const router = Router();
  const ctrl = require("../controllers/orderController")(io);
  const { authenticateDriver } = require("../middleware/authMiddleware");

  // Protect all routes
  router.use(authenticateDriver);

  // Protected routes
  router.get("/api/deliveries", ctrl.getDeliveries);
  router.get("/api/referrals", ctrl.getReferrals);
  router.post("/api/create_delivery", ctrl.createDelivery);
  router.put("/api/update_delivery/:id", ctrl.updateDelivery);
  router.delete("/api/delete_order/:id", ctrl.deleteOrder);
  router.post("/api/update_delivery_status/:id", ctrl.updateDeliveryStatus);
  router.post("/api/update_delivery_field/:id", ctrl.updateDeliveryField);
  router.post("/api/assign_driver/:id", ctrl.assignDriver);
  router.post("/api/approve_delivery/:id", ctrl.approveDelivery);

  return router;
};
