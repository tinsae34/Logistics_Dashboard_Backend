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

      if (message.startsWith("driver_location_ttl:")) {
        const driverId = message.split(":")[1];
        if (!driverId) return;

        io.emit("driver_location_removed", { driver_id: driverId });
      }
    });

    console.log("✅ Redis keyspace subscriber listening for expired driver keys");
  } catch (err) {
    console.error("❌ Failed to start presenceKeyspaceListener:", err);
  }
}

module.exports = { startPresenceKeyspaceListener };