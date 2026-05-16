/**
 * Heartbeat-based auto-offline watcher (MongoDB-only).
 *
 * Why MongoDB instead of Redis:
 *   The Python backend and Node.js backend are deployed on separate Railway
 *   projects with SEPARATE Redis instances — they cannot share Redis keys.
 *   MongoDB is the only shared data store between the two services.
 *
 * Flow:
 *  1. Python backend writes `last_heartbeat: unix_timestamp` to MongoDB
 *     on every socket heartbeat (every 5s) and on going online.
 *  2. This watcher queries MongoDB every 5s for online drivers whose
 *     last_heartbeat is older than 15 seconds.
 *  3. Stale drivers are marked offline and the Dashboard is notified.
 */
function startLocationSyncWorker(driversCol, io) {
  const HEARTBEAT_TIMEOUT_SECONDS = 15; // Mark offline if no heartbeat for 15s

  setInterval(async () => {
    try {
      const thresholdTimestamp = Date.now() / 1000 - HEARTBEAT_TIMEOUT_SECONDS;

      // Find online drivers whose heartbeat has expired
      const staleDrivers = await driversCol
        .find(
          {
            is_online: true,
            last_heartbeat: { $lt: thresholdTimestamp },
          },
          { projection: { _id: 1 } }
        )
        .toArray();

      if (staleDrivers.length === 0) return;

      console.log(`🔴 [HEARTBEAT] ${staleDrivers.length} stale driver(s) detected`);

      for (const driver of staleDrivers) {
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
    } catch (err) {
      console.error("❌ heartbeatWatcher error:", err);
    }
  }, 5000);

  console.log("✅ Heartbeat watcher started (MongoDB-based, no Redis required)");
}

module.exports = { startLocationSyncWorker };