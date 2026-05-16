const { getPubClient } = require("../config/redis");

/**
 * Heartbeat-based auto-offline watcher.
 * Does NOT depend on location tracking.
 *
 * Flow:
 *  1. Every 5s, query MongoDB for all drivers where is_online: true
 *  2. Check each driver's `driver_heartbeat_ttl:{id}` key in Redis
 *  3. If the key is missing (TTL expired = no heartbeat in 10s), mark offline
 *  4. Emit socket events so the Dashboard updates in real-time
 */
function startLocationSyncWorker(driversCol, io) {
  const redis = getPubClient();
  if (!redis) {
    console.log("⚠️ heartbeatWatcher: Redis unavailable — auto-offline disabled");
    return;
  }

  setInterval(async () => {
    try {
      // 1. Find all drivers currently marked as online
      const onlineDrivers = await driversCol
        .find({ is_online: true }, { projection: { _id: 1 } })
        .toArray();

      if (onlineDrivers.length === 0) return;

      // 2. Batch-check Redis heartbeat keys
      const pipe = redis.multi();
      for (const d of onlineDrivers) {
        pipe.exists(`driver_heartbeat_ttl:${d._id}`);
      }
      const results = await pipe.exec();

      // 3. Process each driver
      for (let i = 0; i < onlineDrivers.length; i++) {
        const driver = onlineDrivers[i];
        const isAlive = results[i][1]; // 1 = key exists, 0 = expired/missing

        if (!isAlive) {
          // Heartbeat TTL expired → driver lost connection
          const res = await driversCol.updateOne(
            { _id: driver._id, is_online: true }, // guard: only update if still online
            { $set: { is_online: false, is_working_today: false } }
          );

          if (res.modifiedCount > 0) {
            const driverId = driver._id.toString();
            console.log(`📉 [HEARTBEAT] Driver ${driverId} timed out → offline`);
            if (io) {
              io.emit("driver_status_updated", { driver_id: driverId, is_online: false });
              io.emit("driver_availability_updated", { driver_id: driverId, is_available: false });
            }
          }
        }
      }
    } catch (err) {
      console.error("❌ heartbeatWatcher error:", err);
    }
  }, 5000); // Check every 5s — heartbeat TTL is 10s, so max ~15s to detect dropout

  console.log("✅ Heartbeat watcher started (Auto-Offline, no location required)");
}

module.exports = { startLocationSyncWorker };