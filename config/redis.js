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
    let parsedUrl = REDIS_URL ? REDIS_URL.trim() : "";

    // 🔴 CRITICAL FIX FOR RAILWAY: Railway's external TCP proxy (roundhouse.proxy.rlwy.net) 
    // often resets the connection (ECONNRESET) if Node.js sends the username "default" 
    // during the authentication handshake (AUTH default <password>). 
    // Python ignores the username, which is why Python works. We must strip it for Node.
    if (parsedUrl.startsWith("redis://default:")) {
      parsedUrl = parsedUrl.replace("redis://default:", "redis://:");
    }

    const redactedUrl = parsedUrl.replace(/:([^:@]+)@/, ':***@');
    console.log(`📡 Connecting Redis to: ${redactedUrl}`);

    pubClient = createClient({
      url: parsedUrl,
      pingInterval: 10000,
      socket: {
        family: 4, // Force IPv4 (Node 18+ IPv6 resolution often causes ECONNRESET)
        keepAlive: 10000,
        reconnectStrategy: (retries) => {
          console.log(`Redis reconnecting... attempt ${retries}`);
          return Math.min(retries * 100, 3000);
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