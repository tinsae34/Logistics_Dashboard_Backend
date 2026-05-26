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
 * Emit driver_status_updated for driver presence changes.
 * @param {import("socket.io").Server} io
 * @param {string} driverId
 * @param {boolean} isOnline
 * @param {Date|string} lastSeen
 */
const emitDriverStatusUpdate = (io, driverId, isOnline, lastSeen) => {
  io.to("admin_room").emit("driver_status_updated", {
    driver_id: String(driverId),
    is_online: isOnline,
    last_seen: lastSeen ? new Date(lastSeen).toISOString() : new Date().toISOString(),
  });
};

module.exports = { safeObjectId, resolveOrderId, broadcastUpdate, emitStatusUpdate, emitDriverStatusUpdate };

