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
  io.emit("order_updated", {
    ...order,
    _id: order._id.toString(),
  });
};

/**
 * Emit order_status_updated for lightweight status changes.
 * @param {import("socket.io").Server} io
 * @param {object} order
 */
const emitStatusUpdate = (io, order) => {
  io.emit("order_status_updated", {
    ...order,
    _id: order._id.toString(),
  });
};

module.exports = { safeObjectId, resolveOrderId, broadcastUpdate, emitStatusUpdate };
