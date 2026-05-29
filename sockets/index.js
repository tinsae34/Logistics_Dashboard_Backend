const jwt = require("jsonwebtoken");
const axios = require("axios");
const { collections } = require("../config/db");
const { getPubClient } = require("../config/redis");
const {
  safeObjectId,
  broadcastUpdate,
  emitStatusUpdate,
  emitDriverStatusUpdate
} = require("../utils/helpers");

const PYTHON_BACKEND_URL = (
  process.env.PYTHON_BACKEND_URL ||
  "https://driverappserver-production.up.railway.app"
).replace(/\/+$/, "");

function registerSocketHandlers(io) {
  // =========================================================
  // CONNECTION SECURITY AUTHENTICATION MIDDLEWARE
  // =========================================================
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token || socket.handshake.headers?.token;
    if (!token) return next(new Error("Authentication error: Missing token"));

    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      socket.user = decoded;
      next();
    } catch (err) {
      return next(new Error("Authentication error: Invalid token"));
    }
  });

  io.on("connection", async (socket) => {
    console.log(`🔌 Securely connected socket client: ${socket.user?.email || "Unknown User"} (${socket.id})`);

    const role = socket.user?.role?.toLowerCase();
    if (["admin", "support", "dispatcher", "call-center"].includes(role)) {
      socket.join("admin_room");
    }

    socket.on("join_driver", (driverId) => {
      if (!driverId) return;
      socket.join(String(driverId));
    });

    socket.on("join_admin", () => {
      socket.join("admin_room");
    });

    // =========================================================
    // DISPATCH ORDER PIPELINE MANAGEMENT
    // =========================================================
    socket.on("new_order", async (order) => {
      try {
        const _id = safeObjectId(order?._id);
        if (!_id) return;

        const saved = await collections.ordersCol.findOne({ _id });
        if (!saved) return;

        io.emit("order_created", {
          ...saved,
          _id: saved._id.toString()
        });
      } catch (e) {
        console.error("Socket new_order processing drop error:", e);
      }
    });

    socket.on("update_order", async ({ order_id, updates }, ack) => {
      try {
        const _id = safeObjectId(order_id);
        if (!_id) return ack?.({ success: false });

        const res = await collections.ordersCol.findOneAndUpdate(
          { _id },
          { $set: updates },
          { returnDocument: "after" }
        );

        const doc = res.value || res;
        if (!doc) return ack?.({ success: false });

        broadcastUpdate(io, doc);
        ack?.({ success: true });
      } catch (e) {
        ack?.({ success: false });
      }
    });

    // =========================================================
    // DRIVER PROXIED ASSIGNMENT DELEGATION
    // =========================================================
    socket.on("assign_driver", async ({ order_id, driver_id }, ack) => {
      try {
        const orderObjectId = safeObjectId(order_id);
        const driverObjectId = safeObjectId(driver_id);

        if (!orderObjectId || !driverObjectId) {
          return ack?.({ success: false });
        }

        const [order, driver] = await Promise.all([
          collections.ordersCol.findOne({ _id: orderObjectId }),
          collections.driversCol.findOne({ _id: driverObjectId })
        ]);

        if (!order || !driver) {
          return ack?.({ success: false });
        }

        const update = {
          assigned_driver_id: driverObjectId,
          assigned_driver_name: driver.name,
          status: "pending",
          assigned_at: new Date()
        };

        const result = await collections.ordersCol.findOneAndUpdate(
          { _id: orderObjectId },
          { $set: update },
          { returnDocument: "after" }
        );

        const doc = result.value || result;
        const updatedOrder = { ...doc, _id: doc._id.toString() };

        try {
          await axios.post(
            `${PYTHON_BACKEND_URL}/api/internal/notify_driver`,
            { driver_id: String(driver_id), delivery_id: updatedOrder._id },
            {
              headers: {
                "x-internal-key": process.env.INTERNAL_KEY || "tolo_internal_secret_2024"
              },
              timeout: 4000
            }
          );
        } catch (e) {
          console.error("Python dynamic assignment allocation warning:", e.message);
        }

        io.emit("order_updated", updatedOrder);
        emitStatusUpdate(io, updatedOrder);
        io.to(String(driver_id)).emit("driver_new_order", updatedOrder);

        ack?.({ success: true, order: updatedOrder });
      } catch (e) {
        ack?.({ success: false });
      }
    });

    socket.on("update_order_status", async ({ order_id, status }, ack) => {
      try {
        const _id = safeObjectId(order_id);
        if (!_id) return ack?.({ success: false });

        const updateData = { status };
        const now = new Date().toISOString();
        if (status === "delivered") updateData.completed_at = now;
        if (status === "accepted") updateData.accepted_at = now;

        const result = await collections.ordersCol.findOneAndUpdate(
          { _id },
          { $set: updateData },
          { returnDocument: "after" }
        );

        const doc = result.value || result;
        if (!doc) return ack?.({ success: false });

        const sanitized = { ...doc, _id: doc._id.toString() };
        io.emit("order_updated", sanitized);
        emitStatusUpdate(io, sanitized);

        ack?.({ success: true });
      } catch (e) {
        ack?.({ success: false });
      }
    });

    // =========================================================
    // DRIVER SIGNALLING & LIFECYCLE ROUTERS
    // =========================================================
    socket.on("driver_online", async ({ driverId }) => {
      if (!driverId) return;
      socket.join(String(driverId));

      const _id = safeObjectId(driverId);
      const now = new Date();
      if (_id) {
        await collections.driversCol.updateOne(
          { _id },
          {
            $set: {
              is_online: true,
              socket_id: socket.id,
              last_seen: now,
              last_heartbeat: now
            }
          }
        ).catch(e => console.error("❌ Error setting driver online in Mongo:", e));
      }

      const redis = getPubClient();
      if (redis) {
        try {
          await redis.set(`driver_presence:${driverId}`, "1", { EX: 45 });
          await redis.set(`driver_heartbeat:${driverId}`, now.toISOString(), { EX: 86400 });
        } catch (err) {
          console.error("❌ Error writing presence to Redis:", err.message);
        }
      }

      emitDriverStatusUpdate(io, {
        driver_id: String(driverId),
        is_online: true,
        last_seen: now,
        last_heartbeat: now
      });
    });

    socket.on("driver_offline", async ({ driverId }) => {
      if (!driverId) return;

      const _id = safeObjectId(driverId);
      const now = new Date();
      if (_id) {
        await collections.driversCol.updateOne(
          { _id },
          {
            $set: {
              is_online: false,
              socket_id: null,
              last_seen: now
            }
          }
        ).catch(e => console.error("❌ Error setting driver offline in Mongo:", e));
      }

      const redis = getPubClient();
      if (redis) {
        try {
          await redis.del(`driver_presence:${driverId}`);
          await redis.del(`driver_heartbeat:${driverId}`);
        } catch (err) {
          console.error("❌ Error deleting presence from Redis:", err.message);
        }
      }

      emitDriverStatusUpdate(io, {
        driver_id: String(driverId),
        is_online: false,
        last_seen: now
      });
    });

    socket.on("driver_heartbeat", async ({ driverId }) => {
      if (!driverId) return;

      const now = new Date();

      const redis = getPubClient();
      if (redis) {
        try {
          // Set driver_presence key with 45s TTL (comfortably covers 20s heartbeats)
          await redis.set(`driver_presence:${driverId}`, "1", { EX: 45 });
          // Store actual heartbeat timestamp in Redis (24-hour retention)
          await redis.set(`driver_heartbeat:${driverId}`, now.toISOString(), { EX: 86400 });
        } catch (err) {
          console.error("❌ Error writing heartbeat to Redis:", err.message);
        }
      }

      emitDriverStatusUpdate(io, {
        driver_id: String(driverId),
        is_online: true,
        last_seen: now,
        last_heartbeat: now
      });
    });

    socket.on("disconnect", () => {
      console.log(`🔌 Disconnected clean socket instance mapping: ${socket.id}`);
      collections.driversCol.updateOne(
        { socket_id: socket.id },
        { $set: { socket_id: null, last_seen: new Date() } }
      ).catch(() => { });
    });
  });
}

module.exports = { registerSocketHandlers };