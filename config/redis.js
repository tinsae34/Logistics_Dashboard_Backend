const { createClient } = require("redis");
const { createAdapter } = require("@socket.io/redis-adapter");

const REDIS_URL = process.env.REDIS_URL;

let pubClient;
let subClient;

async function initRedis(io) {
  if (!REDIS_URL) {
    console.log("⚠️ Redis disabled");
    return;
  }

  try {
    console.log("📡 Connecting Redis...");

    pubClient = createClient({ url: REDIS_URL });
    subClient = pubClient.duplicate();

    pubClient.on("error", (err) => console.error("Redis pub error:", err));
    subClient.on("error", (err) => console.error("Redis sub error:", err));

    await pubClient.connect();
    await subClient.connect();

    // ✅ ONLY PURPOSE: Socket.IO scaling
    io.adapter(createAdapter(pubClient, subClient));

    console.log("✅ Socket.IO Redis adapter active");
  } catch (err) {
    console.error("❌ Redis init failed:", err);
    pubClient = null;
    subClient = null;
  }
}

function getPubClient() {
  return pubClient;
}

module.exports = {
  initRedis,
  getPubClient,
};