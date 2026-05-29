const jwt = require("jsonwebtoken");
const axios = require("axios");
const { collections } = require("../config/db");
const {
  safeObjectId,
  broadcastUpdate,
  emitStatusUpdate,
  emitDriverStatusUpdate
} = require("../utils/helpers");

const { sendPushNotification } = require("../services/firebaseService");

const PYTHON_BACKEND_URL = (
  process.env.PYTHON_BACKEND_URL ||
  "https://driverappserver-production.up.railway.app"
).replace(/\/+$/, "");

function registerSocketHandlers(io) {
  // =========================
  // AUTH MIDDLEWARE
  // =========================
  io.use((socket, next) => {
    const token = socket.handshake.auth.token;
    if (!token) return next(new Error("Authentication error"));

    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      socket.user = decoded;
      next();
    } catch (err) {
      return next(new Error("Invalid token"));
    }
  });

  io.on("connection", async (socket) => {
    console.log(`Connected: ${socket.user.email} (${socket.id})`);

    // =========================
    // ADMIN ROOM
    // =========================
    const role = socket.user.role?.toLowerCase();
    if (["admin", "support", "dispatcher", "call-center"].includes(role)) {
      socket.join("admin_room");
    }

    // =========================
    // JOIN DRIVER ROOM
    // =========================
    socket.on("join_driver", (driverId) => {
      if (!driverId) return;
      socket.join(driverId);
    });

    socket.on("join_admin", () => {
      socket.join("admin_room");
    });

    // =========================
    // ORDER EVENTS (UNCHANGED)
    // =========================
    socket.on("new_order", async (order) => {
      try {
        const _id = safeObjectId(order._id);
        if (!_id) return;

        const saved = await collections.ordersCol.findOne({ _id });
        if (!saved) return;

        io.emit("order_created", {
          ...saved,
          _id: saved._id.toString()
        });
      } catch (e) {
        console.error(e);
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

    // =========================
    // DRIVER ASSIGNMENT (UNCHANGED LOGIC)
    // =========================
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

        // notify python
        try {
          await axios.post(
            `${PYTHON_BACKEND_URL}/api/internal/notify_driver`,
            { driver_id, delivery_id: updatedOrder._id },
            {
              headers: {
                "x-internal-key":
                  process.env.INTERNAL_KEY || "tolo_internal_secret_2024"
              },
              timeout: 3000
            }
          );
        } catch (e) {
          console.error("Python notify failed:", e.message);
        }

        io.emit("order_updated", updatedOrder);
        emitStatusUpdate(io, updatedOrder);
        io.to(driver_id).emit("driver_new_order", updatedOrder);

        ack?.({ success: true, order: updatedOrder });
      } catch (e) {
        ack?.({ success: false });
      }
    });

    // =========================
    // ORDER STATUS UPDATE
    // =========================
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
    // 🔥 FIXED PRESENCE SYSTEM (NO STATE OWNERSHIP HERE)
    // =========================================================

    /**
     * ONLY registers activity — does NOT mark online
     */
    socket.on("driver_online", ({ driverId }) => {
      if (!driverId) return;

      socket.join(driverId);

      // notify backend ONLY (optional)
      emitDriverStatusUpdate(io, {
        driver_id: driverId,
        is_online: true
      });
    });

    /**
     * HEARTBEAT = activity signal ONLY
     * NO DB WRITES, NO STATE CHANGES
     */
    socket.on("driver_heartbeat", ({ driverId }) => {
      if (!driverId) return;

      // only forward lightweight update (optional analytics)
      emitDriverStatusUpdate(io, {
        driver_id: driverId,
        last_seen: new Date()
      });
    });

    // =========================================================
    // DISCONNECT (NO OFFLINE DECISION HERE)
    // =========================================================
    socket.on("disconnect", () => {
      console.log("Disconnected:", socket.id);

      // ONLY cleanup socket reference
      collections.driversCol.updateOne(
        { socket_id: socket.id },
        {
          $set: {
            socket_id: null,
            last_seen: new Date()
          }
        }
      ).catch(() => { });
    });
  });
}

module.exports = { registerSocketHandlers };