const { getPubClient } = require("../config/redis");

/**
 * Heartbeat-based auto-offline watcher (Redis TTL approach).
 *
 * Requires: REDIS_URL set to the same Redis instance as the Python backend.
 *
 * Flow:
 *  1. Python backend writes driver_heartbeat_ttl:{id} to Redis (10s TTL)
 *     on every socket heartbeat and on going online.
 *  2. This watcher queries MongoDB for all online drivers, then batch-checks
 *     their heartbeat TTL keys in Redis.
 *  3. If the key is missing (TTL expired = no heartbeat in 10s), marks offline.
 *  4. Emits socket events so the Dashboard updates in real-time.
 */
function startLocationSyncWorker(driversCol, io) {
  const redis = getPubClient();

  if (!redis) {
    console.warn("⚠️ heartbeatWatcher: Redis unavailable — falling back to MongoDB-based detection");
    _startMongoFallbackWatcher(driversCol, io);
    return;
  }

  setInterval(async () => {
    try {
      // 1. Get all currently online drivers
      const onlineDrivers = await driversCol
        .find({ is_online: true }, { projection: { _id: 1 } })
        .toArray();

      if (onlineDrivers.length === 0) return;

      // 2. Batch-check Redis heartbeat TTL keys
      const pipe = redis.multi();
      for (const d of onlineDrivers) {
        pipe.exists(`driver_heartbeat_ttl:${d._id}`);
      }
      const results = await pipe.exec();

      // 3. Mark stale drivers offline
      for (let i = 0; i < onlineDrivers.length; i++) {
        const driver = onlineDrivers[i];
        const isAlive = results[i][1]; // 1 = key exists, 0 = expired/missing

        if (!isAlive) {
          const res = await driversCol.updateOne(
            { _id: driver._id, is_online: true },
            { $set: { is_online: false, is_working_today: false } }
          );

          if (res.modifiedCount > 0) {
            const driverId = driver._id.toString();
            console.log(`📉 [REDIS WATCHER] Driver ${driverId} timed out → offline`);
            if (io) {
              io.emit("driver_status_updated", { driver_id: driverId, is_online: false });
              io.emit("driver_availability_updated", { driver_id: driverId, is_available: false });
            }
          }
        }
      }
    } catch (err) {
      console.error("❌ heartbeatWatcher (Redis) error:", err);
    }
  }, 5000); // Check every 5s — TTL is 10s, so max ~15s to detect dropout

  console.log("✅ Heartbeat watcher started (Redis TTL, shared Redis)");
}

/**
 * Fallback watcher using MongoDB last_heartbeat field.
 * Used automatically when Redis is unavailable.
 */
function _startMongoFallbackWatcher(driversCol, io) {
  const TIMEOUT_SECONDS = 60;

  setInterval(async () => {
    try {
      const threshold = Date.now() / 1000 - TIMEOUT_SECONDS;

      const staleDrivers = await driversCol
        .find(
          { is_online: true, last_heartbeat: { $lt: threshold } },
          { projection: { _id: 1 } }
        )
        .toArray();

      for (const driver of staleDrivers) {
        const res = await driversCol.updateOne(
          { _id: driver._id, is_online: true },
          { $set: { is_online: false, is_working_today: false } }
        );

        if (res.modifiedCount > 0) {
          const driverId = driver._id.toString();
          console.log(`📉 [MONGO WATCHER] Driver ${driverId} timed out → offline`);
          if (io) {
            io.emit("driver_status_updated", { driver_id: driverId, is_online: false });
            io.emit("driver_availability_updated", { driver_id: driverId, is_available: false });
          }
        }
      }
    } catch (err) {
      console.error("❌ heartbeatWatcher (MongoDB fallback) error:", err);
    }
  }, 5000);

  console.log("✅ Heartbeat watcher started (MongoDB fallback)");
}

module.exports = { startLocationSyncWorker };