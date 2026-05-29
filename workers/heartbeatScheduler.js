const { collections } = require("../config/db");
const { emitDriverStatusUpdate } = require("../utils/helpers");

function startHeartbeatScheduler(io) {
  // Run every 20 seconds to check for stale drivers
  setInterval(async () => {
    const now = new Date();
    // Threshold: 60 seconds ago (mark offline if no heartbeat/GPS for 60s)
    const threshold = new Date(now.getTime() - 60 * 1000);

    try {
      const { driversCol } = collections;

      // Find drivers who are online but haven't sent a heartbeat recently
      const staleDrivers = await driversCol.find({
        is_online: true,
        last_heartbeat: { $lt: threshold }
      }).toArray();

      if (staleDrivers.length > 0) {
        console.log(`[Heartbeat] Forcing offline ${staleDrivers.length} stale driver(s) (no heartbeat for 60s).`);
        for (const driver of staleDrivers) {
          const driverId = driver._id.toString();

          await driversCol.updateOne(
            { _id: driver._id },
            { $set: { is_online: false, last_seen: now, socket_id: null } }
          );

          // Emit status update to dashboard using the same format as disconnect handler
          io.to("admin_room").emit("driver_status_updated", {
            driver_id: driverId,
            driverId: driverId,
            is_online: false,
            status: "offline",
            last_seen: now.toISOString()
          });

          console.log(`🔴 Driver ${driverId} marked offline (heartbeat timeout)`);
        }
      }
    } catch (err) {
      console.error("Heartbeat scheduler error:", err);
    }
  }, 20 * 1000); // Check every 20 seconds

  console.log("✅ Heartbeat scheduler started (checking every 20s, timeout after 60s)");
}

module.exports = { startHeartbeatScheduler };