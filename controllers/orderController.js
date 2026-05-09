const { ObjectId } = require("mongodb");
const axios = require("axios");
const { collections } = require("../config/db");
const { safeObjectId, resolveOrderId, broadcastUpdate, emitStatusUpdate } = require("../utils/helpers");
const { getAddisTime } = require("../utils/time");
const { sendPushNotification } = require("../services/firebaseService");

module.exports = (io) => {
  const createDelivery = async (req, res) => {
    try {
      const {
        username, source, pickup, dropoff, sender_phone,
        receiver_phone, full_address, quantity, item_description,
        payment_from_sender_or_receiver, delivery_type, price,
      } = req.body;

      const { timestamp, createdAt } = getAddisTime();

      const newOrder = {
        username,
        user_name: username,
        source: source || "web",
        pickup, dropoff, sender_phone, receiver_phone, full_address,
        quantity: Number(quantity) || 1,
        item_description, payment_from_sender_or_receiver, delivery_type,
        price: price !== undefined && price !== null ? Number(price) : null,
        timestamp, createdAt, status: "pending",
      };

      const result = await collections.ordersCol.insertOne(newOrder);
      newOrder._id = result.insertedId;

      io.emit("order_created", { ...newOrder, _id: newOrder._id.toString() });
      res.json({ success: true, order: newOrder });
    } catch (err) {
      console.error("create_delivery failed:", err);
      res.status(500).json({ error: "Server error" });
    }
  };

  const updateDelivery = async (req, res) => {
    try {
      const _id = await resolveOrderId(req.params.id);
      if (!_id) return res.status(404).json({ error: "Order not found" });

      const updates = { ...req.body };
      delete updates._id;
      if (updates.quantity) updates.quantity = Number(updates.quantity);
      if (updates.price !== undefined && updates.price !== "" && updates.price !== null) {
        updates.price = Number(updates.price);
      }

      const result = await collections.ordersCol.findOneAndUpdate(
        { _id }, { $set: updates }, { returnDocument: "after" }
      );

      const updatedOrder = result.value || result;
      const sanitized = { ...updatedOrder, _id: updatedOrder._id.toString() };

      broadcastUpdate(io, sanitized);
      emitStatusUpdate(io, sanitized);
      res.json({ success: true, order: sanitized });
    } catch (err) {
      console.error("update_delivery failed:", err);
      res.status(500).json({ error: "Server error" });
    }
  };

  const deleteOrder = async (req, res) => {
    const _id = safeObjectId(req.params.id);
    if (!_id) return res.status(400).json({ error: "Invalid ID" });

    const order = await collections.ordersCol.findOne({ _id });
    if (!order) return res.status(404).json({ error: "Order not found" });

    await collections.ordersCol.deleteOne({ _id });
    io.emit("order_deleted", { _id: order._id.toString() });
    res.json({ success: true });
  };

  const updateDeliveryStatus = async (req, res) => {
    try {
      const _id = await resolveOrderId(req.params.id);
      if (!_id) return res.status(404).json({ error: "Order not found" });

      const { status, reason } = req.body;
      const update = {
        status,
        ...(status === "successful" ? { completed_at: new Date().toISOString() } : {}),
      };
      if (status === "unsuccessful" && reason) update.unsuccess_reason = reason;

      const result = await collections.ordersCol.findOneAndUpdate(
        { _id }, { $set: update }, { returnDocument: "after" }
      );

      const order = result.value || result;
      const sanitizedOrder = { ...order, _id: order._id.toString() };

      broadcastUpdate(io, sanitizedOrder);
      emitStatusUpdate(io, sanitizedOrder);
      res.json(sanitizedOrder);
    } catch (err) {
      console.error("update_delivery_status failed:", err);
      res.status(500).json({ error: "Server error" });
    }
  };

  const updateDeliveryField = async (req, res) => {
    try {
      const _id = await resolveOrderId(req.params.id);
      if (!_id) return res.status(404).json({ error: "Order not found" });

      const { field, value } = req.body;
      const allowed = ["price", "delivery_type"];
      if (!allowed.includes(field)) return res.status(400).json({ error: "Field not allowed" });

      let normalizedValue = value;
      if (field === "price" && value !== "" && value !== null) {
        const parsed = parseInt(value, 10);
        normalizedValue = Number.isNaN(parsed) ? value : parsed;
      }

      await collections.ordersCol.updateOne({ _id }, { $set: { [field]: normalizedValue } });
      const updated = await collections.ordersCol.findOne({ _id });
      if (!updated) return res.status(404).json({ error: "Order not found after update" });

      const order = { ...updated, _id: updated._id.toString() };
      io.emit("order_updated", order);
      res.json(order);
    } catch (err) {
      console.error("update_delivery_field failed:", err);
      res.status(500).json({ error: "Server error" });
    }
  };

  const assignDriver = async (req, res) => {
    try {
      const orderObjectId = safeObjectId(req.params.id);
      const driverId = req.body.driver_id;
      const driverObjectId = safeObjectId(driverId);

      if (!orderObjectId || !driverObjectId) {
        return res.status(400).json({ error: "Invalid order or driver ID" });
      }

      const [order, driver] = await Promise.all([
        collections.ordersCol.findOne({ _id: orderObjectId }),
        collections.driversCol.findOne({ _id: driverObjectId }),
      ]);

      if (!order) return res.status(404).json({ error: "Order not found" });
      if (!driver) return res.status(404).json({ error: "Driver not found" });

      const update = {
        assigned_driver_id: driverObjectId,
        assigned_driver_name: driver.name,
        status: "pending",
      };

      const updateResult = await collections.ordersCol.updateOne(
        { _id: orderObjectId }, { $set: update }
      );

      if (updateResult.matchedCount === 0) {
        return res.status(404).json({ error: "Order not found or update failed" });
      }

      const updatedOrder = await collections.ordersCol.findOne({ _id: orderObjectId });
      updatedOrder._id = updatedOrder._id.toString();

      io.emit("order_updated", updatedOrder);
      io.to(driverId).emit("driver_assigned", { order_id: updatedOrder._id });

      return res.json({ success: true, order: updatedOrder });
    } catch (err) {
      console.error(" assign_driver API error:", err);
      return res.status(500).json({ error: "Server error" });
    }
  };

  const approveDelivery = async (req, res) => {
    try {
      const _id = await resolveOrderId(req.params.id);
      if (!_id) return res.status(404).json({ error: "Order not found" });

      const result = await collections.ordersCol.findOneAndUpdate(
        { _id },
        { $set: { status: "successful", approved_at: new Date() } },
        { returnDocument: "after" }
      );

      if (!result) return res.status(404).json({ error: "Order not found" });

      const updatedOrder = { ...result, _id: result._id.toString() };
      io.emit("order_updated", updatedOrder);
      res.json({ success: true, order: updatedOrder });
    } catch (err) {
      console.error("Approval failed:", err);
      res.status(500).json({ error: "Server error during approval" });
    }
  };

  const getDeliveries = async (req, res) => {
    try {
      const docs = await collections.ordersCol
        .find({}, {
          projection: {
            username: 1, user_name: 1, source: 1, pickup: 1, dropoff: 1,
            sender_phone: 1, receiver_phone: 1, full_address: 1, quantity: 1,
            item_description: 1, status: 1, payment_from_sender_or_receiver: 1,
            delivery_type: 1, assigned_driver_id: 1, assigned_driver_name: 1,
            price: 1, timestamp: 1, createdAt: 1, completed_at: 1,
            accepted_at: 1, unsuccess_reason: 1,
          },
        })
        .sort({ _id: -1 })
        .limit(1000)
        .toArray();
      res.json(docs.map((d) => ({ ...d, _id: d._id.toString() })));
    } catch (err) {
      console.error("❌ /api/deliveries error:", err);
      res.status(500).json({ error: "Server error" });
    }
  };

  const getReferrals = async (req, res) => {
    try {
      const docs = await collections.usersCol
        .find({ referred_by: { $exists: true, $ne: null, $ne: "" } })
        .sort({ created_at: -1 })
        .toArray();
      res.json(docs.map((d) => ({ ...d, _id: d._id.toString() })));
    } catch (err) {
      res.status(500).json({ error: "Server error while fetching referrals" });
    }
  };

  const acceptOrder = async (req, res) => {
    try {
      const _id = await resolveOrderId(req.params.id);
      if (!_id) return res.status(404).json({ error: "Order not found" });

      const { driver_id } = req.body;
      if (!driver_id) return res.status(400).json({ error: "Missing driver_id" });

      const driver_oid = safeObjectId(driver_id);
      if (!driver_oid) return res.status(400).json({ error: "Invalid driver_id" });

      await collections.ordersCol.updateOne(
        { _id },
        {
          $set: {
            status: "accepted",
            assigned_driver_id: driver_id,
            accepted_at: new Date()
          }
        }
      );

      const order = await collections.ordersCol.findOne({ _id });

      const eventData = {
        order_id: _id.toString(),
        status: "accepted",
        assigned_driver_id: driver_id,
        accepted_at: new Date()
      };

      console.log(`✅ Order ${_id} accepted by driver ${driver_id}`);
      console.log(`📡 Emitting order_status_updated:`, eventData);
      io.emit("order_status_updated", eventData);

      res.json({ success: true });
    } catch (err) {
      console.error("Accept order error:", err);
      res.status(500).json({ error: "Server error" });
    }
  };

  const pickupOrder = async (req, res) => {
    try {
      const _id = await resolveOrderId(req.params.id);
      if (!_id) return res.status(404).json({ error: "Order not found" });

      await collections.ordersCol.updateOne(
        { _id },
        {
          $set: {
            status: "picked_up",
            picked_up_at: new Date()
          }
        }
      );

      const eventData = {
        order_id: _id.toString(),
        status: "picked_up",
        picked_up_at: new Date()
      };

      console.log(`📦 Order ${_id} picked up`);
      console.log(`📡 Emitting order_status_updated:`, eventData);
      io.emit("order_status_updated", eventData);

      res.json({ success: true });
    } catch (err) {
      console.error("Pickup order error:", err);
      res.status(500).json({ error: "Server error" });
    }
  };

  const completeOrder = async (req, res) => {
    try {
      const _id = await resolveOrderId(req.params.id);
      if (!_id) return res.status(404).json({ error: "Order not found" });

      await collections.ordersCol.updateOne(
        { _id },
        {
          $set: {
            status: "delivered",
            completed_at: new Date()
          }
        }
      );

      const eventData = {
        order_id: _id.toString(),
        status: "delivered",
        completed_at: new Date()
      };

      console.log(`✅ Order ${_id} completed`);
      console.log(`📡 Emitting order_status_updated:`, eventData);
      io.emit("order_status_updated", eventData);

      res.json({ success: true });
    } catch (err) {
      console.error("Complete order error:", err);
      res.status(500).json({ error: "Server error" });
    }
  };

  return {
    createDelivery, updateDelivery, deleteOrder,
    updateDeliveryStatus, updateDeliveryField, assignDriver,
    approveDelivery, getDeliveries, getReferrals,
    acceptOrder, pickupOrder, completeOrder,
  };
};
