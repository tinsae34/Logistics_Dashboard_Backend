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

    pubClient = createClient({ 
      url: REDIS_URL,
      pingInterval: 10000, // Send PING every 10 seconds to keep connection alive
      socket: {
        keepAlive: 10000,
        reconnectStrategy: (retries) => {
          console.log(`Redis reconnecting... attempt ${retries}`);
          return Math.min(retries * 100, 3000); // Exponential backoff max 3s
        }
      }
    });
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