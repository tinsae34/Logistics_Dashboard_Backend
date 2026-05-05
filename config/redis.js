const { createClient } = require("redis");
const { createAdapter } = require("@socket.io/redis-adapter");

const REDIS_URL = process.env.REDIS_URL || "redis://redis:6379";

let pubClient = null;
let subClient = null;

/**
 * Initialize Redis clients and wire Socket.IO adapter.
 * @param {import("socket.io").Server} io
 */
async function initRedis(io) {
  if (!REDIS_URL) {
    console.log("⚠️ REDIS_URL not set — running without Redis");
    return;
  }

  try {
    console.log(`📡 Connecting to Redis at: ${REDIS_URL}`);
    pubClient = createClient({ url: REDIS_URL });
    subClient = pubClient.duplicate();

    await Promise.all([pubClient.connect(), subClient.connect()]);

    // Wire Socket.IO adapter so rooms/events work across instances
    io.adapter(createAdapter(pubClient, subClient));
    console.log("✅ Socket.IO Redis Adapter connected.");

    // Subscribe to location channel published by Python and other instances
    subClient.subscribe("driver_location", (message) => {
      try {
        const data = JSON.parse(message);
        io.emit("driver_location_updated", data);
      } catch (e) {
        console.error("❌ Redis sub message parse error:", e);
      }
    });
  } catch (err) {
    console.error("⚠️ Redis Setup Error:", err);
    pubClient = null;
    subClient = null;
  }
}

function getPubClient() {
  return pubClient;
}

module.exports = { initRedis, getPubClient, REDIS_URL };
