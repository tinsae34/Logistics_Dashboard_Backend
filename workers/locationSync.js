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
      const activeLocations = []; // ← track for dashboard emit

      for (let i = 0; i < entries.length; i++) {
        const [driver_id, json] = entries[i];
        const isActive = ttlResults[i]; // Redis v4 returns a simple flat array of results

        if (!isActive) {
          expiredDriverIds.push(driver_id);
          continue;
        }

        let loc;
        try {
          loc = JSON.parse(json);
        } catch {
          continue;
        }

        // Collect for dashboard broadcast
        activeLocations.push({ driver_id, loc });

        bulk.push({
          updateOne: {
            filter: { _id: driver_id },
            update: {
              $set: {
                latitude: loc.latitude,
                longitude: loc.longitude,
                last_location_update: new Date(loc.updated_at || new Date()),
                last_heartbeat: new Date(loc.updated_at || new Date()),
                last_seen: new Date(loc.updated_at || new Date()),
                is_online: true,
              },
            },
            upsert: false,
          },
        });
      }

      // 1. Bulk update MongoDB
      if (bulk.length > 0) {
        const result = await driversCol.bulkWrite(bulk, { ordered: false });
        console.log(`📍 Synced ${result.modifiedCount}/${bulk.length} active drivers`);
      }

      // 2. ✅ Broadcast live locations to dashboard map
      if (io && activeLocations.length > 0) {
        for (const { driver_id, loc } of activeLocations) {
          io.to("admin_room").emit("driver_location_updated", {
            driver_id: String(driver_id),
            latitude: parseFloat(loc.latitude),
            longitude: parseFloat(loc.longitude),
            timestamp: loc.updated_at || new Date().toISOString(),
            updated_at: loc.updated_at || new Date().toISOString(),
          });
        }
      }

      // 3. Remove expired driver location hash entries
      if (expiredDriverIds.length > 0) {
        console.log(`🔄 [LOCATION CLEANUP] Removing ${expiredDriverIds.length} stale driver locations`);
        for (const dId of expiredDriverIds) {
          await redis.hDel("driver_locations", dId);
          // Also notify dashboard to remove stale marker
          if (io) {
            io.to("admin_room").emit("driver_location_removed", { driver_id: dId });
          }
        }
      }

    } catch (err) {
      console.error("❌ locationSyncWorker error:", err);
    }
  }, 3000); // ← reduced from 5000ms to 3000ms for smoother map updates

  console.log("✅ Location sync worker started (with real-time dashboard broadcast)");
}

module.exports = { startLocationSyncWorker };