const { getPubClient } = require("../config/redis");

function startLocationSyncWorker(driversCol, io) {
  const redis = getPubClient();
  if (!redis) {
    console.log("⚠️ locationSyncWorker: Redis unavailable");
    return;
  }

  setInterval(async () => {
    try {
      const raw = await redis.hGetAll("driver_locations");
      if (!raw || Object.keys(raw).length === 0) return;

      const entries = Object.entries(raw);

      // ✅ Pipeline TTL checks
      const pipe = redis.multi();
      for (const [driver_id] of entries) {
        pipe.exists(`driver_location_ttl:${driver_id}`);
      }

      const ttlResults = await pipe.exec();

      const bulk = [];
      const expiredDriverIds = [];

      for (let i = 0; i < entries.length; i++) {
        const [driver_id, json] = entries[i];
        const isActive = ttlResults[i][1]; // 1 if exists, 0 if not

        if (!isActive) {
          // Driver has been silent for > 60s (LOCATION_TTL_SECONDS)
          expiredDriverIds.push(driver_id);
          continue;
        }

        let loc;
        try {
          loc = JSON.parse(json);
        } catch {
          continue;
        }

        bulk.push({
          updateOne: {
            filter: { _id: driver_id },
            update: {
              $set: {
                latitude: loc.latitude,
                longitude: loc.longitude,
                last_location_update: new Date(loc.updated_at),
                is_online: true, // They are active in Redis, so they are online
              },
            },
            upsert: false,
          },
        });
      }

      // 1. Handle Active Drivers (Bulk Update Locations)
      if (bulk.length > 0) {
        const result = await driversCol.bulkWrite(bulk, { ordered: false });
        console.log(`📍 Synced ${result.modifiedCount}/${bulk.length} active drivers`);
      }

      // 2. Handle Expired Drivers (Auto-Offline)
      if (expiredDriverIds.length > 0) {
        console.log(`🔴 [AUTO-OFFLINE] Detected ${expiredDriverIds.length} stale drivers`);

        for (const dId of expiredDriverIds) {
          // Remove from the hash so we don't keep processing them every 15s
          await redis.hDel("driver_locations", dId);

          // Update DB
          const res = await driversCol.updateOne(
            { _id: dId, is_online: true }, // Only update if they were online
            { $set: { is_online: false, is_working_today: false } }
          );

          if (res.modifiedCount > 0) {
            console.log(`📉 Driver ${dId} set to offline via timeout watcher`);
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