const { getPubClient } = require("../config/redis");
const { safeObjectId } = require("../utils/helpers");

/**
 * Start the background worker that batch-flushes driver locations
 * from Redis → MongoDB every 15 seconds.
 * @param {import("mongodb").Collection} driversCol
 */
function startLocationSyncWorker(driversCol) {
  setInterval(async () => {
    const pubClient = getPubClient();
    if (!pubClient || !pubClient.isOpen || !driversCol) return;

    try {
      const keys = await pubClient.keys("driver:*:location");
      if (keys.length === 0) return;

      const values = await pubClient.mGet(keys);
      const bulkOps = [];

      for (const val of values) {
        if (!val) continue;
        const data = JSON.parse(val);
        if (data && data.driver_id) {
          bulkOps.push({
            updateOne: {
              filter: { _id: safeObjectId(data.driver_id) },
              update: {
                $set: {
                  latitude: data.latitude,
                  longitude: data.longitude,
                  last_location_update: new Date(data.timestamp),
                },
              },
            },
          });
        }
      }

      if (bulkOps.length > 0) {
        await driversCol.bulkWrite(bulkOps, { ordered: false });
        console.log(`💾 Batch flushed ${bulkOps.length} driver locations → MongoDB`);
      }
    } catch (err) {
      console.error("❌ Redis → MongoDB batch flush error:", err);
    }
  }, 15_000);
}

module.exports = { startLocationSyncWorker };
