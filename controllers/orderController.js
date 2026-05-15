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

      // 1. Fetch current order to check previous status
      const currentOrder = await collections.ordersCol.findOne({ _id });
      if (!currentOrder) return res.status(404).json({ error: "Order not found" });
      const prevStatus = currentOrder.status;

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

      // 2. REVERT WALLET DEDUCTION if status is now 'unsuccessful' but was previously 'delivered'
      // This applies to 'outsource' or 'walkman' drivers who had 15% deducted upon completion.
      if (status === "unsuccessful" && prevStatus === "delivered") {
        const driverId = order.assigned_driver_id;
        const price = parseFloat(order.price || 0);

        if (driverId && price > 0) {
          const driver = await collections.driversCol.findOne({ _id: safeObjectId(driverId) });
          const driverType = (driver?.driver_type || "official").toLowerCase();

          if (["outsource", "walkman"].includes(driverType)) {
            const refundAmount = Number((price * 0.15).toFixed(2));

            const walletResult = await collections.driversCol.findOneAndUpdate(
              { _id: safeObjectId(driverId) },
              { $inc: { balance: refundAmount } },
              { returnDocument: "after" }
            );

            const updatedDriver = walletResult.value || walletResult;
            const newBalance = updatedDriver.balance || 0;

            const updatePayload = {
              driver_id: driverId.toString(),
              balance: newBalance,
              updated_at: new Date(),
            };

            // Notify dashboard and driver app
            io.emit("wallet_updated", updatePayload);
            io.to(driverId.toString()).emit("wallet_updated", updatePayload);

            // Sync with Python backend
            try {
              await axios.post(
                "https://driverappserver-production.up.railway.app/api/internal/wallet_update",
                { driver_id: driverId.toString(), balance: newBalance },
                {
                  headers: { "x-internal-key": process.env.INTERNAL_KEY || "tolo_internal_secret_2024" },
                  timeout: 3000
                }
              );
              console.log(`🚀 Python notified for Wallet Refund: ${driverId}`);
            } catch (err) {
              console.error("⚠️ Failed to notify Python for wallet refund:", err.message);
            }
            console.log(`💰 Wallet REFUNDED for Driver ${driverId}: +${refundAmount} (Total: ${newBalance}) because order ${order._id} became unsuccessful`);
          }
        }
      }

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

  return {
    createDelivery, updateDelivery, deleteOrder,
    updateDeliveryStatus, updateDeliveryField, assignDriver,
    approveDelivery, getDeliveries, getReferrals,
  };
};
