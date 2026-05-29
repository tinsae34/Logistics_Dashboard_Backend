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

  // Driver status route (polled fallback)
  const getStatusHandler = async (req, res) => {
    try {
      const { collections } = require("../config/db");
      const { safeObjectId } = require("../utils/helpers");
      const _id = safeObjectId(req.params.id);
      if (!_id) return res.status(400).json({ error: "Invalid driver ID" });

      const driver = await collections.driversCol.findOne(
        { _id },
        {
          projection: {
            is_online: 1,
            last_seen: 1,
            last_heartbeat: 1,
            last_location_update: 1,
          }
        }
      );

      if (!driver) return res.status(404).json({ error: "Driver not found" });

      // Fetch dynamic Redis heartbeat & presence
      let lastHeartbeat = driver.last_heartbeat;
      let isOnline = !!driver.is_online;

      const redis = require("../config/redis").getPubClient();
      if (redis) {
        try {
          const [cachedHeartbeat, cachedPresence] = await Promise.all([
            redis.get(`driver_heartbeat:${req.params.id}`),
            redis.get(`driver_presence:${req.params.id}`)
          ]);
          if (cachedHeartbeat) {
            lastHeartbeat = new Date(cachedHeartbeat);
          }
          if (cachedPresence) {
            isOnline = true;
          } else {
            isOnline = false;
          }
        } catch (redisErr) {
          console.error("❌ Redis fallback read failed in status endpoint:", redisErr.message);
        }
      }

      res.json({
        is_online: isOnline,
        last_seen: driver.last_seen || null,
        last_heartbeat: lastHeartbeat || null,
        last_location_update: driver.last_location_update || null,
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  };

  router.get("/api/driver/:id/status", authenticateEither, getStatusHandler);
  router.get("/api/drivers/:id/status", authenticateEither, getStatusHandler);

  // Driver-only routes
  router.get("/api/drivers/wallet/balance/:id", authenticateDriver, ctrl.walletBalance);
  router.post("/api/drivers/register-token", authenticateDriver, ctrl.registerToken);

  return router;
};
