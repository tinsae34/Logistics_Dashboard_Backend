const { ObjectId } = require("mongodb");
const { collections } = require("../config/db");
const { safeObjectId } = require("../utils/helpers");

module.exports = (io) => {
  const getDrivers = async (req, res) => {
    try {
      const drivers = await collections.driversCol.find({}, {
        projection: {
          name: 1, phone: 1, vehicle_plate: 1, is_online: 1, balance: 1,
          driver_type: 1, vehicle_type: 1, hidden_from_dispatch: 1, last_token_update: 1, is_working_today: 1,
          latitude: 1, longitude: 1, last_location_update: 1, last_seen: 1,
          last_heartbeat: 1, speed: 1, heading: 1
        }
      }).toArray();

      // ✅ FIX: Enrich with Redis real-time state using individual GET calls
      const redis = require("../config/redis").getPubClient();
      if (redis && drivers.length > 0) {
        try {
          console.log(`🔍 Checking Redis presence for ${drivers.length} drivers...`);

          // Check each driver individually (more reliable than mGet)
          const presenceChecks = await Promise.all(
            drivers.map(async (d) => {
              try {
                const presenceKey = `driver_presence:${d._id}`;
                const heartbeatKey = `driver_heartbeat:${d._id}`;

                const [presence, heartbeat] = await Promise.all([
                  redis.get(presenceKey),
                  redis.get(heartbeatKey)
                ]);

                return {
                  driverId: String(d._id),
                  is_online: !!presence,
                  last_heartbeat: heartbeat || null
                };
              } catch (err) {
                console.warn(`⚠️ Redis check failed for driver ${d._id}:`, err.message);
                return { driverId: String(d._id), is_online: d.is_online, last_heartbeat: null };
              }
            })
          );

          // Apply Redis status to drivers
          drivers.forEach((d) => {
            const check = presenceChecks.find(c => c.driverId === String(d._id));
            if (check) {
              d.is_online = check.is_online;
              if (check.last_heartbeat) {
                d.last_heartbeat = new Date(check.last_heartbeat);
              }
            }
          });

          const onlineCount = drivers.filter(d => d.is_online).length;
          console.log(`✅ Redis sync: ${onlineCount}/${drivers.length} drivers online`);

        } catch (redisErr) {
          console.error("❌ Redis enrichment failed in getDrivers:", redisErr.message);
          // Fallback to MongoDB status
        }
      } else if (!redis) {
        console.warn("⚠️ Redis not available, using MongoDB status (may be stale)");
      }

      res.json(drivers.map(d => ({ ...d, _id: d._id.toString() })));
    } catch (err) {
      console.error("❌ getDrivers error:", err);
      res.status(500).json({ error: "Failed to fetch drivers" });
    }
  };

  const getDriversWithStatus = getDrivers;

  const addDriver = async (req, res) => {
    try {
      const { name, phone, vehicle_plate, driver_type, vehicle_type } = req.body;
      if (!name || !phone) {
        return res.status(400).json({ error: "Name and Phone are required" });
      }

      const newDriver = {
        name, phone,
        vehicle_plate: vehicle_plate || "N/A",
        driver_type: driver_type || "official",
        vehicle_type: vehicle_type || "motorcycle",
        createdAt: new Date(),
      };

      const result = await collections.driversCol.insertOne(newDriver);
      res.status(201).json({ message: "Driver added", id: result.insertedId });
    } catch (err) {
      res.status(500).json({ error: "Failed to add driver" });
    }
  };

  const editDriver = async (req, res) => {
    try {
      const { id } = req.params;
      const { name, phone, vehicle_plate, driver_type, vehicle_type, hidden_from_dispatch } = req.body;

      const result = await collections.driversCol.updateOne(
        { _id: new ObjectId(id) },
        { $set: { name, phone, vehicle_plate, driver_type, vehicle_type, hidden_from_dispatch: !!hidden_from_dispatch, updatedAt: new Date() } }
      );

      if (result.matchedCount === 0) {
        return res.status(404).json({ error: "Driver not found" });
      }
      res.json({ message: "Driver updated successfully" });
    } catch (err) {
      res.status(500).json({ error: "Update failed" });
    }
  };

  const deleteDriver = async (req, res) => {
    try {
      const { id } = req.params;
      const result = await collections.driversCol.deleteOne({ _id: new ObjectId(id) });

      if (result.deletedCount === 0) {
        return res.status(404).json({ error: "Driver not found" });
      }
      res.json({ message: "Driver deleted" });
    } catch (err) {
      res.status(500).json({ error: "Delete failed" });
    }
  };

  // Toggle hidden_from_dispatch without requiring the full edit form
  const toggleDispatch = async (req, res) => {
    try {
      const { id } = req.params;
      const { hidden_from_dispatch } = req.body;
      const result = await collections.driversCol.updateOne(
        { _id: new ObjectId(id) },
        { $set: { hidden_from_dispatch: !!hidden_from_dispatch, updatedAt: new Date() } }
      );
      if (result.matchedCount === 0) return res.status(404).json({ error: "Driver not found" });
      res.json({ success: true, hidden_from_dispatch: !!hidden_from_dispatch });
    } catch (err) {
      res.status(500).json({ error: "Toggle failed" });
    }
  };

  const walletUpdate = async (req, res) => {
    try {
      const { driver_id, amount } = req.body;
      const _id = safeObjectId(driver_id);
      const topupAmount = parseFloat(amount);

      if (!_id || isNaN(topupAmount)) {
        return res.status(400).json({ error: "Invalid driver ID or amount" });
      }

      const result = await collections.driversCol.findOneAndUpdate(
        { _id },
        { $inc: { balance: topupAmount } },
        { returnDocument: "after", upsert: true }
      );

      const updatedDriver = result.value || result;
      const sanitizedBalance = updatedDriver.balance || 0;

      const updatePayload = {
        driver_id: _id.toString(),
        balance: sanitizedBalance,
        updated_at: new Date(),
      };

      io.emit("wallet_updated", updatePayload);
      io.to(_id.toString()).emit("wallet_updated", updatePayload);

      // Sync to Python backend
      try {
        const axios = require("axios");
        const PYTHON_URL = (process.env.PYTHON_BACKEND_URL || "https://driverappserver-production.up.railway.app").replace(/\/+$/, "");
        await axios.post(
          `${PYTHON_URL}/api/internal/wallet_update`,
          { driver_id: _id.toString(), balance: sanitizedBalance },
          {
            headers: { "x-internal-key": process.env.INTERNAL_KEY || "tolo_internal_secret_2024" },
            timeout: 3000
          }
        );
        console.log(`🚀 Python notified for Wallet Update: ${_id}`);
      } catch (err) {
        console.error("⚠️ Failed to notify Python worker for wallet update:", err.message);
      }

      console.log(`💰 Wallet updated for Driver ${_id}: +${topupAmount} (Total: ${sanitizedBalance})`);
      res.json({ success: true, balance: sanitizedBalance });
    } catch (err) {
      console.error("❌ Wallet update error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  };

  const walletBalance = async (req, res) => {
    try {
      const _id = safeObjectId(req.params.id);
      if (!_id) return res.status(400).json({ error: "Invalid ID" });

      const driver = await collections.driversCol.findOne({ _id }, { projection: { balance: 1, name: 1 } });
      if (!driver) return res.status(404).json({ error: "Driver not found" });

      res.json({ balance: driver.balance || 0 });
    } catch (err) {
      res.status(500).json({ error: "Internal server error" });
    }
  };

  const registerToken = async (req, res) => {
    try {
      const { driver_id, fcm_token } = req.body;
      const _id = safeObjectId(driver_id);

      if (!_id || !fcm_token) return res.status(400).json({ error: "Missing data" });

      await collections.driversCol.updateOne(
        { _id },
        { $set: { fcm_token, last_token_update: new Date() } }
      );

      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  };

  const getNearbyDrivers = async (req, res) => {
    try {
      const { lat, lng, radius, method } = req.query;

      if (!lat || !lng) {
        return res.status(400).json({ error: "Missing query parameters lat or lng" });
      }

      const latitude = parseFloat(lat);
      const longitude = parseFloat(lng);
      const searchRadiusKm = parseFloat(radius) || 5;

      if (isNaN(latitude) || isNaN(longitude)) {
        return res.status(400).json({ error: "lat and lng must be numeric" });
      }

      const activeMethod = (method || "mongo").toLowerCase();

      if (activeMethod === "mongo") {
        // ── MongoDB Geospatial $near search ──
        const maxDistanceMeters = searchRadiusKm * 1000;
        const drivers = await collections.driversCol.find({
          is_online: true,
          location: {
            $near: {
              $geometry: {
                type: "Point",
                coordinates: [longitude, latitude]
              },
              $maxDistance: maxDistanceMeters
            }
          }
        }, {
          projection: {
            name: 1, phone: 1, vehicle_plate: 1, is_online: 1, balance: 1,
            driver_type: 1, latitude: 1, longitude: 1, location: 1, last_seen: 1
          }
        }).toArray();

        // Calculate distance manually for clean response output
        const formatDistance = (d) => {
          if (d.location && d.location.coordinates) {
            const [dLng, dLat] = d.location.coordinates;
            const R = 6371;
            const dLatRad = (dLat - latitude) * Math.PI / 180;
            const dLonRad = (dLng - longitude) * Math.PI / 180;
            const a =
              Math.sin(dLatRad / 2) * Math.sin(dLatRad / 2) +
              Math.cos(latitude * Math.PI / 180) * Math.cos(dLat * Math.PI / 180) *
              Math.sin(dLonRad / 2) * Math.sin(dLonRad / 2);
            const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
            return R * c;
          }
          return null;
        };

        const results = drivers.map(d => ({
          ...d,
          _id: d._id.toString(),
          distance_km: formatDistance(d)
        }));

        return res.json({ success: true, method: "mongo", search_radius_km: searchRadiusKm, drivers: results });
      } else if (activeMethod === "redis") {
        // ── Redis Geospatial search ──
        const redis = require("../config/redis").getPubClient();
        if (!redis) {
          return res.status(503).json({ error: "Redis is currently unavailable" });
        }

        let redisResults = [];
        try {
          redisResults = await redis.geosearch(
            "driver_locations_geo",
            "FROMLONLAT", parseFloat(longitude), parseFloat(latitude),
            "BYRADIUS", parseFloat(searchRadiusKm), "km",
            "ASC",
            "COUNT", 50,
            "WITHDIST"
          );
        } catch (err) {
          try {
            redisResults = await redis.georadius(
              "driver_locations_geo",
              parseFloat(longitude),
              parseFloat(latitude),
              parseFloat(searchRadiusKm),
              "km",
              "WITHDIST",
              "ASC",
              "COUNT",
              50
            );
          } catch (err2) {
            return res.status(500).json({ error: "Redis geospatial query failed", message: err2.message });
          }
        }

        // Extract member IDs
        const driverIds = (redisResults || []).map(res => {
          if (!res) return null;
          if (typeof res === "string") return res;
          if (Array.isArray(res)) return res[0];
          return res.member || res.name || null;
        }).filter(Boolean);

        if (driverIds.length === 0) {
          return res.json({ success: true, method: "redis", search_radius_km: searchRadiusKm, drivers: [] });
        }

        const objectIds = driverIds.map(id => safeObjectId(id)).filter(Boolean);
        const drivers = await collections.driversCol.find({
          _id: { $in: objectIds }
        }, {
          projection: {
            name: 1, phone: 1, vehicle_plate: 1, is_online: 1, balance: 1,
            driver_type: 1, latitude: 1, longitude: 1, location: 1, last_seen: 1,
            last_location_update: 1, last_heartbeat: 1, speed: 1, heading: 1
          }
        }).toArray();

        // Order drivers according to Redis geo results list
        const driverMap = new Map(drivers.map(d => [d._id.toString(), d]));
        const sortedDrivers = driverIds.map(id => {
          const d = driverMap.get(id);
          if (!d) return null;

          let dist = null;
          if (d.location && d.location.coordinates) {
            const [dLng, dLat] = d.location.coordinates;
            const R = 6371;
            const dLatRad = (dLat - latitude) * Math.PI / 180;
            const dLonRad = (dLng - longitude) * Math.PI / 180;
            const a =
              Math.sin(dLatRad / 2) * Math.sin(dLatRad / 2) +
              Math.cos(latitude * Math.PI / 180) * Math.cos(dLat * Math.PI / 180) *
              Math.sin(dLonRad / 2) * Math.sin(dLonRad / 2);
            const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
            dist = R * c;
          }

          return {
            ...d,
            _id: d._id.toString(),
            distance_km: dist
          };
        }).filter(Boolean);

        return res.json({ success: true, method: "redis", search_radius_km: searchRadiusKm, drivers: sortedDrivers });
      } else {
        return res.status(400).json({ error: "Invalid search method. Supported methods: mongo, redis" });
      }
    } catch (err) {
      console.error("getNearbyDrivers error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  };

  return {
    getDrivers, getDriversWithStatus, addDriver, editDriver, deleteDriver, toggleDispatch,
    walletUpdate, walletBalance, registerToken, getNearbyDrivers,
  };
};
