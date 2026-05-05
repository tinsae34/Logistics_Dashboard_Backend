const { getPubClient } = require("../config/redis");

function startLocationSyncWorker(driversCol) {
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

      for (let i = 0; i < entries.length; i++) {
        const [driver_id, json] = entries[i];
        const isActive = ttlResults[i][1];

        if (!isActive) continue;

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
              },
            },
            upsert: false,
          },
        });
      }

      if (bulk.length === 0) return;

      const result = await driversCol.bulkWrite(bulk, { ordered: false });

      console.log(`📍 Synced ${result.modifiedCount}/${bulk.length} drivers`);

    } catch (err) {
      console.error("❌ locationSyncWorker error:", err);
    }
  }, 15000);

  console.log("✅ Location sync worker started");
}

module.exports = { startLocationSyncWorker };