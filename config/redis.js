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
    let parsedUrl = REDIS_URL ? REDIS_URL.trim().replace(/^"|"$/g, '').replace(/^'|'$/g, '') : "";

    // 🔴 THE FINAL FIX: 
    // node-redis v4 has a known bug where if the URL is redis://:password@host
    // it extracts the username as "" (empty string) and sends `AUTH "" password`.
    // Railway Redis rejects both "default" and "" usernames. It only wants a raw password.
    // We must manually extract the password and pass it explicitly without any username.
    const urlObj = new URL(parsedUrl);
    const host = urlObj.hostname;
    const port = urlObj.port ? parseInt(urlObj.port) : 6379;
    const pwd = urlObj.password ? decodeURIComponent(urlObj.password) : undefined;

    console.log(`📡 Connecting Redis to: redis://${host}:${port}`);

    pubClient = createClient({
      socket: {
        host: host,
        port: port,
        family: 4, // Force IPv4
        keepAlive: 10000,
        reconnectStrategy: (retries) => {
          console.log(`Redis reconnecting... attempt ${retries}`);
          return Math.min(retries * 100, 3000);
        }
      },
      password: pwd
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