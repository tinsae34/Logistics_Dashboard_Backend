/**
 * LOCATION MANAGER - Single Source of Truth for Driver Location
 * 
 * Architecture:
 * - Redis Stream (driver_location_stream) is the ONLY source of location data
 * - Stream consumer processes all location updates
 * - In-memory cache for fast reads (NOT source of truth)
 * - MongoDB writes are BATCHED every 10 seconds
 * - Deduplication by updated_at timestamp
 * - Backpressure protection with max cache size
 */

const { safeObjectId } = require("../utils/helpers");

const STREAM_NAME = "driver_location_stream";
const CONSUMER_GROUP = "dashboard_group";
const CONSUMER_NAME = "node_location_consumer";
const BATCH_INTERVAL_MS = 10000; // Batch MongoDB writes every 10 seconds
const EMIT_INTERVAL_MS = 3000; // Emit to Socket.IO every 3 seconds
const MAX_CACHE_SIZE = 5000; // Prevent memory overflow

class LocationManager {
    constructor(driversCol, io, redis) {
        this.driversCol = driversCol;
        this.io = io;
        this.redis = redis;

        // In-memory cache - NOT source of truth, just for fast reads
        this.locationCache = new Map();

        // Pending MongoDB writes (batched)
        this.pendingWrites = new Map();

        // Track last processed timestamp per driver (deduplication)
        this.lastProcessed = new Map();

        this.isRunning = false;
    }

    async init() {
        if (!this.redis) {
            console.log("⚠️ LocationManager: Redis not available, location tracking disabled");
            return;
        }

        try {
            // Create consumer group (idempotent)
            try {
                await this.redis.xGroupCreate(STREAM_NAME, CONSUMER_GROUP, "0", { MKSTREAM: true });
                console.log(`✅ Created consumer group: ${CONSUMER_GROUP}`);
            } catch (err) {
                if (err.message.includes("BUSYGROUP")) {
                    console.log(`ℹ️ Consumer group ${CONSUMER_GROUP} already exists`);
                } else {
                    throw err;
                }
            }

            // Start stream consumer
            this.startStreamConsumer();

            // Start batch MongoDB writer
            this.startBatchWriter();

            // Start Socket.IO emitter
            this.startSocketEmitter();

            console.log("✅ LocationManager initialized");
        } catch (err) {
            console.error("❌ LocationManager init failed:", err);
        }
    }

    /**
     * Stream consumer - processes location updates from Redis Stream
     */
    async startStreamConsumer() {
        this.isRunning = true;

        const processLoop = async () => {
            while (this.isRunning) {
                try {
                    // 1. Process pending messages first (recovery)
                    const pending = await this.redis.xReadGroup(
                        CONSUMER_GROUP,
                        CONSUMER_NAME,
                        [{ key: STREAM_NAME, id: "0" }],
                        { COUNT: 50, BLOCK: 0 }
                    );

                    if (pending) {
                        await this.processMessages(pending);
                    }

                    // 2. Read new messages
                    const messages = await this.redis.xReadGroup(
                        CONSUMER_GROUP,
                        CONSUMER_NAME,
                        [{ key: STREAM_NAME, id: ">" }],
                        { COUNT: 100, BLOCK: 5000 }
                    );

                    if (messages) {
                        await this.processMessages(messages);
                    }

                } catch (err) {
                    console.error("❌ Stream consumer error:", err);
                    await new Promise(resolve => setTimeout(resolve, 2000));
                }
            }
        };

        processLoop();
        console.log("✅ Location stream consumer started");
    }

    /**
     * Process messages from stream
     */
    async processMessages(streamData) {
        if (!streamData || streamData.length === 0) return;

        const toAck = [];

        for (const stream of streamData) {
            if (!stream.messages) continue;

            for (const msg of stream.messages) {
                try {
                    // Parse message data
                    let data;
                    try {
                        data = JSON.parse(msg.message.data);
                    } catch (parseErr) {
                        console.error("❌ Failed to parse message:", parseErr);
                        toAck.push(msg.id); // ACK bad data to skip it
                        continue;
                    }

                    const driverId = String(data.driver_id);
                    const updatedAt = data.updated_at || data.timestamp;

                    if (!driverId || !data.latitude || !data.longitude) {
                        console.warn("⚠️ Invalid location data, skipping:", data);
                        toAck.push(msg.id);
                        continue;
                    }

                    // Deduplication: skip if we've already processed this timestamp
                    const lastTimestamp = this.lastProcessed.get(driverId);
                    if (lastTimestamp === updatedAt) {
                        toAck.push(msg.id);
                        continue;
                    }

                    // Update deduplication tracker
                    this.lastProcessed.set(driverId, updatedAt);

                    // Backpressure protection
                    if (this.locationCache.size >= MAX_CACHE_SIZE) {
                        console.warn(`⚠️ Location cache at max size (${MAX_CACHE_SIZE}), clearing oldest entries`);
                        const oldestKeys = Array.from(this.locationCache.keys()).slice(0, 100);
                        oldestKeys.forEach(key => this.locationCache.delete(key));
                    }

                    // Update in-memory cache
                    const locationData = {
                        driver_id: driverId,
                        latitude: parseFloat(data.latitude),
                        longitude: parseFloat(data.longitude),
                        accuracy: data.accuracy != null ? parseFloat(data.accuracy) : null,
                        timestamp: updatedAt,
                        updated_at: updatedAt
                    };

                    this.locationCache.set(driverId, locationData);

                    // Queue for MongoDB batch write
                    this.pendingWrites.set(driverId, {
                        latitude: locationData.latitude,
                        longitude: locationData.longitude,
                        updated_at: new Date(updatedAt)
                    });

                    // ACK successful processing
                    toAck.push(msg.id);

                } catch (err) {
                    console.error("❌ Error processing message:", err);
                    // Don't ACK on error - will be retried
                }
            }
        }

        // Batch ACK all processed messages
        if (toAck.length > 0) {
            try {
                await this.redis.xAck(STREAM_NAME, CONSUMER_GROUP, toAck);
            } catch (ackErr) {
                console.error("❌ Error ACKing messages:", ackErr);
            }
        }
    }

    /**
     * Batch write locations to MongoDB every 10 seconds
     */
    startBatchWriter() {
        setInterval(async () => {
            if (this.pendingWrites.size === 0) return;

            const writes = Array.from(this.pendingWrites.entries());
            this.pendingWrites.clear();

            try {
                const bulkOps = writes.map(([driverId, data]) => {
                    const _id = safeObjectId(driverId);
                    if (!_id) return null;

                    return {
                        updateOne: {
                            filter: { _id },
                            update: {
                                $set: {
                                    latitude: data.latitude,
                                    longitude: data.longitude,
                                    last_location_update: data.updated_at
                                }
                            }
                        }
                    };
                }).filter(op => op !== null);

                if (bulkOps.length > 0) {
                    await this.driversCol.bulkWrite(bulkOps, { ordered: false });
                    console.log(`📦 Batch wrote ${bulkOps.length} location updates to MongoDB`);
                }
            } catch (err) {
                console.error("❌ Batch write error:", err);
                // Re-queue failed writes
                writes.forEach(([driverId, data]) => {
                    if (!this.pendingWrites.has(driverId)) {
                        this.pendingWrites.set(driverId, data);
                    }
                });
            }
        }, BATCH_INTERVAL_MS);

        console.log("✅ Location batch writer started");
    }

    /**
     * Emit location updates to Socket.IO every 3 seconds
     */
    startSocketEmitter() {
        setInterval(() => {
            if (this.locationCache.size === 0) return;

            for (const [driverId, data] of this.locationCache) {
                // Emit to admin room only (dashboard clients)
                this.io.to("admin_room").emit("driver_location_updated", data);
            }

            console.log(`📡 Emitted ${this.locationCache.size} location updates to dashboard`);
        }, EMIT_INTERVAL_MS);

        console.log("✅ Location socket emitter started");
    }

    /**
     * Get driver location from cache (fast read)
     */
    getDriverLocation(driverId) {
        return this.locationCache.get(String(driverId)) || null;
    }

    /**
     * Get all cached locations
     */
    getAllLocations() {
        return Object.fromEntries(this.locationCache);
    }

    /**
     * Remove driver from cache (called when driver goes offline)
     */
    removeDriver(driverId) {
        const removed = this.locationCache.delete(String(driverId));
        this.pendingWrites.delete(String(driverId));
        this.lastProcessed.delete(String(driverId));

        if (removed) {
            // Emit removal event
            this.io.emit("driver_location_removed", { driver_id: String(driverId) });
            console.log(`🗑️ Removed driver ${driverId} from location cache`);
        }

        return removed;
    }

    /**
     * Publish location update to stream (called by Python backend)
     */
    async publishLocation(driverId, latitude, longitude, accuracy = null, timestamp = null) {
        if (!this.redis) return false;

        try {
            const data = {
                driver_id: String(driverId),
                latitude: parseFloat(latitude),
                longitude: parseFloat(longitude),
                accuracy: accuracy != null ? parseFloat(accuracy) : null,
                timestamp: timestamp || new Date().toISOString(),
                updated_at: timestamp || new Date().toISOString()
            };

            await this.redis.xAdd(STREAM_NAME, "*", {
                data: JSON.stringify(data)
            });

            return true;
        } catch (err) {
            console.error("❌ Error publishing location to stream:", err);
            return false;
        }
    }

    /**
     * Stop the location manager
     */
    stop() {
        this.isRunning = false;
        console.log("🛑 LocationManager stopped");
    }
}

module.exports = { LocationManager };
