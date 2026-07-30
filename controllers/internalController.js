const { ObjectId } = require("mongodb");
const axios = require("axios");
const { collections } = require("../config/db");
const { safeObjectId, broadcastUpdate, emitStatusUpdate, processWalletDeduction, processWalletRefund } = require("../utils/helpers");
const { getPubClient } = require("../config/redis");

const PYTHON_BACKEND_URL = (process.env.PYTHON_BACKEND_URL || "https://driverappserver-production.up.railway.app").replace(/\/+$/, "");

module.exports = (io) => {
  // Receive status updates (accepted, picked_up, delivered) from Python Worker
  const statusSync = async (req, res) => {
    try {
      const { order_id, ...updates } = req.body;
      const _id = safeObjectId(order_id || req.body._id);

      console.log(`🔌 Incoming status-sync from Python: ID=${order_id} Status=${updates.status}`);

      if (!_id) {
        console.error("❌ statusSync: Invalid Order ID provided");
        return res.status(400).json({ error: "Invalid ID" });
      }

      delete updates._id;
      delete updates.order_id;

      const result = await collections.ordersCol.findOneAndUpdate(
        { _id },
        { $set: { ...updates, updatedAt: new Date() } },
        { returnDocument: "after" }
      );

      const updatedDoc = (result && result.value) ? result.value : result;

      if (updatedDoc) {
        const sanitized = {
          ...updatedDoc,
          _id: updatedDoc._id.toString(),
          order_id: updatedDoc._id.toString()
        };

        broadcastUpdate(io, sanitized);
        emitStatusUpdate(io, sanitized);

        const cleanStatus = (sanitized.status || "").toLowerCase();
        if ((cleanStatus === "delivered" || cleanStatus === "successful") && sanitized.assigned_driver_id) {
          processWalletDeduction(sanitized, collections, io).catch(console.error);
        } else if (["unsuccessful", "canceled", "rejected"].includes(cleanStatus) && sanitized.assigned_driver_id) {
          processWalletRefund(sanitized, collections, io).catch(console.error);
        }

        console.log(`✅ Status Sync Success: ${order_id} -> ${updates.status}`);
      } else {
        console.warn(`⚠️ Status Sync: Order ${order_id} not found in DB. Emitting lightweight update.`);
        const fallbackData = {
          ...updates,
          _id: String(_id),
          order_id: String(_id)
        };
        io.emit("order_status_updated", fallbackData);
      }

      res.json({ success: true });
    } catch (err) {
      console.error("❌ statusSync error:", err);
      res.status(500).json({ error: "Sync failed" });
    }
  };

  // Sync driver online/offline status from Python Backend (FLICKER GUARD IMMUNIZATION)
  const driverStatusSync = async (req, res) => {
    try {
      const { driver_id, is_online } = req.body;
      console.log(`🔄 [driverStatusSync] Received: driver_id=${driver_id}, is_online=${is_online}`);

      if (!driver_id) return res.status(400).json({ error: "Missing driver_id" });

      const _id = safeObjectId(driver_id);
      if (!_id) {
        console.error(`❌ [driverStatusSync] Invalid driver ID format: ${driver_id}`);
        return res.status(400).json({ error: "Invalid driver ID format" });
      }

      const now = new Date();
      const targetState = !!is_online;

      // Look up current state first to prevent update spam on your dashboard
      const existingDriver = await collections.driversCol.findOne({ _id }, { projection: { is_online: 1, name: 1 } });
      if (!existingDriver) {
        console.error(`❌ [driverStatusSync] Driver not found: ${driver_id}`);
        return res.status(404).json({ error: "Driver not found" });
      }

      const wasOnline = !!existingDriver.is_online;
      const driverName = existingDriver.name || "Unknown";

      console.log(`🔍 [driverStatusSync] Driver ${driverName} (${driver_id}): was ${wasOnline ? 'ONLINE' : 'OFFLINE'}, setting to ${targetState ? 'ONLINE' : 'OFFLINE'}`);

      const updateFields = {
        is_online: targetState,
        last_seen: now,
      };

      if (targetState) {
        updateFields.last_heartbeat = now;
      } else {
        updateFields.is_working_today = false;
      }

      const updateResult = await collections.driversCol.updateOne({ _id }, { $set: updateFields });
      console.log(`📝 [driverStatusSync] MongoDB update: matched=${updateResult.matchedCount}, modified=${updateResult.modifiedCount}`);

      // Synchronize Redis presence and heartbeat keys dynamically
      const redis = require("../config/redis").getPubClient();
      if (redis) {
        try {
          if (targetState) {
            await redis.set(`driver_presence:${driver_id}`, "online", { EX: 45 });
            await redis.set(`driver_heartbeat:${driver_id}`, now.toISOString(), { EX: 86400 });
            console.log(`✅ [driverStatusSync] Redis keys set for driver ${driver_id}`);
          } else {
            await redis.del(`driver_presence:${driver_id}`);
            await redis.del(`driver_heartbeat:${driver_id}`);
            console.log(`🗑️ [driverStatusSync] Redis keys deleted for driver ${driver_id}`);
          }
        } catch (redisErr) {
          console.error("❌ Redis sync failed in driverStatusSync:", redisErr.message);
        }
      }

      // Broadcast status update directly to the dashboard
      const adminRoomSize = io.sockets.adapter.rooms.get("admin_room")?.size || 0;
      console.log(`📡 [driverStatusSync] Broadcasting to admin_room (${adminRoomSize} clients): Driver ${driverName} is ${targetState ? 'ONLINE' : 'OFFLINE'}`);

      io.to("admin_room").emit("driver_status_updated", {
        driver_id,
        is_online: targetState,
        last_seen: now.toISOString()
      });

      if (!targetState) {
        io.to("admin_room").emit("driver_availability_updated", {
          driver_id,
          is_available: false
        });
      }

      console.log(`✅ [driverStatusSync] Complete for driver ${driverName}`);
      res.json({ success: true });
    } catch (err) {
      console.error("❌ driver-status-sync error:", err);
      res.status(500).json({ error: "Failed" });
    }
  };

  // Real-time location relay called by Python Flask
  const driverLocation = async (req, res) => {
    try {
      const { driver_id, latitude, longitude, accuracy, timestamp, speed, heading } = req.body;
      if (!driver_id || latitude == null || longitude == null) {
        return res.status(400).json({ error: "Missing required fields" });
      }

      if (accuracy != null && parseFloat(accuracy) > 100.0) {
        console.log(`📡 [driverLocation] Discarded low-accuracy coordinate fix for driver ${driver_id} (${accuracy}m)`);
        return res.json({ success: true, filtered: true, message: "Filtered due to poor accuracy" });
      }

      const ts = timestamp || new Date().toISOString();
      const _id = safeObjectId(driver_id);

      if (_id) {
        const updateDoc = {
          latitude: parseFloat(latitude),
          longitude: parseFloat(longitude),
          location: {
            type: "Point",
            coordinates: [parseFloat(longitude), parseFloat(latitude)]
          },
          last_location_update: new Date(ts)
        };
        if (speed != null) updateDoc.speed = parseFloat(speed);
        if (heading != null) updateDoc.heading = parseFloat(heading);

        await collections.driversCol.updateOne(
          { _id },
          { $set: updateDoc }
        ).catch(e => console.error("❌ Error updating Mongo driver location:", e));
      }

      const redis = getPubClient();
      if (redis) {
        try {
          // Store location in geospatial index
          await redis.geoAdd("driver_locations_geo", {
            longitude: parseFloat(longitude),
            latitude: parseFloat(latitude),
            member: String(driver_id)
          });

          // Also store detailed location data in separate key for Mini App access
          const locationData = {
            latitude: parseFloat(latitude),
            longitude: parseFloat(longitude),
            speed: speed != null ? parseFloat(speed) : 0,
            heading: heading != null ? parseFloat(heading) : 0,
            accuracy: accuracy != null ? parseFloat(accuracy) : null,
            timestamp: ts
          };
          await redis.setEx(`driver_location:${driver_id}`, 300, JSON.stringify(locationData)); // 5 min TTL
        } catch (redisErr) {
          console.error("❌ Redis location storage failed:", redisErr.message);
        }
      }

      io.to("admin_room").emit("driver_location_updated", {
        driver_id: String(driver_id),
        latitude: parseFloat(latitude),
        longitude: parseFloat(longitude),
        accuracy: accuracy != null ? parseFloat(accuracy) : null,
        speed: speed != null ? parseFloat(speed) : null,
        heading: heading != null ? parseFloat(heading) : null,
        timestamp: ts,
        updated_at: ts,
      });

      res.json({ success: true });
    } catch (err) {
      console.error("driverLocation error:", err);
      res.status(500).json({ error: "Failed" });
    }
  };

  // Get driver location (for Mini App tracking)
  const getDriverLocation = async (req, res) => {
    try {
      const { driverId } = req.params;

      const driver = await collections.driversCol.findOne(
        { _id: safeObjectId(driverId) },
        { projection: { name: 1, phone: 1, last_location_update: 1, latitude: 1, longitude: 1, speed: 1 } }
      );

      if (!driver) {
        return res.status(404).json({ error: 'Driver not found' });
      }

      // Try to get fresh location from Redis first
      const redis = getPubClient();
      let location = null;

      if (redis) {
        try {
          const locationData = await redis.get(`driver_location:${driverId}`);
          if (locationData) {
            location = JSON.parse(locationData);
          }
        } catch (redisErr) {
          console.error("Redis get location error:", redisErr.message);
        }
      }

      // Fallback to MongoDB location if Redis doesn't have it
      if (!location && driver.latitude && driver.longitude) {
        location = {
          latitude: driver.latitude,
          longitude: driver.longitude,
          timestamp: driver.last_location_update?.toISOString() || new Date().toISOString(),
          speed: driver.speed || 0
        };
      }

      res.json({
        name: driver.name,
        phone: driver.phone,
        location: location
      });
    } catch (error) {
      console.error('Get driver location error:', error);
      res.status(500).json({ error: 'Failed to get driver location' });
    }
  };

  // Get all online drivers with locations (for Mini App order placement map)
  const getOnlineDrivers = async (req, res) => {
    try {
      // Find all online drivers with location data
      const onlineDrivers = await collections.driversCol.find(
        {
          is_online: true,
          latitude: { $exists: true, $ne: null },
          longitude: { $exists: true, $ne: null }
        },
        {
          projection: {
            _id: 1,
            name: 1,
            latitude: 1,
            longitude: 1,
            speed: 1,
            last_location_update: 1
          }
        }
      ).toArray();

      // Format driver data
      const drivers = onlineDrivers.map(driver => ({
        id: driver._id.toString(),
        name: driver.name,
        latitude: driver.latitude,
        longitude: driver.longitude,
        speed: driver.speed || 0,
        last_update: driver.last_location_update
      }));

      res.json({ drivers, count: drivers.length });
    } catch (error) {
      console.error('Get online drivers error:', error);
      res.status(500).json({ error: 'Failed to get online drivers', drivers: [] });
    }
  };

  // Sync new order from Python Backend
  const newOrderSync = async (req, res) => {
    try {
      const { order_id } = req.body;
      const _id = safeObjectId(order_id);
      if (!_id) return res.status(400).json({ error: "Invalid ID" });

      const order = await collections.ordersCol.findOne({ _id });
      if (!order) return res.status(404).json({ error: "Order not found" });

      const sanitized = { ...order, _id: order._id.toString() };
      io.emit("order_created", sanitized);
      console.log(`🚀 Real-time broadcast for new order: ${order_id}`);

      res.json({ success: true });
    } catch (err) {
      console.error("❌ New order sync error:", err);
      res.status(500).json({ error: "Sync failed" });
    }
  };

  // Broadcast delivery to ALL online drivers
  // Broadcast delivery ONLY to online OUTSOURCE drivers
  const broadcastToAllDrivers = async (req, res) => {
    try {
      const { delivery_id, vehicle_type } = req.body;
      if (!delivery_id) {
        return res.status(400).json({ success: false, message: "Missing delivery_id" });
      }

      const vehicleLabel = vehicle_type ? `[${vehicle_type}]` : "[all vehicles]";
      console.log(`📢 Finding online outsource drivers ${vehicleLabel} for delivery ${delivery_id}...`);

      let order = delivery_id ? await collections.ordersCol.findOne({ _id: safeObjectId(delivery_id) }) : null;
      if (order && req.body.reset_rejections) {
        await collections.ordersCol.updateOne(
          { _id: order._id },
          { $set: { rejected_driver_ids: [], rejected_by_drivers: [], broadcast_expired: false } }
        );
        order = await collections.ordersCol.findOne({ _id: order._id });
      }

      const rejectedDriverIds = (order?.rejected_driver_ids || []).map(id => String(id));

      // Build query — always outsource + online; optionally filter by vehicle_type
      const driverQuery = { is_online: true, driver_type: "outsource" };
      if (vehicle_type && (vehicle_type === "motorcycle" || vehicle_type === "bicycle")) {
        driverQuery.vehicle_type = vehicle_type;
      }

      const outsourceDrivers = await collections.driversCol.find(driverQuery).toArray();

      const driverIds = outsourceDrivers
        .map(d => d._id.toString())
        .filter(id => !rejectedDriverIds.includes(id));

      if (driverIds.length === 0) {
        console.log(`⚠️ No available outsource drivers ${vehicleLabel} found (or all rejected) for delivery ${delivery_id}`);
        if (order) {
          await collections.ordersCol.updateOne({ _id: order._id }, { $set: { broadcast_expired: true } });
          io.emit("order_status_updated", { _id: order._id.toString(), order_id: order._id.toString(), broadcast_expired: true });
        }
        return res.status(404).json({ success: false, message: `No available outsource ${vehicle_type || ""} drivers found!` });
      }

      console.log(`📢 Sending broadcast to ${driverIds.length} outsource ${vehicleLabel} drivers...`);

      // Forward the filtered list to the Python internal endpoint
      const response = await axios.post(
        `${PYTHON_BACKEND_URL}/api/internal/notify_nearby_drivers`,
        { delivery_id, driver_ids: driverIds },
        { headers: { "x-internal-key": process.env.INTERNAL_KEY || "tolo_internal_secret_2024" } }
      );

      const count = response.data?.notified_count ?? 0;
      console.log(`✅ Broadcast sent to ${count} outsource ${vehicleLabel} drivers for delivery ${delivery_id}`);
      return res.json({ success: true, notified_count: count, driver_ids: driverIds });
    } catch (error) {
      console.error("❌ Broadcast to outsource drivers failed:", error.message);
      return res.status(500).json({ success: false, error: error.message });
    }
  };

  // Broadcast delivery to SPECIFIC nearby drivers
  const broadcastNearbyDrivers = async (req, res) => {
    try {
      const { delivery_id, driver_ids } = req.body;
      if (!delivery_id) {
        return res.status(400).json({ success: false, message: "Missing required field: delivery_id" });
      }

      const _id = safeObjectId(delivery_id);
      if (!_id) {
        return res.status(400).json({ success: false, message: "Invalid delivery_id format" });
      }

      let order = await collections.ordersCol.findOne({ _id });
      if (!order) {
        return res.status(404).json({ success: false, message: "Order not found" });
      }

      if (req.body.reset_rejections) {
        await collections.ordersCol.updateOne(
          { _id },
          { $set: { rejected_driver_ids: [], rejected_by_drivers: [], broadcast_expired: false } }
        );
        order = await collections.ordersCol.findOne({ _id });
      }

      const rejectedDriverIds = (order.rejected_driver_ids || []).map(id => String(id));
      let resolvedDriverIds = driver_ids;

      if (!Array.isArray(resolvedDriverIds) || resolvedDriverIds.length === 0) {
        resolvedDriverIds = [];
        if (order.pickupLocation) {
          try {
            const nearbyDrivers = await collections.driversCol.find({
              is_online: true,
              location: {
                $near: {
                  $geometry: order.pickupLocation,
                  $maxDistance: 5000 // 5 km radius
                }
              }
            }).toArray();
            resolvedDriverIds = nearbyDrivers.map(d => d._id.toString());
          } catch (mongoGeoErr) {
            console.error("❌ MongoDB Geospatial search inside broadcast failed:", mongoGeoErr.message);
          }

          if (resolvedDriverIds.length === 0) {
            const redis = getPubClient();
            if (redis) {
              try {
                const [lng, lat] = order.pickupLocation.coordinates;
                let redisResults = [];
                try {
                  redisResults = await redis.geoSearch(
                    "driver_locations_geo",
                    { longitude: lng, latitude: lat },
                    { radius: 5, unit: "km" }
                  );
                } catch (err) {
                  redisResults = await redis.geoRadius(
                    "driver_locations_geo",
                    { longitude: lng, latitude: lat },
                    5,
                    "km"
                  );
                }
                resolvedDriverIds = (redisResults || []).map(r => typeof r === "string" ? r : r.member);
              } catch (redisGeoErr) {
                console.error("❌ Redis GEO search inside broadcast failed:", redisGeoErr.message);
              }
            }
          }
        }
      }

      // Filter out any driver who has rejected this order
      resolvedDriverIds = (resolvedDriverIds || []).filter(id => !rejectedDriverIds.includes(String(id)));

      // ── Vehicle-type filter ──────────────────────────────────────────────
      const { vehicle_type } = req.body;
      if (vehicle_type && (vehicle_type === "motorcycle" || vehicle_type === "bicycle") && resolvedDriverIds.length > 0) {
        // Re-check the DB for only matching vehicle_type among resolved IDs
        const { ObjectId } = require("mongodb");
        const safeIds = resolvedDriverIds
          .map(id => { try { return new ObjectId(id); } catch { return null; } })
          .filter(Boolean);
        const matchingDrivers = await collections.driversCol.find(
          { _id: { $in: safeIds }, vehicle_type }
        ).project({ _id: 1 }).toArray();
        const matchingSet = new Set(matchingDrivers.map(d => d._id.toString()));
        resolvedDriverIds = resolvedDriverIds.filter(id => matchingSet.has(String(id)));
        console.log(`🔍 Vehicle filter [${vehicle_type}]: ${resolvedDriverIds.length} drivers match`);
      }
      // ────────────────────────────────────────────────────────────────────

      if (resolvedDriverIds.length === 0) {
        await collections.ordersCol.updateOne({ _id }, { $set: { broadcast_expired: true } });
        io.emit("order_status_updated", { _id: _id.toString(), order_id: _id.toString(), broadcast_expired: true });
        return res.status(404).json({ success: false, message: "No available online drivers found to notify!" });
      }

      // Safe Native Calculation for Addis Ababa Time Zone (UTC+3)
      const dateTarget = new Date();
      const tzOffsetMinutes = dateTarget.getTimezoneOffset();
      // Add explicit 3 hours offset calculation securely
      const addisTimeIso = new Date(dateTarget.getTime() + (3 * 60 * 60 * 1000) + (tzOffsetMinutes * 60 * 1000))
        .toISOString().replace("Z", "+03:00");

      await collections.ordersCol.updateOne(
        { _id },
        { $set: { broadcast_at: addisTimeIso, broadcast_driver_ids: resolvedDriverIds, broadcast_expired: false } }
      );

      // Emit order_broadcast event to admin_room for map visualization
      io.to("admin_room").emit("order_broadcast", {
        order_id: delivery_id,
        driver_ids: resolvedDriverIds,
        broadcast_at: addisTimeIso
      });

      const response = await axios.post(
        `${PYTHON_BACKEND_URL}/api/internal/notify_nearby_drivers`,
        { delivery_id, driver_ids: resolvedDriverIds },
        { headers: { "x-internal-key": process.env.INTERNAL_KEY || "tolo_internal_secret_2024" } }
      );

      const count = response.data?.notified_count ?? 0;
      return res.json({ success: true, notified_count: count, driver_ids: resolvedDriverIds });
    } catch (error) {
      console.error("❌ Broadcast to nearby drivers failed:", error.message);
      return res.status(500).json({ success: false, error: error.message });
    }
  };

  // Notify driver app proxy to Python
  const notifyDriverApp = async (req, res) => {
    try {
      const { delivery_id, driver_id } = req.body;
      if (!delivery_id || !driver_id) {
        return res.status(400).json({ success: false, message: "Missing ID info" });
      }

      const order = await collections.ordersCol.findOne({ _id: safeObjectId(delivery_id) });
      if (!order) {
        return res.status(404).json({ success: false, message: "Order not found in Database" });
      }

      const response = await axios.post(
        `${PYTHON_BACKEND_URL}/api/internal/notify_driver`,
        { delivery_id, driver_id },
        {
          headers: { "x-internal-key": process.env.INTERNAL_KEY || "tolo_internal_secret_2024" },
          timeout: 10000,
        }
      );

      return res.json(response.data);
    } catch (error) {
      console.error("Node Proxy Error:", error.message);
      return res.status(500).json({ success: false, error: error.message });
    }
  };

  // Sync availability from Python Backend
  const syncAvailability = async (req, res) => {
    try {
      const { driver_id, is_available } = req.body;
      if (!driver_id) return res.status(400).json({ error: "Missing driver_id" });

      const _id = safeObjectId(driver_id);
      if (_id) {
        await collections.driversCol.updateOne(
          { _id },
          { $set: { is_working_today: !!is_available, last_availability_update: new Date() } }
        );
      }

      io.emit("driver_availability_updated", { driver_id, is_available });
      res.json({ success: true });
    } catch (err) {
      console.error("sync-availability error:", err);
      res.status(500).json({ error: "Failed" });
    }
  };

  // Update Driver Availability (Daily Check-in from Driver App)
  const updateAvailability = async (req, res) => {
    try {
      const _id = safeObjectId(req.params.id);
      if (!_id) return res.status(400).json({ error: "Invalid ID" });

      const { is_available } = req.body;
      await collections.driversCol.updateOne(
        { _id },
        { $set: { is_working_today: !!is_available, last_availability_update: new Date() } }
      );

      io.emit("driver_availability_updated", { driver_id: req.params.id, is_available });
      res.json({ success: true });
    } catch (err) {
      console.error("updateAvailability error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  };

  return {
    statusSync, driverStatusSync, driverLocation, getDriverLocation, getOnlineDrivers,
    newOrderSync, notifyDriverApp, syncAvailability, updateAvailability,
    broadcastToAllDrivers, broadcastNearbyDrivers,
  };
};