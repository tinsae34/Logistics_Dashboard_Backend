const { ObjectId } = require("mongodb");
const { collections } = require("../config/db");

const safeObjectId = (id) => {
  if (!id) return null;
  return ObjectId.isValid(id) ? new ObjectId(id) : null;
};

const resolveOrderId = async (id) => {
  if (!id) return null;
  if (!ObjectId.isValid(id)) return null;

  const _id = new ObjectId(id);
  const exists = await collections.ordersCol.findOne(
    { _id },
    { projection: { _id: 1 } }
  );

  return exists ? _id : null;
};

/**
 * Broadcast full order object to all dashboard clients.
 * @param {import("socket.io").Server} io
 * @param {object} order
 */
const broadcastUpdate = (io, order) => {
  const idStr = order._id.toString();
  io.emit("order_updated", {
    ...order,
    _id: idStr,
    order_id: idStr, // Ensure compatibility with Python-style naming
  });
};

/**
 * Emit order_status_updated for lightweight status changes.
 * @param {import("socket.io").Server} io
 * @param {object} order
 */
const emitStatusUpdate = (io, order) => {
  const idStr = order._id.toString();
  io.emit("order_status_updated", {
    ...order,
    _id: idStr,
    order_id: idStr, // Ensure compatibility with Python-style naming
  });
};

/**
 * Emit driver_status_updated for live driver presence changes.
 * Handles all timestamp formats (BSON Date, ISO string, Unix epoch seconds/ms).
 * @param {import("socket.io").Server} io
 * @param {object} driver - must have _id, is_online, optionally last_seen
 */
const emitDriverStatusUpdate = (io, driver) => {
  const driverId = driver._id ? driver._id.toString() : driver.driver_id;
  let lastSeen = driver.last_seen;

  // Normalize last_seen to ISO string for the frontend
  if (lastSeen instanceof Date) {
    lastSeen = lastSeen.toISOString();
  } else if (typeof lastSeen === 'number') {
    // Handle Python time.time() float (seconds) vs JS epoch (milliseconds)
    // Python timestamps are ~1.7 billion (10 digits), JS are ~1.7 trillion (13 digits)
    const asMs = lastSeen < 1e11 ? lastSeen * 1000 : lastSeen;
    lastSeen = new Date(asMs).toISOString();
  } else if (!lastSeen) {
    lastSeen = new Date().toISOString();
  }

  let lastHeartbeat = driver.last_heartbeat;
  if (lastHeartbeat instanceof Date) {
    lastHeartbeat = lastHeartbeat.toISOString();
  } else if (typeof lastHeartbeat === 'number') {
    const asMs = lastHeartbeat < 1e11 ? lastHeartbeat * 1000 : lastHeartbeat;
    lastHeartbeat = new Date(asMs).toISOString();
  }

  io.to("admin_room").emit("driver_status_updated", {
    driver_id: driverId,
    is_online: driver.is_online,
    last_seen: lastSeen,
    last_heartbeat: lastHeartbeat || lastSeen,
  });
};

const normalizePhone = (phone) => {
  if (!phone) return "";
  let clean = String(phone).replace(/[^\d+]/g, '').trim();
  if (clean.startsWith('00251')) {
    clean = '+251' + clean.slice(5);
  }
  if (clean.startsWith('251') && !clean.startsWith('+251')) {
    clean = '+' + clean;
  }
  if (clean.startsWith('0') && clean.length === 10) {
    clean = '+251' + clean.slice(1);
  }
  if (clean.length === 9 && (clean.startsWith('9') || clean.startsWith('7'))) {
    clean = '+251' + clean;
  }
  return clean;
};

const axios = require("axios");

const isWalletDriver = (driverType) => {
  if (!driverType) return false;
  const dt = String(driverType).toLowerCase().replace(/_/g, " ").trim();
  return ["outsource", "out source", "walkman", "walk man"].includes(dt);
};

/**
 * Deduct 15% commission from driver wallet for completed/delivered/successful order.
 * Idempotent: checks order.commission_deducted flag to avoid double deduction.
 */
const processWalletDeduction = async (order, collections, io) => {
  if (!order || !order.assigned_driver_id) return null;
  const price = parseFloat(order.price || 0);
  if (price <= 0) return null;

  const orderId = safeObjectId(order._id);
  if (!orderId) return null;

  const deduction = Math.round(price * 0.15 * 100) / 100;

  // Atomically set commission_deducted = true if not already true
  const updateRes = await collections.ordersCol.findOneAndUpdate(
    { _id: orderId, commission_deducted: { $ne: true } },
    { $set: { commission_deducted: true, commission_amount: deduction, commission_deducted_at: new Date() } },
    { returnDocument: "after" }
  );

  const updatedOrder = updateRes?.value || updateRes;
  if (!updatedOrder || updatedOrder.commission_deducted !== true) {
    return null;
  }

  const driverObjId = safeObjectId(order.assigned_driver_id);
  if (!driverObjId) return null;

  const driver = await collections.driversCol.findOne(
    { _id: driverObjId },
    { projection: { driver_type: 1, balance: 1, name: 1 } }
  );

  if (driver && isWalletDriver(driver.driver_type)) {
    const updatedDriver = await collections.driversCol.findOneAndUpdate(
      { _id: driverObjId },
      { $inc: { balance: -deduction } },
      { returnDocument: "after" }
    );

    const newBalance = (updatedDriver?.value || updatedDriver)?.balance ?? 0;
    const walletPayload = {
      driver_id: driverObjId.toString(),
      balance: newBalance,
      deducted: deduction,
      order_id: orderId.toString(),
      reason: "order_commission_deduction",
      updated_at: new Date(),
    };

    if (io) {
      io.emit("wallet_updated", walletPayload);
      io.to(driverObjId.toString()).emit("wallet_updated", walletPayload);
    }

    try {
      const PYTHON_URL = (process.env.PYTHON_BACKEND_URL || "https://driverappserver-production.up.railway.app").replace(/\/+$/, "");
      const internalKey = process.env.INTERNAL_KEY || "tolo_internal_secret_2024";
      await axios.post(
        `${PYTHON_URL}/api/internal/wallet_update`,
        { driver_id: driverObjId.toString(), balance: newBalance },
        { headers: { "x-internal-key": internalKey }, timeout: 3000 }
      );
      console.log(`💸 [DEDUCTION] ${deduction} ETB deducted from ${driver.name} (${driverObjId}) for order ${orderId}`);
    } catch (syncErr) {
      console.error(`⚠️ Failed to notify Python backend of wallet deduction:`, syncErr.message);
    }
    return newBalance;
  }
  return null;
};

/**
 * Refund commission to driver wallet if order was completed and then reverted to unsuccessful/canceled/rejected.
 * Idempotent: checks order.commission_deducted === true before refunding.
 */
const processWalletRefund = async (order, collections, io) => {
  if (!order || !order.assigned_driver_id) return null;
  const orderId = safeObjectId(order._id);
  if (!orderId) return null;

  const updateRes = await collections.ordersCol.findOneAndUpdate(
    { _id: orderId, commission_deducted: true },
    { $set: { commission_deducted: false, refunded: true, refunded_at: new Date() } },
    { returnDocument: "before" }
  );

  const prevOrder = updateRes?.value || updateRes;
  if (!prevOrder || prevOrder.commission_deducted !== true) {
    return null;
  }

  const refundAmount = prevOrder.commission_amount || (Math.round(parseFloat(order.price || 0) * 0.15 * 100) / 100);
  if (refundAmount <= 0) return null;

  const driverObjId = safeObjectId(order.assigned_driver_id);
  if (!driverObjId) return null;

  const driver = await collections.driversCol.findOne(
    { _id: driverObjId },
    { projection: { driver_type: 1, balance: 1, name: 1 } }
  );

  if (driver && isWalletDriver(driver.driver_type)) {
    const updatedDriver = await collections.driversCol.findOneAndUpdate(
      { _id: driverObjId },
      { $inc: { balance: refundAmount } },
      { returnDocument: "after" }
    );

    const newBalance = (updatedDriver?.value || updatedDriver)?.balance ?? 0;
    const walletPayload = {
      driver_id: driverObjId.toString(),
      balance: newBalance,
      refunded: refundAmount,
      order_id: orderId.toString(),
      reason: "unsuccessful_order_refund",
      updated_at: new Date(),
    };

    if (io) {
      io.emit("wallet_updated", walletPayload);
      io.to(driverObjId.toString()).emit("wallet_updated", walletPayload);
    }

    try {
      const PYTHON_URL = (process.env.PYTHON_BACKEND_URL || "https://driverappserver-production.up.railway.app").replace(/\/+$/, "");
      const internalKey = process.env.INTERNAL_KEY || "tolo_internal_secret_2024";
      await axios.post(
        `${PYTHON_URL}/api/internal/wallet_update`,
        { driver_id: driverObjId.toString(), balance: newBalance },
        { headers: { "x-internal-key": internalKey }, timeout: 3000 }
      );
      console.log(`💰 [REFUND] ${refundAmount} ETB refunded to ${driver.name} (${driverObjId}) for order ${orderId}`);
    } catch (syncErr) {
      console.error(`⚠️ Failed to notify Python backend of wallet refund:`, syncErr.message);
    }
    return newBalance;
  }
  return null;
};

module.exports = {
  safeObjectId,
  resolveOrderId,
  broadcastUpdate,
  emitStatusUpdate,
  emitDriverStatusUpdate,
  normalizePhone,
  isWalletDriver,
  processWalletDeduction,
  processWalletRefund,
};
