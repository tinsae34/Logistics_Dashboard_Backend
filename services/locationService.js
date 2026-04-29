const { getPubClient } = require("../config/redis");

/**
 * Store driver location in Redis (TTL 60s) + publish to channel.
 * Falls back to direct io.emit when Redis is unavailable.
 * @param {import("socket.io").Server} io
 */
const updateDriverLocation = async (io, driver_id, latitude, longitude, timestamp) => {
  const locData = { driver_id, latitude, longitude, timestamp };
  const pubClient = getPubClient();

  if (pubClient && pubClient.isOpen) {
    try {
      const key = `driver:${driver_id}:location`;
      await pubClient.setEx(key, 60, JSON.stringify(locData));
      await pubClient.publish("driver_location", JSON.stringify(locData));
    } catch (err) {
      console.error("⚠️ Redis location update error:", err.message);
      // Fallback: emit directly so the dashboard never goes dark
      io.emit("driver_location_updated", locData);
    }
  } else {
    // No Redis — emit directly (degraded mode)
    io.emit("driver_location_updated", locData);
  }
};

module.exports = { updateDriverLocation };
