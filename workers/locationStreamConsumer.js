const { getPubClient } = require("../config/redis");

const driverCache = new Map();
const lastEmit = new Map();

const EMIT_INTERVAL_MS = 3000;

function startLocationStream(io) {
    const redis = getPubClient();
    if (!redis) return;

    const STREAM = "driver_location_stream";
    const GROUP = "dashboard_group";
    const CONSUMER = "node_1";

    async function init() {
        try {
            await redis.xGroupCreate(STREAM, GROUP, "0", { MKSTREAM: true });
        } catch { }
    }

    async function processMessages(res) {
        if (!res) return;

        const toAck = [];

        for (const stream of res) {
            for (const msg of stream.messages) {

                let data;
                try {
                    data = JSON.parse(msg.message.data);
                } catch {
                    continue; // ❌ don't ACK bad data
                }

                const id = String(data.driver_id);
                const prev = driverCache.get(id);

                // Dedup
                if (prev?.updated_at === data.updated_at) {
                    toAck.push(msg.id);
                    continue;
                }

                // Store latest state
                driverCache.set(id, data);

                // ✅ ACK after successful processing
                toAck.push(msg.id);
            }
        }

        if (toAck.length > 0) {
            await redis.xAck(STREAM, GROUP, toAck);
        }
    }

    async function loop() {
        while (true) {
            try {
                // ✅ 1. Recover pending messages
                const pending = await redis.xReadGroup(
                    GROUP,
                    CONSUMER,
                    { key: STREAM, id: "0" },
                    { COUNT: 50 }
                );

                await processMessages(pending);

                // ✅ 2. Read new messages
                const res = await redis.xReadGroup(
                    GROUP,
                    CONSUMER,
                    { key: STREAM, id: ">" },
                    { COUNT: 100, BLOCK: 5000 }
                );

                await processMessages(res);

            } catch (err) {
                console.error("❌ Stream error:", err);
                await new Promise(r => setTimeout(r, 2000));
            }
        }
    }

    // ✅ Single global emitter (correct way)
    setInterval(() => {
        for (const [id, data] of driverCache) {
            io.to("admin_room").emit("driver_location_update", data);
        }
    }, EMIT_INTERVAL_MS);

    init().then(loop);

    console.log("✅ Location stream consumer started");
}

function getDriverLocations() {
    return Object.fromEntries(driverCache);
}

function removeDriverFromCache(driverId) {
    driverCache.delete(String(driverId));
    lastEmit.delete(String(driverId));
}

module.exports = {
    startLocationStream,
    getDriverLocations,
    removeDriverFromCache
};