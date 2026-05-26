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

      const bulk = [];

      for (const [driver_id, json] of entries) {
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
          },
        });
      }

      if (bulk.length > 0) {
        await driversCol.bulkWrite(bulk, { ordered: false });
      }

    } catch (err) {
      console.error("❌ locationSyncWorker error:", err);
    }
  }, 15000);

  console.log("✅ Location sync worker started");
}

module.exports = { startLocationSyncWorker };