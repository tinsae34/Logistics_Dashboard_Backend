const { createClient } = require("redis");
const { safeObjectId } = require("../utils/helpers");

const REDIS_URL = process.env.REDIS_URL;

async function startPresenceKeyspaceListener(driversCol, io) {
  if (!REDIS_URL) {
    console.log("⚠️ presenceKeyspaceListener: REDIS_URL not configured");
    return;
  }

  const subscriber = createClient({ url: REDIS_URL });
  const cleanup = createClient({ url: REDIS_URL });

  subscriber.on("error", (err) => console.error("Redis keyspace listener error:", err));
  cleanup.on("error", (err) => console.error("Redis cleanup client error:", err));

  try {
    await subscriber.connect();
    await cleanup.connect();

    const config = await subscriber.configGet("notify-keyspace-events");
    const notifyValue = config["notify-keyspace-events"] || "";
    if (!notifyValue.includes("E") || !notifyValue.includes("x")) {
      console.warn(
        `⚠️ Redis keyspace notifications are not fully enabled (notify-keyspace-events=${notifyValue}). ` +
          "Enable with `notify-keyspace-events Ex` for expired events."
      );
    }

    await subscriber.pSubscribe("__keyevent@0__:expired", async (message) => {
      if (!message) return;

      if (message.startsWith("driver_presence:")) {
        const driverId = message.split(":")[1];
        if (!driverId) return;

        try {
          const objectId = safeObjectId(driverId);
          const filter = objectId ? { _id: objectId } : { _id: driverId };
          const now = new Date();
          const driver = await driversCol.findOne(filter);
          if (!driver || !driver.is_online) return;

          await driversCol.updateOne(filter, {
            $set: {
              is_online: false,
              is_working_today: false,
              last_seen: now,
            },
          });

          io.to("admin_room").emit("driver_status_updated", {
            driver_id: driverId,
            is_online: false,
            last_seen: now.toISOString(),
          });
          io.to("admin_room").emit("driver_availability_updated", {
            driver_id: driverId,
            is_available: false,
          });

          console.log(`🔴 Redis keyspace expired presence for driver ${driverId}. Marked offline.`);
        } catch (err) {
          console.error("❌ Presence expiration handler error:", err);
        }
      }

      if (message.startsWith("driver_location_ttl:")) {
        const driverId = message.split(":")[1];
        if (!driverId) return;

        try {
          await cleanup.hDel("driver_locations", driverId);
          io.emit("driver_location_removed", { driver_id: driverId });
          console.log(`🧹 Redis keyspace expired location for driver ${driverId}. Removed stale map entry.`);
        } catch (err) {
          console.error("❌ Location expiration cleanup error:", err);
        }
      }
    });

    console.log("✅ Redis keyspace subscriber listening for expired driver keys");
  } catch (err) {
    console.error("❌ Failed to start presenceKeyspaceListener:", err);
  }
}

module.exports = { startPresenceKeyspaceListener };