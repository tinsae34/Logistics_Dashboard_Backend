const { ObjectId } = require("mongodb");
const axios = require("axios");
const { collections } = require("../config/db");
const { safeObjectId } = require("../utils/helpers");
const { updateDriverLocation } = require("../services/locationService");

module.exports = (io) => {
  // Receive status updates from Python Worker
  const statusSync = (req, res) => {
    const { order_id, status, completed_at } = req.body;
    io.emit("order_status_updated", { order_id, status, completed_at });
    res.status(200).send("Synced");
  };

  // Sync driver online/offline status from Python Backend
  const driverStatusSync = async (req, res) => {
    try {
      const { driver_id, is_online } = req.body;
      if (!driver_id) return res.status(400).json({ error: "Missing driver_id" });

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

      console.log(`Order Found! Forwarding to Python...`);
      const PYTHON_URL = "https://driverappserver-production.up.railway.app/";
      const response = await axios.post(PYTHON_URL, { delivery_id, driver_id });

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
      io.emit("driver_availability_updated", { driver_id, is_available });
      res.json({ success: true });
    } catch (err) {
      console.error("sync-availability error:", err);
      res.status(500).json({ error: "Failed" });
    }
  };

  return {
    statusSync, driverStatusSync, driverLocation,
    newOrderSync, notifyDriverApp, syncAvailability,
  };
};
