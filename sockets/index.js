const jwt = require("jsonwebtoken");
const axios = require("axios");
const { collections } = require("../config/db");
const { safeObjectId, broadcastUpdate, emitStatusUpdate } = require("../utils/helpers");
const { sendPushNotification } = require("../services/firebaseService");
const PYTHON_BACKEND_URL = (process.env.PYTHON_BACKEND_URL || "https://driverappserver-production.up.railway.app").replace(/\/+$/, "");

/**
 * Register all Socket.IO event handlers.
 * @param {import("socket.io").Server} io
 */
function registerSocketHandlers(io) {
  // Authentication Middleware for Sockets
  io.use((socket, next) => {
    const token = socket.handshake.auth.token;
    if (!token) return next(new Error("Authentication error: No token provided"));

    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      socket.user = decoded; // userId, email, role
      next();
    } catch (err) {
      console.error("Socket Auth Error:", err.message);
      next(new Error("Authentication error: Invalid token"));
    }
  });

  io.on("connection", async (socket) => {
    console.log(`🔒 Secure Connection: ${socket.user.email} (${socket.id})`);

    // Dashboard clients (Admins/Support) should join the admin room for global updates
    // (e.g., location pings from Python)
    if (["admin", "support", "dispatcher", "call-center"].includes(socket.user.role?.toLowerCase())) {
      socket.join("admin_room");
      console.log(`🛡️ Admin joined admin_room: ${socket.user.email}`);
    }

    // 1. Join Room for private messaging
    socket.on("join_driver", (driverId) => {
      if (!driverId) return;
      socket.join(driverId);
      console.log(` Driver joined room: ${driverId}`);
    });

    socket.on("join_admin", () => {
      socket.join("admin_room");
      console.log(`🛡️ Admin joined admin_room manually: ${socket.user.email}`);
    });

    // 2. Handle New Order Broadcast
    socket.on("new_order", async (order) => {
      try {
        const _id = safeObjectId(order._id);
        if (!_id) return;

        const saved = await collections.ordersCol.findOne({ _id });
        if (!saved) return;

        io.emit("order_created", { ...saved, _id: saved._id.toString() });
      } catch (err) {
        console.error(" new_order broadcast failed:", err);
      }
    });

    // 3. Generic update
    socket.on("update_order", async ({ order_id, updates }, ack) => {
      try {
        const _id = safeObjectId(order_id);
        if (!_id) return ack?.({ success: false, message: "Invalid ID" });

        const resDoc = await collections.ordersCol.findOneAndUpdate(
          { _id }, { $set: updates }, { returnDocument: "after" }
        );

        const doc = resDoc.value || resDoc;
        if (!doc) return ack?.({ success: false, message: "Order not found" });

        broadcastUpdate(io, doc);
        ack?.({ success: true });
      } catch (err) {
        console.error(err);
        ack?.({ success: false });
      }
    });

    // 4. Assign Driver
    socket.on("assign_driver", async ({ order_id, driver_id }, ack) => {
      try {
        const orderObjectId = safeObjectId(order_id);
        const driverObjectId = safeObjectId(driver_id);

        if (!orderObjectId || !driverObjectId) {
          return ack?.({ success: false, error: "Invalid IDs" });
        }

        const [order, driver] = await Promise.all([
          collections.ordersCol.findOne({ _id: orderObjectId }),
          collections.driversCol.findOne({ _id: driverObjectId }),
        ]);

        if (!order || !driver) {
          return ack?.({ success: false, error: "Order or Driver not found" });
        }

        const update = {
          assigned_driver_id: driverObjectId,
          assigned_driver_name: driver.name,
          status: "pending",
          assigned_at: new Date(),
        };

        const result = await collections.ordersCol.findOneAndUpdate(
          { _id: orderObjectId }, { $set: update }, { returnDocument: "after" }
        );

        const doc = result.value || result;
        const updatedOrder = { ...doc, _id: doc._id.toString() };

        // NOTIFY PYTHON WORKER
        if (driver_id) {
          const MAX_RETRIES = 3;
          let attempt = 0;
          let notified = false;

          while (attempt < MAX_RETRIES && !notified) {
            try {
              await axios.post(
                `${PYTHON_BACKEND_URL}/api/internal/notify_driver`,
                { driver_id, delivery_id: updatedOrder._id },
                {
                  headers: { "x-internal-key": process.env.INTERNAL_KEY || "tolo_internal_secret_2024" },
                  timeout: 3000
                }
              );
              console.log(`🚀 Python notified for Driver: ${driver_id}`);
              notified = true;
            } catch (err) {
              attempt++;
              console.error(`⚠️ Failed to notify Python worker (Attempt ${attempt}/${MAX_RETRIES}):`, err.message);
              if (attempt < MAX_RETRIES) await new Promise((res) => setTimeout(res, 500));
            }
          }

          if (!notified) {
            console.error("gave up notifying Python worker after 3 attempts");
            if (driver.fcm_token) {
              sendPushNotification(
                driver.fcm_token,
                "New Order Assigned",
                `New delivery from ${updatedOrder.pickup} to ${updatedOrder.dropoff}`,
                { order_id: updatedOrder._id }
              );
            }
          }
        }

        io.emit("order_updated", updatedOrder);
        emitStatusUpdate(io, updatedOrder);
        io.to(driver_id).emit("driver_new_order", updatedOrder);
        io.to(driver_id).emit("driver_assigned", { order_id: updatedOrder._id });

        ack?.({ success: true, order: updatedOrder });
      } catch (err) {
        console.error("❌ assign_driver error:", err);
        ack?.({ success: false, error: "Server error" });
      }
    });

    // 5. Update Order Status
    socket.on("update_order_status", async ({ order_id, status }, ack) => {
      try {
        const _id = safeObjectId(order_id);
        if (!_id) return ack?.({ success: false, error: "Invalid ID" });

        const updateData = { status };
        const now = new Date().toISOString();
        if (status === "delivered") updateData.completed_at = now;
        if (status === "accepted") updateData.accepted_at = now;

        const result = await collections.ordersCol.findOneAndUpdate(
          { _id }, { $set: updateData }, { returnDocument: "after" }
        );

        const doc = result.value || result;
        if (doc) {
          const sanitized = { ...doc, _id: doc._id.toString() };
          io.emit("order_updated", sanitized);
          emitStatusUpdate(io, sanitized);
          ack?.({ success: true });
        } else {
          ack?.({ success: false, error: "Order not found" });
        }
      } catch (err) {
        console.error("❌ update_order_status error:", err);
        ack?.({ success: false });
      }
    });

    // 6. Presence System Handlers
    socket.on("driver_online", async ({ driverId }) => {
      try {
        const _id = safeObjectId(driverId);
        if (!_id) return;

        const now = new Date();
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
        );

        io.emit("driver_status_updated", {
          driver_id: String(driverId),
          is_online: true,
          last_seen: now.toISOString()
        });
      } catch (err) {
        console.error("driver_online error:", err);
      }
    });

    socket.on("driver_heartbeat", async ({ driverId }) => {
      try {
        const _id = safeObjectId(driverId);
        if (!_id) return;

        const now = new Date();
        await collections.driversCol.updateOne(
          { _id },
          { $set: { last_seen: now, last_heartbeat: now } }
        );
      } catch (err) {
        console.error("driver_heartbeat error:", err);
      }
    });

    // 7. Handle Disconnect
    socket.on("disconnect", async () => {
      console.log(" Client disconnected:", socket.id);
      try {
        // Find driver by socket_id and set them offline
        const driver = await collections.driversCol.findOne({ socket_id: socket.id });
        if (driver) {
          const now = new Date();
          await collections.driversCol.updateOne(
            { _id: driver._id },
            {
              $set: {
                is_online: false,
                socket_id: null,
                last_seen: now
              }
            }
          );
          io.emit("driver_status_updated", {
            driver_id: driver._id.toString(),
            is_online: false,
            last_seen: now.toISOString()
          });
          io.emit("driver_availability_updated", {
            driver_id: driver._id.toString(),
            is_available: false
          });
        }
      } catch (err) {
        console.error("Disconnect presence error:", err);
      }
    });
  });
}

module.exports = { registerSocketHandlers };
