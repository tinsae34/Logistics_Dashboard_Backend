const { ObjectId } = require("mongodb");
const axios = require("axios");
const { collections } = require("../config/db");
const { safeObjectId, resolveOrderId, broadcastUpdate, emitStatusUpdate, normalizePhone } = require("../utils/helpers");
const { getAddisTime } = require("../utils/time");
const { sendPushNotification } = require("../services/firebaseService");
const { generateOrderId } = require("../utils/orderIdGenerator");
const { syncMerchantMetricsForPhone } = require("./merchantUserController");

module.exports = (io) => {
  const syncOrderMerchants = async (order) => {
    if (!order) return;
    try {
      if (order.sender_phone) {
        syncMerchantMetricsForPhone(order.sender_phone, order.username || order.user_name || "Unknown User", "sender").catch(console.error);
      }
      if (order.receiver_phone) {
        syncMerchantMetricsForPhone(order.receiver_phone, order.receiver_name || "Unknown User", "receiver").catch(console.error);
      }
    } catch (err) {
      console.error("syncOrderMerchants error:", err);
    }
  };

  const createDelivery = async (req, res) => {
    try {
      const {
        username, source, pickup, dropoff, sender_phone,
        receiver_phone, full_address, quantity, item_description,
        payment_from_sender_or_receiver, delivery_type, price,
        pickupLocation: pickupLocationFromClient,
        dropoffLocation: dropoffLocationFromClient,
        latitude, longitude, dropoff_latitude, dropoff_longitude // Mini app format
      } = req.body;

      const { timestamp, createdAt } = getAddisTime();

      // Parse pickup location for geospatial indexing (GeoJSON Point format: [longitude, latitude])
      let pickupLocation = null;
      let pickupLng = null;
      let pickupLat = null;

      // First, try to use the pickupLocation from the autocomplete (dashboard)
      if (pickupLocationFromClient && pickupLocationFromClient.coordinates) {
        pickupLocation = pickupLocationFromClient;
        pickupLng = pickupLocationFromClient.coordinates[0];
        pickupLat = pickupLocationFromClient.coordinates[1];
        console.log(`✅ Using autocomplete coordinates: [${pickupLng}, ${pickupLat}]`);
      }
      // Second, try mini app format (latitude, longitude fields)
      else if (latitude != null && longitude != null) {
        const lat = parseFloat(latitude);
        const lng = parseFloat(longitude);
        if (!isNaN(lat) && !isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
          pickupLng = lng;
          pickupLat = lat;
          pickupLocation = {
            type: "Point",
            coordinates: [lng, lat]
          };
          console.log(`✅ Using mini app coordinates: [${pickupLng}, ${pickupLat}]`);
        }
      }
      // Fallback: parse from pickup string if it's in "lat,lng" format
      else if (pickup && typeof pickup === "string") {
        const parts = pickup.split(",");
        if (parts.length === 2) {
          const lat = parseFloat(parts[0].trim());
          const lng = parseFloat(parts[1].trim());
          if (!isNaN(lat) && !isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
            pickupLng = lng;
            pickupLat = lat;
            pickupLocation = {
              type: "Point",
              coordinates: [lng, lat]
            };
            console.log(`✅ Parsed coordinates from pickup string: [${pickupLng}, ${pickupLat}]`);
          }
        }
      }

      // Parse dropoff location similarly
      let dropoffLocation = null;
      if (dropoffLocationFromClient && dropoffLocationFromClient.coordinates) {
        dropoffLocation = dropoffLocationFromClient;
      } else if (dropoff_latitude != null && dropoff_longitude != null) {
        const lat = parseFloat(dropoff_latitude);
        const lng = parseFloat(dropoff_longitude);
        if (!isNaN(lat) && !isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
          dropoffLocation = {
            type: "Point",
            coordinates: [lng, lat]
          };
          console.log(`✅ Using mini app dropoff coordinates: [${lng}, ${lat}]`);
        }
      } else if (dropoff && typeof dropoff === "string") {
        const parts = dropoff.split(",");
        if (parts.length === 2) {
          const lat = parseFloat(parts[0].trim());
          const lng = parseFloat(parts[1].trim());
          if (!isNaN(lat) && !isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
            dropoffLocation = {
              type: "Point",
              coordinates: [lng, lat]
            };
          }
        }
      }

      const newOrder = {
        order_id: await generateOrderId(),
        username,
        user_name: username,
        source: source || "web",
        pickup, dropoff,
        sender_phone: normalizePhone(sender_phone),
        receiver_phone: normalizePhone(receiver_phone),
        full_address,
        quantity: Number(quantity) || 1,
        item_description, payment_from_sender_or_receiver, delivery_type,
        price: price !== undefined && price !== null ? Number(price) : null,
        timestamp, createdAt, status: "pending",
        pickupLocation,
        dropoffLocation
      };

      const result = await collections.ordersCol.insertOne(newOrder);
      newOrder._id = result.insertedId;
      syncOrderMerchants(newOrder).catch(console.error);

      // ── Nearby Driver Search (MongoDB $near query, 5 km radius) ──
      let nearbyDriversMongo = [];
      if (pickupLocation) {
        try {
          nearbyDriversMongo = await collections.driversCol.find({
            is_online: true,
            location: {
              $near: {
                $geometry: pickupLocation,
                $maxDistance: 5000 // 5 km search radius in meters
              }
            }
          }).toArray();
          console.log(`🔍 [Mongo Geospatial] Found ${nearbyDriversMongo.length} nearby online drivers within 5km.`);
        } catch (mongoGeoErr) {
          console.error("❌ MongoDB Geospatial search failed:", mongoGeoErr.message);
        }
      }

      // ── Nearby Driver Search (Redis GEOSEARCH / GEORADIUS optimization) ──
      let nearbyDriversRedis = [];
      const redis = require("../config/redis").getPubClient();
      if (pickupLocation && redis) {
        try {
          const redisResults = await redis.geoSearch(
            "driver_locations_geo",
            { longitude: pickupLng, latitude: pickupLat },
            { radius: 5, unit: "km" }
          );
          nearbyDriversRedis = redisResults || [];
          console.log(`🚀 [Redis GEOSEARCH] Found ${nearbyDriversRedis.length} drivers nearby:`, nearbyDriversRedis);
        } catch (redisGeoErr) {
          // Fallback to geoRadius if geoSearch fails or is unsupported
          try {
            const redisResults = await redis.geoRadius(
              "driver_locations_geo",
              { longitude: pickupLng, latitude: pickupLat },
              5,
              "km"
            );
            nearbyDriversRedis = redisResults || [];
            console.log(`🚀 [Redis GEORADIUS Fallback] Found ${nearbyDriversRedis.length} drivers nearby:`, nearbyDriversRedis);
          } catch (redisFallbackErr) {
            console.error("❌ Redis GEORADIUS fallback failed:", redisFallbackErr.message);
          }
        }
      }

      const orderPayload = { ...newOrder, _id: newOrder._id.toString() };
      io.emit("order_created", orderPayload);

      res.json({
        success: true,
        order: orderPayload,
        nearby_drivers_mongo: nearbyDriversMongo.map(d => ({
          _id: d._id.toString(),
          name: d.name,
          phone: d.phone,
          is_online: d.is_online,
          driver_type: d.driver_type
        })),
        nearby_drivers_redis: nearbyDriversRedis
      });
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
      if (updates.sender_phone) updates.sender_phone = normalizePhone(updates.sender_phone);
      if (updates.receiver_phone) updates.receiver_phone = normalizePhone(updates.receiver_phone);
      if (updates.quantity) updates.quantity = Number(updates.quantity);
      if (updates.price !== undefined && updates.price !== "" && updates.price !== null) {
        updates.price = Number(updates.price);
      }

      // Handle pickupLocation from autocomplete or parse from pickup string
      if (updates.pickupLocation && updates.pickupLocation.coordinates) {
        // Use the location from autocomplete
        console.log(`✅ Updating with autocomplete pickupLocation`);
      } else if (updates.pickup !== undefined) {
        // Fallback: parse from pickup string if it's in "lat,lng" format
        let pickupLocation = null;
        if (updates.pickup && typeof updates.pickup === "string") {
          const parts = updates.pickup.split(",");
          if (parts.length === 2) {
            const lat = parseFloat(parts[0].trim());
            const lng = parseFloat(parts[1].trim());
            if (!isNaN(lat) && !isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
              pickupLocation = {
                type: "Point",
                coordinates: [lng, lat]
              };
              console.log(`✅ Parsed pickupLocation from string: [${lng}, ${lat}]`);
            }
          }
        }
        updates.pickupLocation = pickupLocation;
      }

      // Handle dropoffLocation similarly
      if (updates.dropoffLocation && updates.dropoffLocation.coordinates) {
        console.log(`✅ Updating with autocomplete dropoffLocation`);
      } else if (updates.dropoff !== undefined) {
        let dropoffLocation = null;
        if (updates.dropoff && typeof updates.dropoff === "string") {
          const parts = updates.dropoff.split(",");
          if (parts.length === 2) {
            const lat = parseFloat(parts[0].trim());
            const lng = parseFloat(parts[1].trim());
            if (!isNaN(lat) && !isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
              dropoffLocation = {
                type: "Point",
                coordinates: [lng, lat]
              };
            }
          }
        }
        updates.dropoffLocation = dropoffLocation;
      }

      const oldOrder = await collections.ordersCol.findOne({ _id });

      const result = await collections.ordersCol.findOneAndUpdate(
        { _id }, { $set: updates }, { returnDocument: "after" }
      );

      const updatedOrder = result.value || result;
      const sanitized = { ...updatedOrder, _id: updatedOrder._id.toString() };

      if (oldOrder) {
        if (oldOrder.sender_phone && oldOrder.sender_phone !== updatedOrder.sender_phone) {
          syncMerchantMetricsForPhone(oldOrder.sender_phone).catch(console.error);
        }
        if (oldOrder.receiver_phone && oldOrder.receiver_phone !== updatedOrder.receiver_phone) {
          syncMerchantMetricsForPhone(oldOrder.receiver_phone).catch(console.error);
        }
      }
      syncOrderMerchants(updatedOrder).catch(console.error);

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
    syncOrderMerchants(order).catch(console.error);
    io.emit("order_deleted", { _id: order._id.toString() });
    res.json({ success: true });
  };

  const updateDeliveryStatus = async (req, res) => {
    try {
      const _id = await resolveOrderId(req.params.id);
      if (!_id) return res.status(404).json({ error: "Order not found" });

      const { status, reason } = req.body;
      const update = {
        status,
        ...(status === "successful" ? { completed_at: new Date().toISOString() } : {}),
      };
      if (status === "unsuccessful" && reason) update.unsuccess_reason = reason;

      // ── Capture old status BEFORE update so we can detect successful→unsuccessful ──
      const oldOrder = await collections.ordersCol.findOne(
        { _id },
        { projection: { status: 1, assigned_driver_id: 1 } }
      );
      const previousStatus = oldOrder?.status;

      const result = await collections.ordersCol.findOneAndUpdate(
        { _id }, { $set: update }, { returnDocument: "after" }
      );

      const order = result.value || result;
      const sanitizedOrder = { ...order, _id: order._id.toString() };
      syncOrderMerchants(order).catch(console.error);

      broadcastUpdate(io, sanitizedOrder);
      emitStatusUpdate(io, sanitizedOrder);

      // ── Wallet deduction for outsource/walkman drivers on completion ──
      if (status === "successful" && order.assigned_driver_id) {
        try {
          const deductionAmount = parseFloat(
            process.env.WALLET_DEDUCTION_PER_DELIVERY || "10"
          );
          const driverObjId = safeObjectId(order.assigned_driver_id.toString());

          if (driverObjId) {
            const driver = await collections.driversCol.findOne(
              { _id: driverObjId },
              { projection: { driver_type: 1, balance: 1, name: 1 } }
            );

            const isWalletDriver =
              driver &&
              ["outsource", "walkman", "walk man"].includes(
                (driver.driver_type || "").toLowerCase()
              );

            if (isWalletDriver) {
              const updatedDriver = await collections.driversCol.findOneAndUpdate(
                { _id: driverObjId },
                { $inc: { balance: -deductionAmount } },
                { returnDocument: "after" }
              );

              const newBalance = (updatedDriver.value || updatedDriver)?.balance ?? 0;

              const walletPayload = {
                driver_id: driverObjId.toString(),
                balance: newBalance,
                deducted: deductionAmount,
                reason: "delivery_commission",
                updated_at: new Date(),
              };

              io.emit("wallet_updated", walletPayload);
              io.to(driverObjId.toString()).emit("wallet_updated", walletPayload);

              console.log(
                `💸 Wallet deducted ${deductionAmount} ETB from driver ${driver.name} (${driverObjId}). New balance: ${newBalance} ETB`
              );
            }
          }
        } catch (walletErr) {
          // Non-fatal — order is already marked successful, just log
          console.error("⚠️ Wallet deduction failed (order still completed):", walletErr.message);
        }
      }

      // ── Wallet REFUND: dispatcher reverted a completed order to unsuccessful ──
      const prevStatusClean = (previousStatus || "").toLowerCase();
      const newStatusClean = (status || "").toLowerCase();

      console.log(`[REFUND_DEBUG] Checking transition: ${prevStatusClean} -> ${newStatusClean}`);
      console.log(`[REFUND_DEBUG] Driver ID: ${order.assigned_driver_id}`);

      const isActuallyReverting =
        newStatusClean === "unsuccessful" &&
        (prevStatusClean === "successful" || prevStatusClean === "delivered");

      if (isActuallyReverting && order.assigned_driver_id) {
        console.log(`[REFUND_DEBUG] Transition valid. Attempting refund...`);
        try {
          const driverObjId = safeObjectId(order.assigned_driver_id.toString());
          if (driverObjId) {
            const driver = await collections.driversCol.findOne(
              { _id: driverObjId },
              { projection: { driver_type: 1, balance: 1, name: 1 } }
            );
            if (driver) {
              console.log(`[REFUND_DEBUG] Driver found: ${driver.name}, Type: ${driver.driver_type}`);
            } else {
              console.log(`[REFUND_DEBUG] Driver NOT found in DB for ID: ${driverObjId}`);
            }

            const isWalletDriver =
              driver &&
              ["outsource", "walkman", "walk man"].includes(
                (driver.driver_type || "").toLowerCase()
              );

            if (isWalletDriver) {
              // Calculate refund amount: 15% of order price (to match Python deduction)
              const orderPrice = parseFloat(order.price || 0);
              const refundAmount = orderPrice > 0
                ? Math.round(orderPrice * 0.15 * 100) / 100
                : parseFloat(process.env.WALLET_DEDUCTION_PER_DELIVERY || "10");

              console.log(`[REFUND_DEBUG] Refunding ${refundAmount} ETB (Price: ${orderPrice})`);

              const updatedDriver = await collections.driversCol.findOneAndUpdate(
                { _id: driverObjId },
                { $inc: { balance: refundAmount } }, // REFUND: add back
                { returnDocument: "after" }
              );

              const newBalance = (updatedDriver.value || updatedDriver)?.balance ?? 0;

              const walletPayload = {
                driver_id: driverObjId.toString(),
                balance: newBalance,
                refunded: refundAmount,
                reason: "unsuccessful_order_refund",
                updated_at: new Date(),
              };

              io.emit("wallet_updated", walletPayload);
              io.to(driverObjId.toString()).emit("wallet_updated", walletPayload);

              // ── Sync with Python backend so Driver App socket hears it ──
              try {
                const PYTHON_URL = (process.env.PYTHON_BACKEND_URL || "http://localhost:5000").replace(/\/+$/, "");
                const internalKey = process.env.INTERNAL_KEY || "tolo_internal_secret_2024";

                await axios.post(`${PYTHON_URL}/api/internal/wallet_update`, {
                  driver_id: driverObjId.toString(),
                  balance: newBalance
                }, {
                  headers: { "x-internal-key": internalKey }
                });
                console.log(`[REFUND_SYNC] Notified Python backend for driver ${driverObjId}`);
              } catch (syncErr) {
                console.error(`[REFUND_SYNC] Failed to notify Python backend:`, syncErr.message);
              }

              console.log(
                `💰 [REFUND] ${refundAmount} ETB added back to ${driver.name} (${driverObjId}) for order ${order._id}`
              );
            }
          }
        } catch (refundErr) {
          console.error("⚠️ Wallet refund failed:", refundErr.message);
        }
      }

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
      syncOrderMerchants(updated).catch(console.error);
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
      syncOrderMerchants(result).catch(console.error);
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
            pickupLocation: 1, dropoffLocation: 1, // Include location coordinates
            latitude: 1, longitude: 1, dropoff_latitude: 1, dropoff_longitude: 1, // Legacy mini app fields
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

      // Transform orders to ensure pickupLocation exists for mini app orders
      const transformedDocs = docs.map((d) => {
        const order = { ...d, _id: d._id.toString() };

        // If pickupLocation doesn't exist but latitude/longitude do (old mini app format)
        if (!order.pickupLocation && order.latitude != null && order.longitude != null) {
          order.pickupLocation = {
            type: "Point",
            coordinates: [parseFloat(order.longitude), parseFloat(order.latitude)]
          };
        }

        // Same for dropoff
        if (!order.dropoffLocation && order.dropoff_latitude != null && order.dropoff_longitude != null) {
          order.dropoffLocation = {
            type: "Point",
            coordinates: [parseFloat(order.dropoff_longitude), parseFloat(order.dropoff_latitude)]
          };
        }

        return order;
      });

      res.json(transformedDocs);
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
