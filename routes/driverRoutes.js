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
  router.patch("/api/drivers/:id/dispatch", authenticate, ctrl.toggleDispatch);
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

  // Driver status POST handler - updates driver online/offline status
  const postStatusHandler = async (req, res) => {
    try {
      const { collections } = require("../config/db");
      const { safeObjectId } = require("../utils/helpers");
      const _id = safeObjectId(req.params.id);
      if (!_id) return res.status(400).json({ error: "Invalid driver ID" });

      const { is_online } = req.body;
      if (is_online === undefined) {
        return res.status(400).json({ error: "is_online field is required" });
      }

      const now = new Date();
      const updateFields = {
        is_online: !!is_online,
        last_seen: now
      };

      if (is_online) {
        updateFields.last_heartbeat = now;
      }

      // Update MongoDB
      await collections.driversCol.updateOne(
        { _id },
        { $set: updateFields }
      );

      // Update Redis
      const redis = require("../config/redis").getPubClient();
      if (redis) {
        try {
          if (is_online) {
            await redis.set(`driver_presence:${req.params.id}`, "online", { EX: 45 });
            await redis.set(`driver_heartbeat:${req.params.id}`, now.toISOString(), { EX: 86400 });
          } else {
            await redis.del(`driver_presence:${req.params.id}`);
            await redis.del(`driver_heartbeat:${req.params.id}`);
          }
        } catch (redisErr) {
          console.error("❌ Redis status update failed:", redisErr.message);
        }
      }

      // Emit socket event to dashboard
      const SocketBatcher = require("../utils/socketBatcher");
      if (io && io.batcher) {
        io.batcher.batchDriverStatus({
          driver_id: req.params.id,
          driverId: req.params.id,
          is_online: !!is_online,
          status: is_online ? "online" : "offline",
          last_seen: now.toISOString(),
          last_heartbeat: is_online ? now.toISOString() : updateFields.last_heartbeat
        });
      }

      console.log(`📡 Driver ${req.params.id} status updated: ${is_online ? "ONLINE" : "OFFLINE"}`);

      res.json({
        success: true,
        is_online: !!is_online,
        last_seen: now,
        last_heartbeat: is_online ? now : updateFields.last_heartbeat
      });
    } catch (err) {
      console.error("❌ POST status handler error:", err);
      res.status(500).json({ error: err.message });
    }
  };

  router.get("/api/driver/:id/status", authenticateEither, getStatusHandler);
  router.get("/api/drivers/:id/status", authenticateEither, getStatusHandler);
  router.post("/api/driver/:id/status", authenticateDriver, postStatusHandler);
  router.post("/api/drivers/:id/status", authenticateDriver, postStatusHandler);

  // Driver-only routes
  router.get("/api/drivers/wallet/balance/:id", authenticateDriver, ctrl.walletBalance);
  router.post("/api/drivers/register-token", authenticateDriver, ctrl.registerToken);

  return router;
};
