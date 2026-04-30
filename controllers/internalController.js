const { ObjectId } = require("mongodb");
const axios = require("axios");
const { collections } = require("../config/db");
const { safeObjectId, broadcastUpdate, emitStatusUpdate } = require("../utils/helpers");
const { updateDriverLocation } = require("../services/locationService");

module.exports = (io) => {
  // Receive status updates (accepted, picked_up, delivered) from Python Worker
  // Receive status updates (accepted, picked_up, delivered) from Python Worker
  const statusSync = async (req, res) => {
    try {
      const { order_id, ...updates } = req.body;
      // Remove fields that shouldn't be in the $set update
      delete updates._id;
      delete updates.order_id;

      const _id = safeObjectId(order_id || req.body._id);
      
      console.log(`🔌 Incoming status-sync from Python: ID=${order_id} Status=${updates.status}`);

      if (!_id) {
        console.error("❌ statusSync: Invalid Order ID provided");
        return res.status(400).json({ error: "Invalid ID" });
      }

      // Update the database
      const result = await collections.ordersCol.findOneAndUpdate(
        { _id },
        { $set: { ...updates, updatedAt: new Date() } },
        { returnDocument: "after" }
      );

      // Handle both driver versions
      const updatedDoc = (result && result.value) ? result.value : result;

      if (updatedDoc) {
        const sanitized = { ...updatedDoc, _id: updatedDoc._id.toString() };
        
        // Use standard helpers to ensure matching payload structure
        broadcastUpdate(io, sanitized);
        emitStatusUpdate(io, sanitized);
        
        console.log(`✅ Status Sync Success: ${order_id} -> ${updates.status}`);
      } else {
        console.warn(`⚠️ Status Sync: Order ${order_id} not found in DB. Emitting lightweight update.`);
        // Fallback: Notify dashboard even if DB update failed
        io.emit("order_status_updated", { ...updates, order_id: String(_id) });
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
      if (_id) {
        await collections.driversCol.updateOne({ _id }, { $set: { is_online } });
      }

      io.emit("driver_status_updated", { driver_id, is_online });
      res.json({ success: true });
    } catch (err) {
      console.error("driver-status-sync error:", err);
      res.status(500).json({ error: "Failed" });
    }
  };

  // HTTP fallback for driver location from Python worker
  const driverLocation = async (req, res) => {
    try {
      const { driver_id, latitude, longitude } = req.body;
      if (!driver_id || latitude == null || longitude == null) {
        return res.status(400).json({ error: "Missing required fields" });
      }

      const timestamp = Date.now();
      await updateDriverLocation(io, driver_id, latitude, longitude, timestamp);
      res.json({ success: true });
    } catch (err) {
      console.error("❌ /api/internal/driver-location error:", err);
      res.status(500).json({ error: "Internal server error" });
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

  // Notify driver app proxy to Python
  const notifyDriverApp = async (req, res) => {
    try {
      const { delivery_id, driver_id } = req.body;
      if (!delivery_id || !driver_id) {
        return res.status(400).json({ success: false, message: "Missing ID info" });
      }

      console.log(`Order Found! Forwarding to Python...`);
      const PYTHON_URL = process.env.PYTHON_BACKEND_URL || "https://driverappserver-production.up.railway.app";
      const INTERNAL_KEY = process.env.INTERNAL_API_KEY || "your-internal-key";

      const response = await axios.post(`${PYTHON_URL}/api/internal/notify_driver`, { 
        delivery_id, 
        driver_id 
      }, {
        headers: { "x-internal-key": INTERNAL_KEY }
      });

      return res.json(response.data);
    } catch (error) {
      console.error(" Node Proxy Error:", error.message);
      return res.status(500).json({ success: false, error: error.message });
    }
  };

  // Sync availability from Python Backend
  const syncAvailability = async (req, res) => {
    try {
      const { driver_id, is_available } = req.body;
      console.log(`📡 Availability Sync: ${driver_id} -> ${is_available ? 'ON' : 'OFF'}`);

      const _id = safeObjectId(driver_id);
      if (_id) {
        await collections.driversCol.updateOne(
          { _id }, 
          { $set: { is_working_today: is_available, last_availability_update: new Date() } }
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
  };
};
