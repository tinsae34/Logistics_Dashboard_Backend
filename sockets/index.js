const jwt = require("jsonwebtoken");
const axios = require("axios");
const { collections } = require("../config/db");
const { getPubClient } = require("../config/redis");
const {
  safeObjectId,
  broadcastUpdate,
  emitStatusUpdate,
  processWalletDeduction,
  processWalletRefund,
} = require("../utils/helpers");
const SocketBatcher = require("../utils/socketBatcher");

const PYTHON_BACKEND_URL = (
  process.env.PYTHON_BACKEND_URL ||
  "https://driverappserver-production.up.railway.app"
).replace(/\/+$/, "");

function registerSocketHandlers(io) {
  // ✅ Initialize socket batcher for optimized message delivery
  const batcher = new SocketBatcher(io);

  // Attach batcher to io object so routes can access it
  io.batcher = batcher;

  // Graceful shutdown - flush all batches
  process.on('SIGTERM', () => batcher.stop());
  process.on('SIGINT', () => batcher.stop());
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

    // Ensure all variants of support/admin staff land safely in the admin_room channel
    const role = socket.user?.role?.toLowerCase();
    if (["admin", "support", "dispatcher", "call-center"].includes(role)) {
      socket.join("admin_room");
      console.log(`🎟️ Socket ${socket.id} auto-joined admin_room via token credentials.`);
    }

    // Explicit room overrides requested by dashboard elements
    socket.on("join_admin", async () => {
      socket.join("admin_room");
      console.log(`🎟️ Explicit dashboard request: joined admin_room channel.`);

      // ✅ NEW: Send current driver status snapshot to newly connected dashboard
      try {
        const drivers = await collections.driversCol.find({}, {
          projection: { _id: 1, name: 1, is_online: 1, last_seen: 1, last_heartbeat: 1 }
        }).toArray();

        // Check Redis for real-time status
        const redis = getPubClient();
        if (redis && drivers.length > 0) {
          const statusChecks = await Promise.all(
            drivers.map(async (d) => {
              try {
                const presence = await redis.get(`driver_presence:${d._id}`);
                return {
                  driver_id: String(d._id),
                  driverId: String(d._id),
                  is_online: !!presence,
                  status: presence ? "online" : "offline",
                  last_seen: d.last_seen ? d.last_seen.toISOString() : null,
                  last_heartbeat: d.last_heartbeat ? d.last_heartbeat.toISOString() : null
                };
              } catch (err) {
                return {
                  driver_id: String(d._id),
                  driverId: String(d._id),
                  is_online: d.is_online,
                  status: d.is_online ? "online" : "offline",
                  last_seen: d.last_seen ? d.last_seen.toISOString() : null,
                  last_heartbeat: d.last_heartbeat ? d.last_heartbeat.toISOString() : null
                };
              }
            })
          );

          // Send initial status snapshot to THIS socket only
          statusChecks.forEach(status => {
            socket.emit("driver_status_updated", status);
          });

          console.log(`📊 Sent initial status for ${statusChecks.length} drivers to dashboard ${socket.id} (${statusChecks.filter(s => s.is_online).length} online)`);
        }
      } catch (err) {
        console.error("❌ Failed to send initial driver status:", err);
      }
    });

    socket.on("join_driver", (driverId) => {
      if (!driverId) return;
      socket.join(String(driverId));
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

        io.to("admin_room").emit("order_created", {
          ...saved,
          ...order, // Fallback fields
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

        // Relay live shifts cleanly to both structural targets
        const sanitized = { ...doc, _id: doc._id.toString() };
        io.to("admin_room").emit("order_updated", sanitized);
        emitStatusUpdate(io, sanitized);

        ack?.({ success: true });
      } catch (e) {
        ack?.({ success: false });
      }
    });

    // =========================================================
    // ORDER BROADCAST TO NEARBY DRIVERS
    // =========================================================
    socket.on("broadcast_to_nearby", async ({ order_id, driver_ids }, ack) => {
      try {
        const orderObjectId = safeObjectId(order_id);
        if (!orderObjectId) {
          return ack?.({ success: false, error: "Invalid order ID" });
        }

        if (!Array.isArray(driver_ids) || driver_ids.length === 0) {
          return ack?.({ success: false, error: "Invalid or empty driver_ids array" });
        }

        // Verify order exists
        const order = await collections.ordersCol.findOne({ _id: orderObjectId });
        if (!order) {
          return ack?.({ success: false, error: "Order not found" });
        }

        const broadcast_at = new Date().toISOString();

        // Update order document with broadcast metadata
        await collections.ordersCol.updateOne(
          { _id: orderObjectId },
          {
            $set: {
              broadcast_at,
              broadcast_driver_ids: driver_ids,
              broadcast_expired: false
            }
          }
        );

        // Emit order_broadcast event to admin_room for map visualization
        io.to("admin_room").emit("order_broadcast", {
          order_id: order_id,
          driver_ids: driver_ids,
          broadcast_at: broadcast_at
        });

        // Emit driver_new_order event to each driver in driver_ids array
        driver_ids.forEach(driverId => {
          io.to(String(driverId)).emit("driver_new_order", {
            order_id: order_id,
            _id: order_id,
            ...order,
            broadcast_at
          });
        });

        console.log(`📢 Order ${order_id} broadcast to ${driver_ids.length} drivers`);

        ack?.({ success: true, broadcast_at });
      } catch (e) {
        console.error("broadcast_to_nearby error:", e);
        ack?.({ success: false, error: e.message });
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
          return ack?.({ success: false, error: "Invalid Object IDs passed" });
        }

        const [order, driver] = await Promise.all([
          collections.ordersCol.findOne({ _id: orderObjectId }),
          collections.driversCol.findOne({ _id: driverObjectId })
        ]);

        if (!order || !driver) {
          return ack?.({ success: false, error: "Target entities not found" });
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

        // Async Python Notification Handshake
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

        // Broadcasters unified to target specific isolated dashboard views
        io.to("admin_room").emit("order_updated", updatedOrder);
        io.to("admin_room").emit("order_status_updated", {
          order_id: updatedOrder._id,
          status: "pending",
          assigned_driver_id: String(driver_id)
        });

        io.to(String(driver_id)).emit("driver_new_order", updatedOrder);

        ack?.({ success: true, order: updatedOrder });
      } catch (e) {
        console.error("Critical error in assign_driver handler:", e);
        ack?.({ success: false, error: e.message });
      }
    });

    socket.on("update_order_status", async ({ order_id, status, reason }, ack) => {
      try {
        const _id = safeObjectId(order_id);
        if (!_id) return ack?.({ success: false });

        const updateData = { status };
        const now = new Date().toISOString();
        if (status === "delivered") updateData.completed_at = now;
        if (status === "accepted") updateData.accepted_at = now;
        if (status === "unsuccessful" && reason) updateData.unsuccess_reason = reason;

        const result = await collections.ordersCol.findOneAndUpdate(
          { _id },
          { $set: updateData },
          { returnDocument: "after" }
        );

        const doc = result.value || result;
        if (!doc) return ack?.({ success: false });

        const sanitized = { ...doc, _id: doc._id.toString() };

        io.to("admin_room").emit("order_updated", sanitized);
        io.to("admin_room").emit("order_status_updated", {
          order_id: sanitized._id,
          status: sanitized.status,
          driver_id: sanitized.assigned_driver_id?.toString(), // Include driver_id for state cleanup
          completed_at: sanitized.completed_at,
          accepted_at: sanitized.accepted_at
        });

        // Emit order_accepted event specifically for map visualization
        if (status === "accepted" && sanitized.assigned_driver_id) {
          io.to("admin_room").emit("order_accepted", {
            order_id: sanitized._id,
            driver_id: sanitized.assigned_driver_id.toString(),
            accepted_at: sanitized.accepted_at || now
          });
        }

        const cleanStatus = (status || "").toLowerCase();
        if ((cleanStatus === "delivered" || cleanStatus === "successful") && sanitized.assigned_driver_id) {
          processWalletDeduction(sanitized, collections, io).catch(console.error);
        } else if (["unsuccessful", "canceled", "rejected"].includes(cleanStatus) && sanitized.assigned_driver_id) {
          processWalletRefund(sanitized, collections, io).catch(console.error);
        }

        ack?.({ success: true });
      } catch (e) {
        ack?.({ success: false });
      }
    });

    // =========================================================
    // DRIVER SIGNALLING & LIFECYCLE ROUTERS (COLON SEPARATED)
    // =========================================================
    socket.on("driver_online", async ({ driverId }) => {
      if (!driverId) return;
      socket.join(String(driverId));

      const now = new Date();
      const redis = getPubClient();

      if (redis) {
        try {
          // Unified with your background worker format string patterns using colons
          await redis.set(`driver_presence:${driverId}`, "online", { EX: 45 });
          await redis.set(`driver_heartbeat:${driverId}`, now.toISOString(), { EX: 86400 });
        } catch (err) {
          console.error("❌ Redis write warning during driver_online:", err.message);
        }
      }

      // Update disk asynchronously to protect performance loops
      const _id = safeObjectId(driverId);
      if (_id) {
        collections.driversCol.updateOne(
          { _id },
          { $set: { is_online: true, socket_id: socket.id, last_seen: now, last_heartbeat: now } }
        ).catch(e => console.error("❌ Mongo write drop:", e));
      }

      // ✅ Use batcher for driver status (deduplicates & delays 0.5s)
      batcher.batchDriverStatus({
        driver_id: String(driverId),
        driverId: String(driverId),
        is_online: true,
        status: "online",
        last_seen: now.toISOString(),
        last_heartbeat: now.toISOString()
      });
    });

    socket.on("driver_offline", async ({ driverId }) => {
      if (!driverId) return;

      const now = new Date();
      const redis = getPubClient();

      if (redis) {
        try {
          await redis.del(`driver_presence:${driverId}`);
          await redis.del(`driver_heartbeat:${driverId}`);
        } catch (err) {
          console.error("❌ Redis deletion error:", err.message);
        }
      }

      const _id = safeObjectId(driverId);
      if (_id) {
        collections.driversCol.updateOne(
          { _id },
          { $set: { is_online: false, socket_id: null, last_seen: now } }
        ).catch(() => { });
      }

      // ✅ Use batcher for driver status
      batcher.batchDriverStatus({
        driver_id: String(driverId),
        driverId: String(driverId),
        is_online: false,
        status: "offline",
        last_seen: now.toISOString()
      });
    });

    socket.on("driver_heartbeat", async ({ driverId }) => {
      if (!driverId) return;

      const now = new Date();
      const redis = getPubClient();

      if (redis) {
        try {
          // Keep keys matching keyspaceListener patterns identically
          await redis.set(`driver_presence:${driverId}`, "online", { EX: 45 });
          await redis.set(`driver_heartbeat:${driverId}`, now.toISOString(), { EX: 86400 });
        } catch (err) {
          console.error("❌ Redis heartbeat update failed:", err.message);
        }
      }

      // ✅ Use batcher for heartbeat updates
      batcher.batchDriverStatus({
        driver_id: String(driverId),
        driverId: String(driverId),
        is_online: true,
        status: "online",
        last_seen: now.toISOString(),
        last_heartbeat: now.toISOString()
      });
    });

    // =========================================================
    // DRIVER LOCATION UPDATES (BATCHED)
    // =========================================================
    socket.on("driver_location_update", async ({ driver_id, latitude, longitude, speed, heading }) => {
      if (!driver_id || latitude == null || longitude == null) return;

      // ✅ Batch location updates (sent every 2 seconds)
      batcher.batchDriverLocation({
        driver_id: String(driver_id),
        latitude: parseFloat(latitude),
        longitude: parseFloat(longitude),
        speed: speed != null ? parseFloat(speed) : null,
        heading: heading != null ? parseFloat(heading) : null
      });

      // Update database async (don't block)
      const _id = safeObjectId(driver_id);
      if (_id) {
        collections.driversCol.updateOne(
          { _id },
          {
            $set: {
              latitude: parseFloat(latitude),
              longitude: parseFloat(longitude),
              last_location_update: new Date()
            }
          }
        ).catch(e => console.error("❌ Location update failed:", e));
      }
    });

    socket.on("disconnect", async () => {
      const userRole = socket.user?.role?.toLowerCase();
      const userEmail = socket.user?.email || "Unknown";

      // Identify connection type
      const isDashboard = ["admin", "support", "dispatcher", "call-center"].includes(userRole);

      if (isDashboard) {
        console.log(`🖥️ Dashboard disconnected: ${userEmail} (${socket.id})`);
        // Dashboard connections don't need driver status updates
        return;
      }

      console.log(`🔌 Socket disconnected: ${socket.id}`);

      try {
        // Find driver by socket_id
        const driver = await collections.driversCol.findOne({ socket_id: socket.id });

        if (driver && driver.is_online) {
          // Driver is currently online - mark them offline and emit event
          const now = new Date();
          const driverId = driver._id.toString();

          // Update database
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

          // ✅ Use batcher for disconnect status updates
          batcher.batchDriverStatus({
            driver_id: driverId,
            driverId: driverId,
            is_online: false,
            status: "offline",
            last_seen: now.toISOString()
          });

          console.log(`🔴 Driver ${driverId} marked offline on disconnect`);
        } else if (driver) {
          // Driver exists but not online - just nullify socket_id
          await collections.driversCol.updateOne(
            { socket_id: socket.id },
            { $set: { socket_id: null } }
          );
          console.log(`🔄 Driver ${driver._id} socket cleared (was already offline)`);
        } else {
          // No driver found - this is expected for non-driver connections
          console.log(`ℹ️ Non-driver socket disconnected: ${socket.id}`);
        }
      } catch (err) {
        console.error("❌ Disconnect handler error:", err);
        // Fallback: try to nullify socket_id even if error occurred
        collections.driversCol.updateOne(
          { socket_id: socket.id },
          { $set: { socket_id: null } }
        ).catch(() => { });
      }
    });
  });
}

module.exports = { registerSocketHandlers };