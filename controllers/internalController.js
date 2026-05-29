const { ObjectId } = require("mongodb");
const axios = require("axios");
const { collections } = require("../config/db");
const { safeObjectId, broadcastUpdate, emitStatusUpdate } = require("../utils/helpers");
const PYTHON_BACKEND_URL = (process.env.PYTHON_BACKEND_URL || "https://driverappserver-production.up.railway.app").replace(/\/+$/, "");
const { getPubClient } = require("../config/redis");

module.exports = (io) => {
  // Receive status updates (accepted, picked_up, delivered) from Python Worker
  const statusSync = async (req, res) => {
    try {
      const { order_id, ...updates } = req.body;
      const _id = safeObjectId(order_id || req.body._id);

      console.log(`🔌 Incoming status-sync from Python: ID=${order_id} Status=${updates.status}`);

      if (!_id) {
        console.error("❌ statusSync: Invalid Order ID provided");
        return res.status(400).json({ error: "Invalid ID" });
      }

      // Remove fields that should not be updated in the $set block (MongoDB immutability)
      delete updates._id;
      delete updates.order_id;

      // Update the database
      const result = await collections.ordersCol.findOneAndUpdate(
        { _id },
        { $set: { ...updates, updatedAt: new Date() } },
        { returnDocument: "after" }
      );

      // Handle both driver versions
      const updatedDoc = (result && result.value) ? result.value : result;

      if (updatedDoc) {
        const sanitized = {
          ...updatedDoc,
          _id: updatedDoc._id.toString(),
          order_id: updatedDoc._id.toString() // Ensure order_id is present for Dashboard mapping
        };

        // Use standard helpers to ensure matching payload structure
        broadcastUpdate(io, sanitized);
        emitStatusUpdate(io, sanitized);

        console.log(`✅ Status Sync Success: ${order_id} -> ${updates.status}`);
      } else {
        console.warn(`⚠️ Status Sync: Order ${order_id} not found in DB. Emitting lightweight update.`);
        // Fallback: Notify dashboard even if DB update failed (could be race condition)
        const fallbackData = {
          ...updates,
          _id: String(_id),
          order_id: String(_id) // Include both for safety
        };
        io.emit("order_status_updated", fallbackData);
      }

      res.json({ success: true });
    } catch (err) {
      console.error("❌ statusSync error:", err);
      res.status(500).json({ error: "Sync failed" });
    }
  };

  const driverStatusSync = async (req, res) => {
    try {
      const { driver_id, is_online } = req.body;
      if (!driver_id) return res.status(400).json({ error: "Missing driver_id" });

      const _id = safeObjectId(driver_id);
      const now = new Date();

      const updateFields = {
        last_seen: now
      };

      if (is_online) {
        updateFields.is_online = true;
        updateFields.last_heartbeat = now;
      }

      if (_id) {
        await collections.driversCol.updateOne(
          { _id },
          { $set: updateFields }
        );
      }

      // IMPORTANT: throttle offline events
      if (is_online) {
        io.to("admin_room").emit("driver_status_updated", {
          driver_id,
          is_online: true,
          last_seen: now
        });
      }

      res.json({ success: true });

    } catch (err) {
      console.error("driver-status-sync error:", err);
      res.status(500).json({ error: "Failed" });
    }
  };

  // Real-time location relay: called by Python Flask once per throttle window (max every 5s per driver).
  // Broadcasts coordinates to the dashboard via Socket.IO immediately.
  // MongoDB lat/lng persistence is handled directly here as well to ensure up-to-date geospatial queries.
  const driverLocation = async (req, res) => {
    try {
      const { driver_id, latitude, longitude, accuracy, timestamp } = req.body;
      if (!driver_id || latitude == null || longitude == null) {
        return res.status(400).json({ error: "Missing required fields" });
      }

      // Filter out poor GPS accuracy updates to prevent marker jumping (e.g. cell tower triangulation)
      if (accuracy != null && parseFloat(accuracy) > 100.0) {
        console.log(`📡 [driverLocation] Discarded low-accuracy coordinate fix for driver ${driver_id} (${accuracy}m)`);
        return res.json({ success: true, filtered: true, message: "Filtered due to poor accuracy" });
      }

      const ts = timestamp || new Date().toISOString();

      // ── Update MongoDB with Coordinates & GeoJSON Point ──
      const _id = safeObjectId(driver_id);
      if (_id) {
        await collections.driversCol.updateOne(
          { _id },
          {
            $set: {
              latitude: parseFloat(latitude),
              longitude: parseFloat(longitude),
              location: {
                type: "Point",
                coordinates: [parseFloat(longitude), parseFloat(latitude)]
              },
              last_location_update: new Date(ts)
            }
          }
        ).catch(e => console.error("❌ Error updating Mongo driver location:", e));
      }

      // ── Store coordinates in Redis GEO set for optimization ──
      const redis = getPubClient();
      if (redis) {
        try {
          await redis.geoAdd("driver_locations_geo", {
            longitude: parseFloat(longitude),
            latitude: parseFloat(latitude),
            member: String(driver_id)
          });
        } catch (redisErr) {
          console.error("❌ Redis GEOADD failed:", redisErr.message);
        }
      }

      // Broadcast to all dashboard clients for live map updates
      io.emit("driver_location_updated", {
        driver_id: String(driver_id),
        latitude: parseFloat(latitude),
        longitude: parseFloat(longitude),
        accuracy: accuracy != null ? parseFloat(accuracy) : null,
        timestamp: ts,
        updated_at: ts,
      });

      res.json({ success: true });
    } catch (err) {
      console.error("driverLocation error:", err);
      res.status(500).json({ error: "Failed" });
    }
  };

  // Sync new order from Python Backend (Mini App)
  const newOrderSync = async (req, res) => {
    try {
      const { order_id } = req.body;
      const _id = safeObjectId(order_id);
      if (!_id) return res.status(400).json({ error: "Invalid ID" });

      const order = await collections.ordersCol.findOne({ _id });
      if (!order) return res.status(404).json({ error: "Order not found" });

      const sanitized = { ...order, _id: order._id.toString() };
      io.emit("order_created", sanitized);
      console.log(`🚀 Real-time broadcast for new order: ${order_id}`);

      res.json({ success: true });
    } catch (err) {
      console.error("❌ New order sync error:", err);
      res.status(500).json({ error: "Sync failed" });
    }
  };

  // Broadcast delivery to ALL online drivers (proxy to Python)
  const broadcastToAllDrivers = async (req, res) => {
    try {
      const { delivery_id } = req.body;
      if (!delivery_id) {
        return res.status(400).json({ success: false, message: "Missing delivery_id" });
      }

      console.log(`📢 Broadcasting delivery ${delivery_id} to all online drivers...`);

      const response = await axios.post(
        `${PYTHON_BACKEND_URL}/api/internal/notify_all_drivers`,
        { delivery_id },
        { headers: { "x-internal-key": process.env.INTERNAL_KEY || "tolo_internal_secret_2024" } }
      );

      const count = response.data?.notified_count ?? 0;
      console.log(`✅ Broadcast sent to ${count} drivers for delivery ${delivery_id}`);
      return res.json({ success: true, notified_count: count });
    } catch (error) {
      console.error("❌ Broadcast to all drivers failed:", error.message);
      return res.status(500).json({ success: false, error: error.message });
    }
  };

  // Broadcast delivery to SPECIFIC nearby drivers (proxy to Python)
  const broadcastNearbyDrivers = async (req, res) => {
    try {
      const { delivery_id, driver_ids } = req.body;
      if (!delivery_id) {
        return res.status(400).json({ success: false, message: "Missing required field: delivery_id" });
      }

      const _id = safeObjectId(delivery_id);
      if (!_id) {
        return res.status(400).json({ success: false, message: "Invalid delivery_id format" });
      }

      // Fetch the order to get its pickupLocation
      const order = await collections.ordersCol.findOne({ _id });
      if (!order) {
        return res.status(404).json({ success: false, message: "Order not found" });
      }

      let resolvedDriverIds = driver_ids;

      if (!Array.isArray(resolvedDriverIds) || resolvedDriverIds.length === 0) {
        resolvedDriverIds = [];
        if (order.pickupLocation) {
          try {
            // Find nearby available drivers using MongoDB $near query (max 5 km radius)
            const nearbyDrivers = await collections.driversCol.find({
              is_online: true,
              location: {
                $near: {
                  $geometry: order.pickupLocation,
                  $maxDistance: 5000 // 5 km search radius in meters
                }
              }
            }).toArray();
            resolvedDriverIds = nearbyDrivers.map(d => d._id.toString());
            console.log(`🔍 [broadcastNearbyDrivers] Resolved ${resolvedDriverIds.length} nearby drivers via MongoDB $near.`);
          } catch (mongoGeoErr) {
            console.error("❌ MongoDB Geospatial search inside broadcast failed:", mongoGeoErr.message);
          }

          // Fallback/Parallel Redis GEO search if MongoDB search failed or is empty
          if (resolvedDriverIds.length === 0) {
            const redis = getPubClient();
            if (redis) {
              try {
                const [lng, lat] = order.pickupLocation.coordinates;
                let redisResults = [];
                try {
                  redisResults = await redis.geoSearch(
                    "driver_locations_geo",
                    { longitude: lng, latitude: lat },
                    { radius: 5, unit: "km" }
                  );
                } catch (err) {
                  redisResults = await redis.geoRadius(
                    "driver_locations_geo",
                    { longitude: lng, latitude: lat },
                    5,
                    "km"
                  );
                }
                resolvedDriverIds = (redisResults || []).map(r => typeof r === "string" ? r : r.member);
                console.log(`🚀 [broadcastNearbyDrivers] Resolved ${resolvedDriverIds.length} nearby drivers via Redis GEO.`);
              } catch (redisGeoErr) {
                console.error("❌ Redis GEO search inside broadcast failed:", redisGeoErr.message);
              }
            }
          }
        }
      }

      if (resolvedDriverIds.length === 0) {
        return res.status(404).json({ success: false, message: "No nearby online drivers found to notify!" });
      }

      // Addis Ababa is UTC+3. Generate the ISO string with the +03:00 offset.
      const addisTimeIso = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().replace("Z", "+03:00");
      await collections.ordersCol.updateOne(
        { _id },
        { $set: { broadcast_at: addisTimeIso } }
      );
      console.log(`💾 Saved broadcast_at ISO timestamp: ${addisTimeIso} for order ${delivery_id}`);

      console.log(`📢 Broadcasting delivery ${delivery_id} to nearby drivers:`, resolvedDriverIds);

      const response = await axios.post(
        `${PYTHON_BACKEND_URL}/api/internal/notify_nearby_drivers`,
        { delivery_id, driver_ids: resolvedDriverIds },
        { headers: { "x-internal-key": process.env.INTERNAL_KEY || "tolo_internal_secret_2024" } }
      );

      const count = response.data?.notified_count ?? 0;
      console.log(`✅ Nearby broadcast sent to ${count} drivers for delivery ${delivery_id}`);
      return res.json({ success: true, notified_count: count, driver_ids: resolvedDriverIds });
    } catch (error) {
      console.error("❌ Broadcast to nearby drivers failed:", error.message);
      return res.status(500).json({ success: false, error: error.message });
    }
  };

  // Notify driver app proxy to Python
  const notifyDriverApp = async (req, res) => {
    try {
      const { delivery_id, driver_id } = req.body;
      if (!delivery_id || !driver_id) {
        return res.status(400).json({ success: false, message: "Missing ID info" });
      }

      let order;
      order = await collections.ordersCol.findOne({ _id: delivery_id });
      if (!order) {
        try {
          order = await collections.ordersCol.findOne({ _id: new ObjectId(delivery_id) });
        } catch (err) {
          console.log("Invalid ObjectId format, skipping check.");
        }
      }

      if (!order) {
        console.log(` Order ${delivery_id} NOT FOUND in any format.`);
        return res.status(404).json({ success: false, message: "Order not found in Database" });
      }

      console.log(`Order Found! Forwarding to Python: ${PYTHON_BACKEND_URL}/api/internal/notify_driver`);
      const response = await axios.post(
        `${PYTHON_BACKEND_URL}/api/internal/notify_driver`,
        { delivery_id, driver_id },
        {
          headers: { "x-internal-key": process.env.INTERNAL_KEY || "tolo_internal_secret_2024" },
          timeout: 10000,
        }
      );

      return res.json(response.data);
    } catch (error) {
      console.error(" Node Proxy Error:", error.message);
      return res.status(500).json({ success: false, error: error.message });
    }
  };

  // Sync availability from Python Backend — persists to DB so refreshes show correct state
  const syncAvailability = async (req, res) => {
    try {
      const { driver_id, is_available } = req.body;
      if (!driver_id) return res.status(400).json({ error: "Missing driver_id" });

      console.log(`📋 Availability Sync: ${driver_id} -> ${is_available ? 'WORKING' : 'OFF'}`);

      const _id = safeObjectId(driver_id);
      if (_id) {
        await collections.driversCol.updateOne(
          { _id },
          { $set: { is_working_today: !!is_available, last_availability_update: new Date() } }
        );
      }

      io.emit("driver_availability_updated", { driver_id, is_available });
      res.json({ success: true });
    } catch (err) {
      console.error("sync-availability error:", err);
      res.status(500).json({ error: "Failed" });
    }
  };

  // Update Driver Availability (Daily Check-in from Driver App)
  const updateAvailability = async (req, res) => {
    try {
      const _id = safeObjectId(req.params.id);
      if (!_id) return res.status(400).json({ error: "Invalid ID" });

      const { is_available } = req.body;
      await collections.driversCol.updateOne(
        { _id },
        {
          $set: {
            is_working_today: !!is_available,
            last_availability_update: new Date()
          }
        }
      );

      console.log(`✅ Driver ${req.params.id} availability updated: ${is_available}`);
      io.emit("driver_availability_updated", { driver_id: req.params.id, is_available });
      res.json({ success: true });
    } catch (err) {
      console.error("updateAvailability error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  };
  const driverHeartbeat = async (req, res) => {
    try {
      const { driver_id } = req.body;

      if (!driver_id) {
        return res.status(400).json({ error: "Missing driver_id" });
      }

      const _id = safeObjectId(driver_id);
      const now = new Date();

      // 1. Update MongoDB heartbeat
      if (_id) {
        await collections.driversCol.updateOne(
          { _id },
          {
            $set: {
              last_heartbeat: now,
              last_seen: now,
              is_online: true
            }
          }
        );
      }

      // 2. Refresh Redis TTL key (THIS is what your monitor depends on)
      const redis = getPubClient();
      if (redis) {
        await redis.set(`driver_alive:${driver_id}`, "1", {
          EX: 60 // must match your Flask monitor TTL window
        });
      }

      return res.json({ success: true });
    } catch (err) {
      console.error("driverHeartbeat error:", err);
      return res.status(500).json({ error: "Heartbeat failed" });
    }
  };
  return {
    statusSync, driverStatusSync, driverLocation,
    newOrderSync, notifyDriverApp, syncAvailability, updateAvailability,
    broadcastToAllDrivers, broadcastNearbyDrivers, driverHeartbeat,
  };
};
