const { ObjectId } = require("mongodb");
const { collections } = require("../config/db");
const { safeObjectId } = require("../utils/helpers");

module.exports = (io) => {
  const getDrivers = async (req, res) => {
    try {
      const drivers = await collections.driversCol.find({}, {
        projection: {
          name: 1, phone: 1, vehicle_plate: 1, is_online: 1, balance: 1,
          driver_type: 1, last_token_update: 1, is_working_today: 1,
          latitude: 1, longitude: 1, last_location_update: 1
        }
      }).toArray();
      res.json(drivers.map(d => ({ ...d, _id: d._id.toString() })));
    } catch (err) {
      res.status(500).json({ error: "Failed to fetch drivers" });
    }
  };

  const addDriver = async (req, res) => {
    try {
      const { name, phone, vehicle_plate, driver_type } = req.body;
      if (!name || !phone) {
        return res.status(400).json({ error: "Name and Phone are required" });
      }

      const newDriver = {
        name, phone,
        vehicle_plate: vehicle_plate || "N/A",
        driver_type: driver_type || "official",
        createdAt: new Date(),
      };

      const result = await collections.driversCol.insertOne(newDriver);
      res.status(201).json({ message: "Driver added", id: result.insertedId });
    } catch (err) {
      res.status(500).json({ error: "Failed to add driver" });
    }
  };

  const editDriver = async (req, res) => {
    try {
      const { id } = req.params;
      const { name, phone, vehicle_plate, driver_type } = req.body;

      const result = await collections.driversCol.updateOne(
        { _id: new ObjectId(id) },
        { $set: { name, phone, vehicle_plate, driver_type, updatedAt: new Date() } }
      );

      if (result.matchedCount === 0) {
        return res.status(404).json({ error: "Driver not found" });
      }
      res.json({ message: "Driver updated successfully" });
    } catch (err) {
      res.status(500).json({ error: "Update failed" });
    }
  };

  const deleteDriver = async (req, res) => {
    try {
      const { id } = req.params;
      const result = await collections.driversCol.deleteOne({ _id: new ObjectId(id) });

      if (result.deletedCount === 0) {
        return res.status(404).json({ error: "Driver not found" });
      }
      res.json({ message: "Driver deleted" });
    } catch (err) {
      res.status(500).json({ error: "Delete failed" });
    }
  };

  const walletUpdate = async (req, res) => {
    try {
      const { driver_id, amount } = req.body;
      const _id = safeObjectId(driver_id);
      const topupAmount = parseFloat(amount);

      if (!_id || isNaN(topupAmount)) {
        return res.status(400).json({ error: "Invalid driver ID or amount" });
      }

      const result = await collections.driversCol.findOneAndUpdate(
        { _id },
        { $inc: { balance: topupAmount } },
        { returnDocument: "after", upsert: true }
      );

      const updatedDriver = result.value || result;
      const sanitizedBalance = updatedDriver.balance || 0;

      const updatePayload = {
        driver_id: _id.toString(),
        balance: sanitizedBalance,
        updated_at: new Date(),
      };

      io.emit("wallet_updated", updatePayload);
      io.to(_id.toString()).emit("wallet_updated", updatePayload);

      // Sync to Python backend
      try {
        const axios = require("axios");
        await axios.post(
          "https://driverappserver-production.up.railway.app/api/internal/wallet_update",
          { driver_id: _id.toString(), balance: sanitizedBalance },
          { timeout: 3000 }
        );
        console.log(`🚀 Python notified for Wallet Update: ${_id}`);
      } catch (err) {
        console.error("⚠️ Failed to notify Python worker for wallet update:", err.message);
      }

      console.log(`💰 Wallet updated for Driver ${_id}: +${topupAmount} (Total: ${sanitizedBalance})`);
      res.json({ success: true, balance: sanitizedBalance });
    } catch (err) {
      console.error("❌ Wallet update error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  };

  const walletBalance = async (req, res) => {
    try {
      const _id = safeObjectId(req.params.id);
      if (!_id) return res.status(400).json({ error: "Invalid ID" });

      const driver = await collections.driversCol.findOne({ _id }, { projection: { balance: 1, name: 1 } });
      if (!driver) return res.status(404).json({ error: "Driver not found" });

      res.json({ balance: driver.balance || 0 });
    } catch (err) {
      res.status(500).json({ error: "Internal server error" });
    }
  };

  const registerToken = async (req, res) => {
    try {
      const { driver_id, fcm_token } = req.body;
      const _id = safeObjectId(driver_id);

      if (!_id || !fcm_token) return res.status(400).json({ error: "Missing data" });

      await collections.driversCol.updateOne(
        { _id },
        { $set: { fcm_token, last_token_update: new Date() } }
      );

      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  };

  const updateStatus = async (req, res) => {
    try {
      const _id = safeObjectId(req.params.id);
      if (!_id) return res.status(400).json({ error: "Invalid ID" });

      const { is_online } = req.body;
      if (is_online === undefined) {
        return res.status(400).json({ error: "Missing is_online field" });
      }

      const updateFields = { is_online: !!is_online, last_status_update: new Date() };

      // When going offline, also clear availability
      if (!is_online) {
        updateFields.is_working_today = false;
      }

      await collections.driversCol.updateOne(
        { _id },
        { $set: updateFields }
      );

      const driver_id = _id.toString();
      const eventData = { driver_id, is_online: !!is_online };

      console.log(`📡 Driver ${driver_id} status updated: ${is_online ? 'ONLINE' : 'OFFLINE'}`);
      console.log(`📡 Emitting driver_status_updated to ${io.engine.clientsCount} clients:`, eventData);

      // Emit to all dashboard clients
      io.emit("driver_status_updated", eventData);

      // Also emit availability update when going offline
      if (!is_online) {
        const availData = { driver_id, is_available: false };
        console.log(`📡 Emitting driver_availability_updated:`, availData);
        io.emit("driver_availability_updated", availData);
      }

      res.json({ success: true });
    } catch (err) {
      console.error("Driver status update error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  };

  return {
    getDrivers, addDriver, editDriver, deleteDriver,
    walletUpdate, walletBalance, registerToken, updateStatus,
  };
};
