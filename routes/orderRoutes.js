const { Router } = require("express");

module.exports = (io) => {
  const router = Router();
  const ctrl = require("../controllers/orderController")(io);
  const { authenticate, authenticateDriver } = require("../middleware/authMiddleware");

  // All routes in this file are now protected by Dashboard JWT
  router.get("/api/deliveries", authenticate, ctrl.getDeliveries);
  router.get("/api/referrals", authenticate, ctrl.getReferrals);
  router.post("/api/create_delivery", authenticate, ctrl.createDelivery);
  router.put("/api/update_delivery/:id", authenticate, ctrl.updateDelivery);
  router.delete("/api/delete_order/:id", authenticate, ctrl.deleteOrder);
  router.post("/api/update_delivery_status/:id", authenticate, ctrl.updateDeliveryStatus);
  router.post("/api/update_delivery_field/:id", authenticate, ctrl.updateDeliveryField);
  router.post("/api/assign_driver/:id", authenticate, ctrl.assignDriver);
  router.post("/api/approve_delivery/:id", authenticate, ctrl.approveDelivery);

  // Driver-only order actions
  router.post("/api/orders/:id/accept", authenticateDriver, ctrl.acceptOrder);
  router.post("/api/orders/:id/pickup", authenticateDriver, ctrl.pickupOrder);
  router.post("/api/orders/:id/complete", authenticateDriver, ctrl.completeOrder);

  return router;
};
