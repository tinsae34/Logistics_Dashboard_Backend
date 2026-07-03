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

module.exports = { safeObjectId, resolveOrderId, broadcastUpdate, emitStatusUpdate, emitDriverStatusUpdate, normalizePhone };
