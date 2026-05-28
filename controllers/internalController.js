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

  // Sync driver online/offline status from Python Backend
  const driverStatusSync = async (req, res) => {
    try {
      const { driver_id, is_online } = req.body;
      if (!driver_id) return res.status(400).json({ error: "Missing driver_id" });

      console.log(`📡 Driver Status Sync: ${driver_id} -> ${is_online ? 'ONLINE' : 'OFFLINE'}`);

      const _id = safeObjectId(driver_id);
      const now = new Date();
      const updateFields = { is_online };

      if (_id) {
        if (is_online) {
          updateFields.last_heartbeat = now;
          updateFields.last_seen = now;
        } else {
          // When going offline, set last_seen to now and clear availability
          updateFields.last_seen = now;
          updateFields.is_working_today = false;
        }
        await collections.driversCol.updateOne({ _id }, { $set: updateFields });
      }

      io.emit("driver_status_updated", {
        driver_id,
        is_online,
        last_seen: updateFields.last_seen || now
      });

      // Also emit availability update when going offline
      if (!is_online) {
        io.emit("driver_availability_updated", { driver_id, is_available: false });
      }
      res.json({ success: true });
    } catch (err) {
      console.error("driver-status-sync error:", err);
      res.status(500).json({ error: "Failed" });
    }
  };

  // Real-time location relay: called by Python Flask once per throttle window (max every 5s per driver).
  // Broadcasts coordinates to the dashboard via Socket.IO immediately.
  // MongoDB lat/lng persistence is handled in bulk every 15s by the locationSync worker —
  // no DB write here keeps this endpoint at near-zero latency.
  const driverLocation = async (req, res) => {
    try {
      const { driver_id, latitude, longitude, accuracy, timestamp } = req.body;
      if (!driver_id || latitude == null || longitude == null) {
        return res.status(400).json({ error: "Missing required fields" });
      }

      const ts = timestamp || new Date().toISOString();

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
      if (!delivery_id || !Array.isArray(driver_ids)) {
        return res.status(400).json({ success: false, message: "Missing required fields" });
      }

      const _id = safeObjectId(delivery_id);
      if (_id) {
        await collections.ordersCol.updateOne(
          { _id },
          { $set: { broadcast_at: new Date() } }
        );
        console.log(`💾 Saved broadcast_at timestamp for order ${delivery_id}`);
      }

      console.log(`📢 Broadcasting delivery ${delivery_id} to nearby drivers:`, driver_ids);

      const response = await axios.post(
        `${PYTHON_BACKEND_URL}/api/internal/notify_nearby_drivers`,
        { delivery_id, driver_ids },
        { headers: { "x-internal-key": process.env.INTERNAL_KEY || "tolo_internal_secret_2024" } }
      );

      const count = response.data?.notified_count ?? 0;
      console.log(`✅ Nearby broadcast sent to ${count} drivers for delivery ${delivery_id}`);
      return res.json({ success: true, notified_count: count });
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

  return {
    statusSync, driverStatusSync, driverLocation,
    newOrderSync, notifyDriverApp, syncAvailability, updateAvailability,
    broadcastToAllDrivers, broadcastNearbyDrivers,
  };
};
