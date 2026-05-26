const { collections } = require("../config/db");
const { emitDriverStatusUpdate } = require("../utils/helpers");

function startHeartbeatScheduler(io) {
  // Run every 15 seconds for sub-minute offline status updates
  setInterval(async () => {
    const now = new Date();
    // Threshold: 30 seconds ago (aligns with fast native heartbeat interval)
    const threshold = new Date(now.getTime() - 30 * 1000);

    try {
      const { driversCol } = collections;
      
      // Find drivers who are online but haven't sent a heartbeat recently
      const staleDrivers = await driversCol.find({
        is_online: true,
        last_heartbeat: { $lt: threshold }
      }).toArray();

      if (staleDrivers.length > 0) {
        console.log(`[Heartbeat] Forcing offline ${staleDrivers.length} stale driver(s).`);
        for (const driver of staleDrivers) {
          await driversCol.updateOne(
            { _id: driver._id },
            { $set: { is_online: false, last_seen: now, socket_id: null } }
          );
          
          // Broadcast status change using the correct driver status function
          emitDriverStatusUpdate(io, driver._id.toString(), false, now);
        }
      }
    } catch (err) {
      console.error("Heartbeat scheduler error:", err);
    }
  }, 15 * 1000);
}

module.exports = { startHeartbeatScheduler };

