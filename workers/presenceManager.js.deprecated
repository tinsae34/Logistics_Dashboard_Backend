/**
 * PRESENCE MANAGER - Single Source of Truth for Driver Online/Offline Status
 * 
 * Architecture:
 * - Redis TTL keys (driver_presence:{id}) are the ONLY authority for presence
 * - Heartbeats ONLY refresh Redis TTL (no MongoDB writes)
 * - Keyspace expiration listener handles offline transitions
 * - MongoDB is updated ONLY when keys expire (batched)
 */

const { createClient } = require("redis");
const { safeObjectId } = require("../utils/helpers");

const REDIS_URL = process.env.REDIS_URL;
const PRESENCE_TTL = 90; // seconds - driver goes offline if no heartbeat for 90s

class PresenceManager {
    constructor(driversCol, io) {
        this.driversCol = driversCol;
        this.io = io;
        this.redis = null;
        this.subscriber = null;
        this.offlineQueue = new Set(); // Batch offline updates
    }

    async init() {
        if (!REDIS_URL) {
            console.log("⚠️ PresenceManager: Redis not configured, presence tracking disabled");
            return;
        }

        try {
            // Main Redis client for presence operations
            this.redis = createClient({ url: REDIS_URL });
            this.redis.on("error", (err) => console.error("PresenceManager Redis error:", err));
            await this.redis.connect();

            // Separate subscriber for keyspace events
            this.subscriber = createClient({ url: REDIS_URL });
            this.subscriber.on("error", (err) => console.error("PresenceManager subscriber error:", err));
            await this.subscriber.connect();

            // Subscribe to key expiration events
            await this.subscriber.pSubscribe("__keyevent@0__:expired", (key) => {
                this.handleKeyExpiration(key);
            });

            // Start batch processor for offline updates
            this.startBatchProcessor();

            console.log("✅ PresenceManager initialized");
        } catch (err) {
            console.error("❌ PresenceManager init failed:", err);
        }
    }

    /**
     * Mark driver as online - called when driver connects or sends heartbeat
     */
    async setDriverOnline(driverId) {
        if (!this.redis) return false;

        try {
            const key = `driver_presence:${driverId}`;
            const wasOnline = await this.redis.exists(key);

            // Set/refresh TTL key
            await this.redis.setEx(key, PRESENCE_TTL, Date.now().toString());

            // If driver was offline, update MongoDB immediately and broadcast
            if (!wasOnline) {
                const _id = safeObjectId(driverId);
                if (_id) {
                    const now = new Date();
                    await this.driversCol.updateOne(
                        { _id },
                        {
                            $set: {
                                is_online: true,
                                last_seen: now,
                                last_heartbeat: now
                            }
                        }
                    );

                    // Broadcast online status
                    this.io.emit("driver_status_updated", {
                        driver_id: driverId,
                        is_online: true,
                        last_seen: now
                    });

                    console.log(`🟢 Driver ${driverId} is now ONLINE`);
                }
            }

            return true;
        } catch (err) {
            console.error(`❌ Error setting driver ${driverId} online:`, err);
            return false;
        }
    }

    /**
     * Refresh driver heartbeat - ONLY updates Redis TTL
     */
    async refreshHeartbeat(driverId) {
        if (!this.redis) return false;

        try {
            const key = `driver_presence:${driverId}`;
            const exists = await this.redis.exists(key);

            if (exists) {
                // Just refresh TTL, no MongoDB write
                await this.redis.expire(key, PRESENCE_TTL);
                return true;
            } else {
                // Driver wasn't online, mark them online
                return await this.setDriverOnline(driverId);
            }
        } catch (err) {
            console.error(`❌ Error refreshing heartbeat for ${driverId}:`, err);
            return false;
        }
    }

    /**
     * Handle Redis key expiration - driver went offline
     */
    async handleKeyExpiration(key) {
        if (!key.startsWith("driver_presence:")) return;

        const driverId = key.replace("driver_presence:", "");
        if (!driverId) return;

        // Add to batch queue for processing
        this.offlineQueue.add(driverId);
        console.log(`🔴 Driver ${driverId} presence key expired, queued for offline processing`);
    }

    /**
     * Batch process offline drivers every 5 seconds
     */
    startBatchProcessor() {
        setInterval(async () => {
            if (this.offlineQueue.size === 0) return;

            const driversToProcess = Array.from(this.offlineQueue);
            this.offlineQueue.clear();

            try {
                const now = new Date();
                const bulkOps = [];

                for (const driverId of driversToProcess) {
                    const _id = safeObjectId(driverId);
                    if (!_id) continue;

                    bulkOps.push({
                        updateOne: {
                            filter: { _id },
                            update: {
                                $set: {
                                    is_online: false,
                                    socket_id: null,
                                    last_seen: now,
                                    is_working_today: false // Auto-disable availability when offline
                                }
                            }
                        }
                    });
                }

                if (bulkOps.length > 0) {
                    await this.driversCol.bulkWrite(bulkOps, { ordered: false });
                    console.log(`📦 Batch processed ${bulkOps.length} drivers offline`);

                    // Broadcast all offline events
                    for (const driverId of driversToProcess) {
                        this.io.emit("driver_status_updated", {
                            driver_id: driverId,
                            is_online: false,
                            last_seen: now
                        });

                        this.io.emit("driver_availability_updated", {
                            driver_id: driverId,
                            is_available: false
                        });
                    }
                }
            } catch (err) {
                console.error("❌ Batch offline processing error:", err);
                // Re-add failed drivers to queue
                driversToProcess.forEach(id => this.offlineQueue.add(id));
            }
        }, 5000); // Process every 5 seconds
    }

    /**
     * Manually set driver offline (e.g., on disconnect)
     */
    async setDriverOffline(driverId) {
        if (!this.redis) return false;

        try {
            const key = `driver_presence:${driverId}`;
            await this.redis.del(key);

            // Add to offline queue for batch processing
            this.offlineQueue.add(driverId);

            return true;
        } catch (err) {
            console.error(`❌ Error setting driver ${driverId} offline:`, err);
            return false;
        }
    }

    /**
     * Check if driver is online (query Redis)
     */
    async isDriverOnline(driverId) {
        if (!this.redis) return false;

        try {
            const key = `driver_presence:${driverId}`;
            return await this.redis.exists(key) === 1;
        } catch (err) {
            console.error(`❌ Error checking driver ${driverId} presence:`, err);
            return false;
        }
    }

    /**
     * Get all online drivers
     */
    async getOnlineDrivers() {
        if (!this.redis) return [];

        try {
            const keys = await this.redis.keys("driver_presence:*");
            return keys.map(key => key.replace("driver_presence:", ""));
        } catch (err) {
            console.error("❌ Error getting online drivers:", err);
            return [];
        }
    }
}

module.exports = { PresenceManager };
