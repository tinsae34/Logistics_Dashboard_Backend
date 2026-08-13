const { collections } = require("../config/db");
const { getPubClient } = require("../config/redis");
const { safeObjectId } = require("../utils/helpers");

let isRunning = false;
let lastId = "$"; // Start from latest messages

/**
 * Start consuming driver location updates from Redis Stream
 * This eliminates duplicate writes by having a single write path:
 * Driver App → Python → Redis Stream → Node.js Consumer → MongoDB + Socket.IO
 */
async function startLocationStreamConsumer(io) {
    if (isRunning) {
        console.log("⚠️ Location stream consumer already running");
        return;
    }

    isRunning = true;
    const redis = getPubClient();

    if (!redis) {
        console.error("❌ Redis not available, cannot start location stream consumer");
        isRunning = false;
        return;
    }

    console.log("🚀 Starting Redis Stream consumer for driver locations...");

    // Background processing loop
    (async () => {
        while (isRunning) {
            try {
                // Read from stream with blocking (1 second timeout)
                const results = await redis.xRead(
                    { key: "driver_location_stream", id: lastId },
                    { BLOCK: 1000, COUNT: 100 } // Process up to 100 messages at once
                );

                if (!results || results.length === 0) {
                    continue; // No new messages, loop again
                }

                for (const streamEntry of results) {
                    const messages = streamEntry.messages;

                    for (const message of messages) {
                        lastId = message.id; // Update cursor

                        try {
                            const data = JSON.parse(message.message.data);
                            await processLocationUpdate(data, io);
                        } catch (parseErr) {
                            console.error(`❌ Failed to process stream message ${message.id}:`, parseErr.message);
                        }
                    }
                }
            } catch (err) {
                if (err.message && err.message.includes("NOGROUP")) {
                    console.log("📝 Creating consumer group for driver location stream...");
                    // Consumer group doesn't exist yet - this is optional but useful for scaling
                    continue;
                }
                console.error("❌ Redis Stream consumer error:", err.message);
                await new Promise(resolve => setTimeout(resolve, 5000)); // Wait 5s before retry
            }
        }

        console.log("🛑 Location stream consumer stopped");
    })();
}

/**
 * Process a single location update from the stream
 * Writes to MongoDB and broadcasts to dashboard via Socket.IO
 */
async function processLocationUpdate(data, io) {
    const { driver_id, latitude, longitude, accuracy, speed, heading, updated_at } = data;

    if (!driver_id || latitude == null || longitude == null) {
        console.warn("⚠️ Invalid location data in stream:", data);
        return;
    }

    // Filter low-accuracy readings
    if (accuracy != null && parseFloat(accuracy) > 100.0) {
        console.log(`📡 Filtered low-accuracy location for driver ${driver_id} (${accuracy}m)`);
        return;
    }

    const _id = safeObjectId(driver_id);
    const timestamp = updated_at || new Date().toISOString();

    // Write to MongoDB (Python already wrote to Redis)
    if (_id) {
        const updateDoc = {
            latitude: parseFloat(latitude),
            longitude: parseFloat(longitude),
            location: {
                type: "Point",
                coordinates: [parseFloat(longitude), parseFloat(latitude)]
            },
            last_location_update: new Date(timestamp)
        };

        if (speed != null) updateDoc.speed = parseFloat(speed);
        if (heading != null) updateDoc.heading = parseFloat(heading);

        await collections.driversCol.updateOne(
            { _id },
            { $set: updateDoc }
        ).catch(err => {
            console.error(`❌ MongoDB location update failed for driver ${driver_id}:`, err.message);
        });
    }

    // Broadcast to dashboard via Socket.IO
    io.to("admin_room").emit("driver_location_updated", {
        driver_id: String(driver_id),
        latitude: parseFloat(latitude),
        longitude: parseFloat(longitude),
        accuracy: accuracy != null ? parseFloat(accuracy) : null,
        speed: speed != null ? parseFloat(speed) : null,
        heading: heading != null ? parseFloat(heading) : null,
        timestamp,
        updated_at: timestamp,
    });
}

/**
 * Stop the stream consumer gracefully
 */
function stopLocationStreamConsumer() {
    console.log("🛑 Stopping location stream consumer...");
    isRunning = false;
}

module.exports = {
    startLocationStreamConsumer,
    stopLocationStreamConsumer
};
