const { Router } = require("express");

module.exports = (io) => {
  const router = Router();
  const ctrl = require("../controllers/orderController")(io);
  const { authenticate } = require("../middleware/authMiddleware");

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
  router.post("/api/orders/broadcast-nearby", authenticate, ctrl.broadcastToNearby);

  return router;
};
