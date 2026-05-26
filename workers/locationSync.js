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

      // 2. Handle Expired Driver Location Entries
      if (expiredDriverIds.length > 0) {
        console.log(`🔄 [LOCATION CLEANUP] Removing ${expiredDriverIds.length} stale driver locations`);

        for (const dId of expiredDriverIds) {
          await redis.hDel("driver_locations", dId);
        }
      }

    } catch (err) {
      console.error("❌ locationSyncWorker error:", err);
    }
  }, 5000);

  console.log("✅ Location sync worker started (with Auto-Offline)");
}

module.exports = { startLocationSyncWorker };