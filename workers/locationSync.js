const { getPubClient } = require("../config/redis");
const { ObjectId } = require("mongodb");

function startLocationSyncWorker(driversCol, io) {
  const redis = getPubClient();
  if (!redis) {
    console.log("⚠️ locationSyncWorker: Redis unavailable");
    return;
  }

  setInterval(async () => {
    try {
      // ✅ Get all drivers who are supposedly online (even if stationary)
      const onlineDriverIds = await redis.sMembers("online_drivers");
      if (!onlineDriverIds || onlineDriverIds.length === 0) return;

      // ✅ Pipeline TTL checks
      const pipe = redis.multi();
      for (const dId of onlineDriverIds) {
        pipe.exists(`driver_location_ttl:${dId}`);
        pipe.hGet("driver_locations", dId); // Also get location if it exists
      }

      const results = await pipe.exec();

      const bulkLocationUpdates = [];
      const expiredDriverIds = [];

      for (let i = 0; i < onlineDriverIds.length; i++) {
        const dId = onlineDriverIds[i];
        const isActive = results[i * 2][1]; // Response to EXISTS
        const locJson = results[i * 2 + 1][1]; // Response to HGET

        if (!isActive) {
          // Driver has been silent for > 10s (timeout)
          expiredDriverIds.push(dId);
          continue;
        }

        // If they have location data, prepare bulk update
        if (locJson) {
          try {
            const loc = JSON.parse(locJson);
            bulkLocationUpdates.push({
              updateOne: {
                filter: { _id: new ObjectId(dId) },
                update: {
                  $set: {
                    latitude: loc.latitude,
                    longitude: loc.longitude,
                    last_location_update: new Date(loc.updated_at),
                    is_online: true,
                  },
                },
                upsert: false,
              },
            });
          } catch (e) { }
        }
      }

      // 1. Handle Active Drivers (Bulk Update Locations)
      if (bulkLocationUpdates.length > 0) {
        const res = await driversCol.bulkWrite(bulkLocationUpdates, { ordered: false });
        console.log(`📍 Synced ${res.modifiedCount} active locations`);
      }

      // 2. Handle Expired Drivers (Auto-Offline)
      if (expiredDriverIds.length > 0) {
        console.log(`🔴 [AUTO-OFFLINE] Detected ${expiredDriverIds.length} stale drivers`);

        for (const dId of expiredDriverIds) {
          // Remove from online set and locations hash
          await redis.sRem("online_drivers", dId);
          await redis.hDel("driver_locations", dId);

          // Update DB
          const res = await driversCol.updateOne(
            { _id: new ObjectId(dId), is_online: true },
            { $set: { is_online: false, is_working_today: false } }
          );

          if (res.modifiedCount > 0) {
            console.log(`📉 Driver ${dId} set to offline via heartbeat watcher`);
            if (io) {
              io.emit("driver_status_updated", { driver_id: dId, is_online: false });
              io.emit("driver_availability_updated", { driver_id: dId, is_available: false });
            }
          }
        }
      }

    } catch (err) {
      console.error("❌ locationSyncWorker error:", err);
    }
  }, 5000);

  console.log("✅ Location sync worker started (with Auto-Offline)");
}

module.exports = { startLocationSyncWorker };