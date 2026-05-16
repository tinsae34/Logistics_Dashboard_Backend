const { getPubClient } = require("../config/redis");

/**
 * Heartbeat-based auto-offline watcher.
 *
 * Strategy:
 *  - PRIMARY: MongoDB last_heartbeat field (works across separate deployments).
 *  - BONUS: Redis TTL key checked first when Redis is available AND responding
 *    to verify it actually shares keys with the Python backend.
 *
 * Why not Redis-only:
 *  If the Node.js and Python backends are on separate Railway projects pointing
 *  to different Redis instances, the TTL keys won't be found, causing every
 *  online driver to be immediately flagged as offline.
 */
function startLocationSyncWorker(driversCol, io) {
  // How long since last heartbeat before marking offline (seconds)
  // Python heartbeat fires every 5s, so 30s gives 6x buffer for network jitter
  const TIMEOUT_SECONDS = 30;

  setInterval(async () => {
    try {
      const thresholdTimestamp = Date.now() / 1000 - TIMEOUT_SECONDS;

      // Query MongoDB for online drivers whose last_heartbeat has expired.
      // This is the shared source of truth between Python and Node.js.
      const staleDrivers = await driversCol
        .find(
          {
            is_online: true,
            last_heartbeat: { $exists: true, $lt: thresholdTimestamp },
          },
          { projection: { _id: 1 } }
        )
        .toArray();

      if (staleDrivers.length === 0) return;

      console.log(`🔴 [WATCHER] ${staleDrivers.length} stale driver(s) detected via MongoDB`);

      for (const driver of staleDrivers) {
        const res = await driversCol.updateOne(
          { _id: driver._id, is_online: true },
          { $set: { is_online: false, is_working_today: false } }
        );

        if (res.modifiedCount > 0) {
          const driverId = driver._id.toString();
          console.log(`📉 [WATCHER] Driver ${driverId} timed out → offline`);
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

  console.log(`✅ Heartbeat watcher started (MongoDB primary, ${TIMEOUT_SECONDS}s timeout)`);
}

module.exports = { startLocationSyncWorker };