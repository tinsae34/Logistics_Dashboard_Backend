
// server.js
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const cors = require("cors");
const { MongoClient, ObjectId } = require("mongodb");
const axios = require("axios");
const app = express();
const PDFDocument = require("pdfkit-table");
const admin = require("firebase-admin");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const rateLimit = require("express-rate-limit");
const helmet = require("helmet");
const serviceAccount = require("./firebase-key.json"); // Download from Firebase Console

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
});

app.use(helmet()); // 🛡️ Security Headers
app.use(express.json({ limit: "10kb" })); // 📦 Request Size Limits

// Rate Limiter
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // Limit each IP to 100 requests per windowMs
  message: { error: "Too many requests, please try again later." },
});
app.use("/api/", limiter);

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

const JWT_SECRET = process.env.JWT_SECRET || "your-dashboard-secret-key";
const INTERNAL_API_KEY = process.env.INTERNAL_API_KEY || "your-internal-key";


const MONGO_URI = process.env.MONGO_URI;
const ORDERS_DB = process.env.ORDERS_DB;
const ORDERS_COL = process.env.ORDERS_COL;
const DRIVERS_DB = process.env.DRIVERS_DB;
const DRIVERS_COL = process.env.DRIVERS_COL;
const AUDIT_COL = "audit_logs";
const PORT = process.env.PORT || 5001;
let ordersCol;
let driversCol;
let auditCol;


const AFRO_TOKEN = process.env.AFRO_TOKEN;
const AFRO_SENDER_ID = process.env.AFRO_SENDER_ID;


/* ---------------- HELPERS ---------------- */
const logAudit = async (user, action, details = {}, ip = "unknown") => {
  try {
    await auditCol.insertOne({
      username: user?.username || "system",
      role: user?.role || "system",
      action,
      details,
      ip,
      timestamp: new Date()
    });
  } catch (err) {
    console.error("❌ Audit Log Error:", err);
  }
};

const sendPushNotification = async (token, title, body, data = {}) => {
  if (!token) return;
  const message = {
    notification: { title, body },
    data: data, // You can send the order_id here
    token: token,
  };

  try {
    await admin.messaging().send(message);
    console.log("🚀 Push notification sent successfully");
  } catch (error) {
    console.error("❌ FCM Error:", error);
  }
};

const safeObjectId = (id) => {
  if (!id) return null;
  return ObjectId.isValid(id) ? new ObjectId(id) : null;
};

/* ---------------- AUTH MIDDLEWARE ---------------- */
const verifyToken = (req, res, next) => {
  const authHeader = req.headers["authorization"];
  const token = authHeader && authHeader.split(" ")[1];

  if (!token) return res.status(401).json({ error: "Access denied: Token missing" });

  try {
    const verified = jwt.verify(token, JWT_SECRET);
    req.user = verified;

    // 🏎️ Driver-level permission isolation
    if (req.user.role === "driver") {
      // Drivers should only access specific endpoints
      const allowedPathPrefixes = ["/api/drivers/register-token", "/api/deliveries"];
      const isAllowed = allowedPathPrefixes.some(p => req.path.startsWith(p));
      if (!isAllowed) {
        return res.status(403).json({ error: "Forbidden: Drivers only access specific data" });
      }
    }
    next();
  } catch (err) {
    res.status(401).json({ error: "Invalid token" });
  }
};

const internalOnly = (req, res, next) => {
  const apiKey = req.headers["x-internal-key"];
  if (!apiKey || apiKey !== INTERNAL_API_KEY) {
    return res.status(403).json({ error: "Forbidden: Internal use only" });
  }
  next();
};
const resolveOrderId = async (id) => {
  if (!id) return null;
  if (!ObjectId.isValid(id)) return null;

  const _id = new ObjectId(id);

  const exists = await ordersCol.findOne(
    { _id },
    { projection: { _id: 1 } }
  );

  return exists ? _id : null;
};




/* ---------------- DB INIT ---------------- */
async function initDb() {
  const client = new MongoClient(MONGO_URI);
  await client.connect();

  // Orders DB
  const ordersDB = client.db(ORDERS_DB);
  ordersCol = ordersDB.collection(ORDERS_COL);

  // Drivers DB
  const driversDB = client.db(DRIVERS_DB);
  driversCol = driversDB.collection(DRIVERS_COL);
  auditCol = driversDB.collection(AUDIT_COL); // Audit logs in Drivers DB for convenience

  console.log("✅ MongoDB connected (orders, drivers & audit)");
}

/* ---------------- HELPERS (Moved outside to be accessible) ---------------- */
const broadcastUpdate = (order) => {
  io.emit("order_updated", {
    ...order,
    _id: order._id.toString(),
  });
};

const emitStatusUpdate = (order) => {
  io.emit("order_status_updated", {
    ...order,
    _id: order._id.toString(),
  });
};

/* ---------------- SOCKET ---------------- */
io.use((socket, next) => {
  const token = socket.handshake.auth.token || socket.handshake.query.token;
  if (!token) return next(new Error("Authentication error: Token missing"));

  try {
    const verified = jwt.verify(token, JWT_SECRET);
    socket.user = verified;
    next();
  } catch (err) {
    next(new Error("Authentication error: Invalid token"));
  }
});

io.on("connection", async (socket) => {
  console.log("🟢 Authenticated Client connected:", socket.id, "User:", socket.user.username);

  // 1. Join Room for private messaging
  socket.on("join_driver", (driverId) => {
    if (!driverId) return;
    socket.join(driverId);
    console.log(`🚗 Driver joined room: ${driverId}`);
  });

  // 2. Handle New Order Broadcast
  socket.on("new_order", async (order) => {
    try {
      const _id = safeObjectId(order._id);
      if (!_id) return;

      const saved = await ordersCol.findOne({ _id });
      if (!saved) return;

      io.emit("order_created", {
        ...saved,
        _id: saved._id.toString(),
      });
    } catch (err) {
      console.error("❌ new_order broadcast failed:", err);
    }
  });

  // 3. Generic update
  socket.on("update_order", async ({ order_id, updates }, ack) => {
    try {
      const _id = safeObjectId(order_id);
      if (!_id) return ack?.({ success: false, message: "Invalid ID" });

      const resDoc = await ordersCol.findOneAndUpdate(
        { _id },
        { $set: updates },
        { returnDocument: "after" }
      );

      const doc = resDoc.value || resDoc;
      if (!doc) return ack?.({ success: false, message: "Order not found" });

      broadcastUpdate(doc);
      ack?.({ success: true });
    } catch (err) {
      console.error(err);
      ack?.({ success: false });
    }
  });

  // 4. Assign Driver (The Unified Logic)
  socket.on("assign_driver", async ({ order_id, driver_id }, ack) => {
    try {
      const orderObjectId = safeObjectId(order_id);
      const driverObjectId = safeObjectId(driver_id);

      if (!orderObjectId || !driverObjectId) {
        return ack?.({ success: false, error: "Invalid IDs" });
      }

      const [order, driver] = await Promise.all([
        ordersCol.findOne({ _id: orderObjectId }),
        driversCol.findOne({ _id: driverObjectId }),
      ]);

      if (!order || !driver) {
        return ack?.({ success: false, error: "Order or Driver not found" });
      }

      const update = {
        assigned_driver_id: driverObjectId,
        assigned_driver_name: driver.name,
        status: "assigned",
        assigned_at: new Date(),
      };

      const result = await ordersCol.findOneAndUpdate(
        { _id: orderObjectId },
        { $set: update },
        { returnDocument: "after" }
      );

      const doc = result.value || result;
      const updatedOrder = { ...doc, _id: doc._id.toString() };

      // 🔥 NOTIFY PYTHON WORKER: (With Retry Logic)
      if (driver_id) {
        const MAX_RETRIES = 3;
        let attempt = 0;
        let notified = false;

        while (attempt < MAX_RETRIES && !notified) {
          try {
            await axios.post("https://driverappserver-production.up.railway.app/api/internal/notify_driver", {
              driver_id: driver_id,
              delivery_id: updatedOrder._id
            }, { timeout: 3000 }); // 3s timeout per attempt

            console.log(`🚀 Python notified for Driver: ${driver_id}`);
            notified = true;
          } catch (err) {
            attempt++;
            console.error(`⚠️ Failed to notify Python worker (Attempt ${attempt}/${MAX_RETRIES}):`, err.message);
            if (attempt < MAX_RETRIES) await new Promise(res => setTimeout(res, 500)); // Wait 500ms
          }
        }

        if (!notified) {
          console.error("❌ gave up notifying Python worker after 3 attempts");
          // Fallback: Send FCM directly from Node if Python fails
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

      // Existing broadcasts
      io.emit("order_updated", updatedOrder);
      emitStatusUpdate(updatedOrder);
      // Notify the specific driver room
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

      const result = await ordersCol.findOneAndUpdate(
        { _id },
        { $set: updateData },
        { returnDocument: "after" }
      );

      const doc = result.value || result;
      if (doc) {
        const sanitized = { ...doc, _id: doc._id.toString() };
        io.emit("order_updated", sanitized);
        emitStatusUpdate(sanitized);
        ack?.({ success: true });
      } else {
        ack?.({ success: false, error: "Order not found" });
      }
    } catch (err) {
      console.error("❌ update_order_status error:", err);
      ack?.({ success: false });
    }
  });

  // 6. Handle Disconnect
  socket.on("disconnect", () => {
    console.log("🔴 Client disconnected:", socket.id);
  });
});
/* ---------------- API ---------------- */
// 🔐 Auth: Login
app.post("/api/auth/login", async (req, res) => {
  const { username, password, role } = req.body;

  // Simple hardcoded check (matching current frontend logic but on server)
  // In a real app, you'd fetch from a Users collection
  let authenticated = false;
  if (role === "admin" && username === "admin" && password === "admin123") authenticated = true;
  if (role === "call-center" && username === "call" && password === "call123") authenticated = true;

  if (authenticated) {
    const token = jwt.sign({ username, role }, JWT_SECRET, { expiresIn: "24h" });
    await logAudit({ username, role }, "login", { success: true }, req.ip);
    return res.json({ success: true, token, user: { username, role } });
  }

  await logAudit({ username, role: role || "unknown" }, "login_attempt", { success: false }, req.ip);
  res.status(401).json({ success: false, error: "Invalid credentials" });
});

// ✅ NEW: Receive updates from Python Worker
app.post("/api/status-sync", internalOnly, async (req, res) => {
  try {
    const { order_id, status, driver_id } = req.body;
    const _id = safeObjectId(order_id);

    if (!_id) return res.status(400).json({ error: "Invalid ID" });

    const result = await ordersCol.findOneAndUpdate(
      { _id },
      { $set: { status, updatedAt: new Date() } },
      { returnDocument: "after" }
    );

    const updatedDoc = result.value || result;
    const sanitized = { ...updatedDoc, _id: updatedDoc._id.toString() };

    // 🔥 This updates the Dashboard UI in real-time
    io.emit("order_updated", sanitized);
    emitStatusUpdate(sanitized);

    res.json({ success: true });
  } catch (err) {
    console.error("Sync Error:", err);
    res.status(500).json({ error: "Sync failed" });
  }
});
// Register or Update Driver FCM Token
app.post("/api/drivers/register-token", verifyToken, async (req, res) => {
  try {
    const { driver_id, fcm_token } = req.body;
    const _id = safeObjectId(driver_id);

    if (!_id || !fcm_token) return res.status(400).json({ error: "Missing data" });

    await driversCol.updateOne(
      { _id },
      { $set: { fcm_token: fcm_token, last_token_update: new Date() } }
    );

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ✅ Sync status from Python Backend
app.post("/api/internal/driver-status-sync", internalOnly, async (req, res) => {
  try {
    const { driver_id, is_online } = req.body;
    console.log(`📡 Status sync: Driver ${driver_id} is now ${is_online ? 'ONLINE' : 'OFFLINE'}`);

    // Emit to all dashboard clients
    io.emit("driver_status_updated", { driver_id, is_online });

    res.json({ success: true });
  } catch (err) {
    console.error("❌ Status sync error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});


// Drivers
app.get("/api/drivers", verifyToken, async (_, res) => {
  const drivers = await driversCol.find({}).toArray();
  res.json(drivers);
});

// Deliveries
app.get("/api/deliveries", verifyToken, async (_, res) => {
  const docs = await ordersCol.find({}).sort({ timestamp: -1 }).toArray();
  res.json(docs.map((d) => ({ ...d, _id: d._id.toString() })));
});



app.post("/api/assign_driver/:id", verifyToken, async (req, res) => {
  try {
    const orderObjectId = safeObjectId(req.params.id);
    const driverId = req.body.driver_id;
    const driverObjectId = safeObjectId(driverId);

    if (!orderObjectId || !driverObjectId) {
      return res.status(400).json({ error: "Invalid order or driver ID" });
    }

    // Fetch order and driver
    const [order, driver] = await Promise.all([
      ordersCol.findOne({ _id: orderObjectId }),
      driversCol.findOne({ _id: driverObjectId }),
    ]);

    if (!order) return res.status(404).json({ error: "Order not found" });
    if (!driver) return res.status(404).json({ error: "Driver not found" });

    // Prepare update (do NOT touch status)
    const update = {
      assigned_driver_id: driverObjectId,
      assigned_driver_name: driver.name,

    };

    // Perform update safely
    const updateResult = await ordersCol.updateOne(
      { _id: orderObjectId },
      { $set: update }
    );

    if (updateResult.matchedCount === 0) {
      console.error("❌ Order not found or update failed:", orderObjectId);
      return res
        .status(404)
        .json({ error: "Order not found or update failed" });
    }

    // Fetch updated document
    const updatedOrder = await ordersCol.findOne({ _id: orderObjectId });
    updatedOrder._id = updatedOrder._id.toString();

    await logAudit(req.user, "assign_driver", { order_id: updatedOrder._id, driver_id: driverId }, req.ip);

    // 🔥 Broadcast to all dashboards
    io.emit("order_updated", updatedOrder);

    // 🔔 Notify the assigned driver only
    io.to(driverId).emit("driver_assigned", { order_id: updatedOrder._id });

    return res.json({ success: true, order: updatedOrder });
  } catch (err) {
    console.error("❌ assign_driver API error:", err);
    return res.status(500).json({ error: "Server error" });
  }
});

// Mark successful / unsuccessful
app.post("/api/update_delivery_status/:id", verifyToken, async (req, res) => {
  try {
    const _id = await resolveOrderId(req.params.id);
    if (!_id) return res.status(404).json({ error: "Order not found" });

    const { status, reason } = req.body;

    const update = {
      status,
      // If setting to successful, mimic the 'completed_at' timestamp
      ...(status === "successful" ? { completed_at: new Date().toISOString() } : {})
    };

    if (status === "unsuccessful" && reason) update.unsuccess_reason = reason;

    const result = await ordersCol.findOneAndUpdate(
      { _id },
      { $set: update },
      { returnDocument: "after" }
    );

    const order = result.value || result;
    const sanitizedOrder = { ...order, _id: order._id.toString() };

    await logAudit(req.user, "update_delivery_status", { order_id: sanitizedOrder._id, status }, req.ip);

    // 🔥 Use both emits for backward and forward compatibility
    io.emit("order_updated", sanitizedOrder);
    emitStatusUpdate(sanitizedOrder);

    res.json(sanitizedOrder);
  } catch (err) {
    console.error("update_delivery_status failed:", err);
    res.status(500).json({ error: "Server error" });
  }
});
// Update single field (price / delivery_type)
app.post("/api/update_delivery_field/:id", verifyToken, async (req, res) => {
  try {
    const _id = await resolveOrderId(req.params.id);
    if (!_id) return res.status(404).json({ error: "Order not found" });

    const { field, value } = req.body;
    const allowed = ["price", "delivery_type"];

    if (!allowed.includes(field))
      return res.status(400).json({ error: "Field not allowed" });

    let normalizedValue = value;
    if (field === "price" && value !== "" && value !== null) {
      const parsed = parseInt(value, 10);
      normalizedValue = Number.isNaN(parsed) ? value : parsed;
    }

    // 1️⃣ Update
    await ordersCol.updateOne(
      { _id },
      { $set: { [field]: normalizedValue } }
    );

    // 2️⃣ Fetch fresh document (Flask-style safety)
    const updated = await ordersCol.findOne({ _id });

    if (!updated)
      return res.status(404).json({ error: "Order not found after update" });

    await logAudit(req.user, "update_delivery_field", { order_id: _id.toString(), field, value }, req.ip);

    const order = {
      ...updated,
      _id: updated._id.toString(),
    };

    io.emit("order_updated", order);

    res.json(order);
  } catch (err) {
    console.error("update_delivery_field failed:", err);
    res.status(500).json({ error: "Server error" });
  }
});



// Delete
app.delete("/api/delete_order/:id", verifyToken, async (req, res) => {
  const _id = safeObjectId(req.params.id);
  if (!_id) return res.status(400).json({ error: "Invalid ID" });

  const order = await ordersCol.findOne({ _id });
  if (!order) return res.status(404).json({ error: "Order not found" });

  await ordersCol.deleteOne({ _id });
  await logAudit(req.user, "delete_order", { order_id: order._id.toString() }, req.ip);
  io.emit("order_deleted", { _id: order._id.toString() });
  res.json({ success: true });
});


app.post("/api/create_delivery", verifyToken, async (req, res) => {
  try {
    const {
      username,
      source,
      pickup,
      dropoff,
      sender_phone,
      receiver_phone,
      full_address,
      quantity,
      item_description,
      payment_from_sender_or_receiver,
      delivery_type,
      price
    } = req.body;

    // 1. Generate current time for Addis Ababa
    const now = new Date();
    const formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Africa/Addis_Ababa",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });

    const parts = formatter.formatToParts(now);
    const d = {};
    parts.forEach(({ type, value }) => { d[type] = value; });

    // 2. Create the exact string format: 2026-01-05 08:48:36
    const timestamp = `${d.year}-${d.month}-${d.day} ${d.hour}:${d.minute}:${d.second}`;

    // 3. ✅ FIX: Force createdAt to be a Date object that matches local time
    // Constructing a new Date using the local parts ensures the DB object
    // aligns with your timestamp string for sorting and analytics.
    const localDateStr = `${d.year}-${d.month}-${d.day}T${d.hour}:${d.minute}:${d.second}.000Z`;
    const createdAtLocal = new Date(localDateStr);

    const newOrder = {
      username,
      user_name: username,
      source: source || "web",
      pickup,
      dropoff,
      sender_phone,
      receiver_phone,
      full_address,
      quantity: Number(quantity) || 1,
      item_description,
      payment_from_sender_or_receiver,
      delivery_type,
      price: price !== undefined && price !== null ? Number(price) : null,
      timestamp,
      createdAt: createdAtLocal,
      status: "pending",
    };

    const result = await ordersCol.insertOne(newOrder);
    newOrder._id = result.insertedId;


    io.emit("order_created", { ...newOrder, _id: newOrder._id.toString() });

    await logAudit(req.user, "create_delivery", { order_id: newOrder._id.toString() }, req.ip);

    res.json({ success: true, order: newOrder });
  } catch (err) {
    console.error("create_delivery failed:", err);
    res.status(500).json({ error: "Server error" });
  }
});

async function sendSms(phoneNumber, message) {
  try {
    const res = await axios.post(
      "https://api.afromessage.com/api/send",
      {
        callback: "YOUR_CALLBACK",
        from: AFRO_SENDER_ID,
        sender: "Tolo ET",
        to: phoneNumber,
        message: message,
      },
      {
        headers: {
          Authorization: `Bearer ${AFRO_TOKEN}`,
          "Content-Type": "application/json",
        },
      }
    );

    if (res.status === 200 && res.data.acknowledge === "success") return true;
    return false;
  } catch (err) {
    console.error("❌ SMS send failed:", err.response?.data || err.message);
    return false;
  }
}

// API route to notify driver & customer
app.post("/api/send_sms", verifyToken, async (req, res) => {
  try {
    const { delivery_id } = req.body;
    if (!delivery_id) return res.status(400).json({ success: false, error: "Missing delivery_id" });

    const delivery = await ordersCol.findOne({ _id: safeObjectId(delivery_id) });
    if (!delivery || !delivery.assigned_driver_id)
      return res.status(400).json({ success: false, error: "No driver assigned" });

    const driver = await driversCol.findOne({ _id: safeObjectId(delivery.assigned_driver_id) });
    if (!driver || !driver.phone)
      return res.status(400).json({ success: false, error: "Driver phone number not found" });

    const pickup = delivery.pickup || "N/A";
    const dropoff = delivery.dropoff || "N/A";
    const senderPhone = delivery.sender_phone || "N/A";
    const receiverPhone = delivery.receiver_phone || "N/A";
    const item = delivery.item_description || "N/A";
    const price = delivery.price || "N/A";
    const collectFrom = delivery.payment_from_sender_or_receiver || "N/A";
    const quantity = delivery.quantity || 1;

    const messageDriver =
      `🚚 New Delivery Order\nPickup (Sender): ${pickup} (${senderPhone})\nDrop (Receiver): ${dropoff} (${receiverPhone})\nItems: ${item} (${price})\n Quantity: ${quantity}\n Payment Collect from: ${collectFrom}`;

    const messageCustomer =
      `📦 New Delivery Order / አዲስ ትዕዛዝ\nLocation: ${pickup} to ${dropoff}\nItems: ${item} (${price})\n Quantity: ${quantity}\n Driver: ${driver.name || "N/A"} - ${driver.phone || "N/A"} (${driver.vehicle_plate || "N/A"})\nTolo Delivery`;

    await sendSms(driver.phone, messageDriver);
    await sendSms(senderPhone, messageCustomer);
    await sendSms(receiverPhone, messageCustomer);

    await logAudit(req.user, "send_sms", { delivery_id, driver_id: delivery.assigned_driver_id }, req.ip);

    await ordersCol.updateOne(
      { _id: safeObjectId(delivery_id) },
      { $set: { notified: true } }
    );

    res.json({ success: true, message: "Driver and customer notified successfully" });
  } catch (err) {
    console.error("❌ Error sending SMS:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});



app.get("/api/analytics/detailed", verifyToken, async (req, res) => {
  try {
    // Support both ?start=ISO&end=ISO and ?days=N
    let sinceDate, untilDate;
    if (req.query.start && req.query.end) {
      sinceDate = new Date(req.query.start);
      untilDate = new Date(req.query.end);
    } else {
      const days = parseInt(req.query.days) || 30;
      untilDate = new Date();
      sinceDate = new Date(untilDate.getTime() - (days * 24 * 60 * 60 * 1000));
    }

    // 2. Fetch all data
    const deliveries = await ordersCol.find({}).toArray();
    const driversData = await driversCol.find({}).toArray();

    const driverNameMap = {};
    driversData.forEach(dr => {
      driverNameMap[dr._id.toString()] = dr.name || "Unnamed";
    });

    const stats = {
      dailyCounts: {},
      statusCounts: { successful: 0, unsuccessful: 0, pending: 0 },
      typeCounts: { payable: 0, free: 0 }, // Added for Payable vs Free chart
      driverPerformance: {},
      totalUsers: 0,
      totalMoney: 0,
      birrCounts: { 100: 0, 200: 0, 300: 0 },
      customerStats: []
    };

    const senderCounts = {};
    const receiverCounts = {};
    const uniqueSenders = new Set();

    deliveries.forEach((d) => {
      let ts = d.timestamp;
      if (typeof ts === 'string') ts = new Date(ts.replace(/-/g, "/"));
      if (!(ts instanceof Date) || isNaN(ts)) return;

      // --- Time Range Filter ---
      if (ts < sinceDate || ts > untilDate) return;

      const status = (d.status || "pending").toLowerCase();
      const price = parseInt(d.price) || 0;
      const dType = (d.delivery_type || "payable").toLowerCase();

      // 1. Daily Volume
      const day = ts.toISOString().split("T")[0];
      stats.dailyCounts[day] = (stats.dailyCounts[day] || 0) + 1;

      // 2. Status Counts
      if (stats.statusCounts.hasOwnProperty(status)) stats.statusCounts[status]++;

      // 3. Payable vs Free Logic
      if (dType === "free") stats.typeCounts.free++;
      else stats.typeCounts.payable++;

      // 4. Revenue Logic
      if (status === "successful") {
        stats.totalMoney += price;
        if ([100, 200, 300].includes(price)) stats.birrCounts[price]++;
      }

      // 5. Customer Aggregation
      if (d.sender_phone) {
        uniqueSenders.add(d.sender_phone);
        if (!senderCounts[d.sender_phone]) senderCounts[d.sender_phone] = { sent: 0, location: d.pickup || "Unknown" };
        senderCounts[d.sender_phone].sent++;
      }
      if (d.receiver_phone) {
        if (!receiverCounts[d.receiver_phone]) receiverCounts[d.receiver_phone] = { received: 0, location: d.dropoff || "Unknown" };
        receiverCounts[d.receiver_phone].received++;
      }

      // 6. Driver Performance
      const driverId = d.assigned_driver_id ? d.assigned_driver_id.toString() : null;
      if (driverId) {
        const driverName = driverNameMap[driverId] || "Unknown";
        stats.driverPerformance[driverName] = (stats.driverPerformance[driverName] || 0) + 1;
      }
    });

    // Merge Customers & Sort
    const allPhones = new Set([...Object.keys(senderCounts), ...Object.keys(receiverCounts)]);
    stats.customerStats = Array.from(allPhones).map(phone => {
      const s = senderCounts[phone] || { sent: 0, location: "Unknown" };
      const r = receiverCounts[phone] || { received: 0, location: "Unknown" };
      return {
        phone,
        location: s.location !== "Unknown" ? s.location : r.location,
        sent: s.sent,
        received: r.received,
        total: s.sent + r.received
      };
    }).sort((a, b) => b.total - a.total).slice(0, 15);

    stats.totalUsers = uniqueSenders.size;
    res.json(stats);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});



/* ---------------- HELPERS & EXPORT LOGIC ---------------- */

const getFilterDate = (days) => {
  const now = new Date();
  return new Date(now.getTime() - (days * 24 * 60 * 60 * 1000));
};

// Support ?start=ISO&end=ISO OR ?days=N
const getDateRange = (req) => {
  if (req.query.start && req.query.end) {
    const sinceDate = new Date(req.query.start);
    const untilDate = new Date(req.query.end);
    // Calculate approximate days for labels
    const diffDays = Math.max(1, Math.round((untilDate - sinceDate) / (24 * 60 * 60 * 1000)));
    const label = `${sinceDate.toLocaleDateString('en-GB')} - ${untilDate.toLocaleDateString('en-GB')}`;
    return { sinceDate, untilDate, days: diffDays, label };
  }
  const days = parseInt(req.query.days) || 30;
  const untilDate = new Date();
  const sinceDate = getFilterDate(days);
  const label = days >= 365 ? 'All Time' : `Last ${days} Days`;
  return { sinceDate, untilDate, days, label };
};

const parseTimestamp = (ts) => {
  if (!ts) return new Date(0);
  if (ts instanceof Date) return ts;
  if (typeof ts === 'string') return new Date(ts.replace(/-/g, "/"));
  return new Date(ts);
};

const generatePDF = async (res, title, headers, rows, fileName, summaryData = null, dateLabel = '') => {
  const doc = new PDFDocument({ margin: 30, size: 'A4' });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename=${fileName}.pdf`);
  doc.pipe(res);

  // Company header
  doc.fontSize(18).font('Helvetica-Bold').fillColor('#001B74').text('Tech City PLC', { align: 'center' });
  doc.fontSize(11).font('Helvetica').fillColor('#333333').text(title, { align: 'center' });
  if (dateLabel) {
    doc.fontSize(9).fillColor('#666666').text(`Report Period: ${dateLabel}`, { align: 'center' });
  }
  doc.moveDown(0.5);
  doc.moveTo(30, doc.y).lineTo(565, doc.y).strokeColor('#001B74').stroke();
  doc.moveDown(0.5);
  doc.fillColor('black');

  if (summaryData) {
    doc.fontSize(11).font('Helvetica-Bold');
    Object.entries(summaryData).forEach(([label, value]) => {
      doc.text(`${label}: ${value}`);
    });
    doc.moveDown();
  }

  const columnCount = headers.length;
  const colWidth = columnCount > 6 ? 65 : 90;

  await doc.table({
    headers: headers,
    rows: rows
  }, {
    prepareHeader: () => doc.fontSize(8).font("Helvetica-Bold"),
    prepareRow: (row, i) => {
      const isTotal = row[0] === "TOTAL";
      doc.fontSize(8).font(isTotal ? "Helvetica-Bold" : "Helvetica");
    },
    padding: 3
  });

  doc.end();
};

const generateComplexDriverPDF = async (res, days, summaryRows, breakdownData, dateLabel = '') => {
  const doc = new PDFDocument({ margin: 40, size: 'A4' });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename=driver_report.pdf`);
  doc.pipe(res);

  // Company header
  doc.fontSize(18).font('Helvetica-Bold').fillColor('#001B74').text('Tech City PLC', { align: 'center' });
  doc.fontSize(13).font('Helvetica').fillColor('#333333').text('Driver Performance Report', { align: 'center' });
  if (dateLabel) {
    doc.fontSize(9).fillColor('#666666').text(`Report Period: ${dateLabel}`, { align: 'center' });
  }
  doc.moveDown(0.5);
  doc.moveTo(40, doc.y).lineTo(555, doc.y).strokeColor('#001B74').stroke();
  doc.moveDown(0.7);
  doc.fillColor('black');

  // Section 1: Summary Title
  doc.fontSize(14).font('Helvetica-Bold').text(`Successful Deliveries Summary`);
  doc.moveDown();

  // Summary Table
  await doc.table({
    headers: ["Driver", "100 Br", "200 Br", "300 Br", "Total", "Price", "Avg/Day"],
    rows: summaryRows
  }, {
    prepareHeader: () => doc.fontSize(9).font("Helvetica-Bold"),
    prepareRow: (row) => doc.fontSize(8).font(row[0] === "TOTAL" ? "Helvetica-Bold" : "Helvetica")
  });

  doc.addPage();

  // Section 2: Daily Breakdown per Driver
  doc.fontSize(16).font('Helvetica-Bold').text("Daily Breakdown per Driver");
  doc.moveDown();

  for (const item of breakdownData) {
    doc.fontSize(12).font('Helvetica-Bold').fillColor('#2563eb').text(`Driver: ${item.driverName}`);
    doc.fillColor('black');
    doc.moveDown(0.5);

    await doc.table({
      headers: ["Date", "Deliveries"],
      rows: item.rows
    }, {
      prepareHeader: () => doc.fontSize(9).font("Helvetica-Bold"),
      prepareRow: () => doc.fontSize(8).font("Helvetica")
    });
    doc.moveDown();
  }

  doc.end();
};
const generateMasterRegistrationPDF = async (res, days, summary, daily, drivers, locations, dateLabel = '') => {
  const PDFDocument = require("pdfkit-table");
  const doc = new PDFDocument({ margin: 40, size: 'A4' });

  doc.on('error', err => {
    console.error("PDF stream error:", err);
  });

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename=Master_Report.pdf`);
  doc.pipe(res);

  // Company header
  doc.fontSize(18).font('Helvetica-Bold').fillColor('#001B74').text('Tech City PLC', { align: 'center' });
  doc.fontSize(13).font('Helvetica').fillColor('#333333').text('Analytics Master Report', { align: 'center' });
  if (dateLabel) {
    doc.fontSize(9).fillColor('#666666').text(`Report Period: ${dateLabel}`, { align: 'center' });
  }
  doc.moveDown(0.5);
  doc.moveTo(40, doc.y).lineTo(555, doc.y).strokeColor('#001B74').stroke();
  doc.moveDown(0.7);
  doc.fillColor('black');
  doc.moveDown();

  // Updated safeTable to accept column widths
  const safeTable = async (title, headers, rows, widths = []) => {
    doc.fontSize(14).font('Helvetica-Bold').fillColor('#1f2937').text(title);
    doc.moveDown(0.5);

    if (!rows || rows.length === 0) {
      doc.fontSize(10).font('Helvetica-Oblique').fillColor('gray').text("No data available for this section.");
      doc.moveDown();
      return;
    }

    const sanitizedRows = rows.map(row =>
      row.map(cell => (cell === undefined || cell === null ? "-" : String(cell)))
    );

    const tableConfig = {
      headers: headers,
      rows: sanitizedRows,
    };

    const tableOptions = {
      prepareHeader: () => doc.fontSize(10).font("Helvetica-Bold"),
      prepareRow: () => doc.fontSize(9).font("Helvetica"),
      // If widths are provided, use them; otherwise, let it auto-layout
      columnSize: widths.length > 0 ? widths : undefined,
    };

    try {
      await doc.table(tableConfig, tableOptions);
    } catch (err) {
      console.error(`Error rendering table "${title}":`, err);
      doc.fontSize(10).fillColor('red').text("[Layout Error: Table too wide or data invalid]");
    }
    doc.moveDown();
  };

  try {
    // 1. Summary: 2 columns
    await safeTable("🔹 Overall Summary", ["Metric", "Count"], summary, [300, 100]);

    // 2. Daily: 2 columns
    await safeTable("📅 Daily Registration Trends", ["Date", "Registrations"], daily, [250, 150]);

    if (doc.y > 500) doc.addPage();

    // 3. Driver Performance: 4 columns (This was crashing)
    // Total width should be around 500 for A4 with 40 margins
    await safeTable(
      "🧑‍✈️ Driver Performance",
      ["Driver", "Total", "Successful", "Rate"],
      drivers,
      [200, 100, 100, 100]
    );

    // 4. Location Analysis: 3 columns (This was crashing)
    await safeTable(
      "📍 Location Analysis (Top 20)",
      ["Location", "Registrations", "Percentage"],
      locations.slice(0, 20),
      [250, 125, 125]
    );

    doc.end();
  } catch (tableError) {
    console.error("Fatal PDF Logic Error:", tableError);
    if (!doc.closed) doc.end();
  }
};
// 1. MASTER REPORT
app.get("/api/export/master-report", verifyToken, async (req, res) => {
  try {
    const { sinceDate, untilDate, days, label } = getDateRange(req);
    await logAudit(req.user, "export_report", { type: "master", days }, req.ip);

    const deliveries = await ordersCol.find({}).toArray();
    const driversData = await driversCol.find({}).toArray();

    const driverMap = {};
    driversData.forEach(d => driverMap[d._id.toString()] = d.name || "Unnamed");

    let totalRegistrations = 0;
    const dailyTrends = {};
    const serviceTypeCounts = { payable: 0, free: 0, unknown: 0 };
    const locationCounts = {};
    const driverSuccess = {};

    deliveries.forEach(d => {
      const tsDate = parseTimestamp(d.timestamp);
      if (tsDate >= sinceDate && tsDate <= untilDate) {
        totalRegistrations++;
        const dateStr = tsDate.toISOString().split('T')[0];
        dailyTrends[dateStr] = (dailyTrends[dateStr] || 0) + 1;

        const sType = (d.delivery_type || "unknown").toLowerCase();
        if (serviceTypeCounts.hasOwnProperty(sType)) serviceTypeCounts[sType]++;
        else serviceTypeCounts.unknown++;

        const loc = d.pickup || "Unknown";
        locationCounts[loc] = (locationCounts[loc] || 0) + 1;

        const dId = d.assigned_driver_id ? d.assigned_driver_id.toString() : null;
        if (dId) {
          if (!driverSuccess[dId]) driverSuccess[dId] = { total: 0, successful: 0 };
          driverSuccess[dId].total++;
          if (d.status === "successful") driverSuccess[dId].successful++;
        }
      }
    });

    // Sanitized Row Preparation
    const summaryRows = [
      ["Total Registrations", String(totalRegistrations)],
      ["Total Drivers", String(driversData.length)],
      ["Unique Locations", String(Object.keys(locationCounts).length)],
      ["Total Payable", String(serviceTypeCounts.payable)],
      ["Total Free", String(serviceTypeCounts.free)]
    ];

    const dailyRows = Object.entries(dailyTrends)
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([date, count]) => [String(date), String(count)]);

    const driverRows = Object.entries(driverSuccess).map(([id, stats]) => {
      const rate = stats.total > 0 ? ((stats.successful / stats.total) * 100).toFixed(1) + "%" : "0.0%";
      return [String(driverMap[id] || "Unknown"), String(stats.total), String(stats.successful), rate];
    });

    const locationRows = Object.entries(locationCounts)
      .sort((a, b) => b[1] - a[1])
      .map(([loc, count]) => {
        const perc = totalRegistrations > 0 ? ((count / totalRegistrations) * 100).toFixed(1) + "%" : "0.0%";
        return [String(loc), String(count), perc];
      });

    await generateMasterRegistrationPDF(res, days, summaryRows, dailyRows, driverRows, locationRows, label);

  } catch (err) {
    console.error("❌ Master PDF Route Error:", err);
    if (!res.headersSent) res.status(500).send("Error generating master report");
  }
});

app.get("/api/export/daily-report", verifyToken, async (req, res) => {
  try {
    const { sinceDate, untilDate, days, label } = getDateRange(req);
    await logAudit(req.user, "export_report", { type: "daily", days }, req.ip);
    const orders = await ordersCol.find({}).toArray();

    // 1. Initialize logic matching your Python 'defaultdict'
    const dailyStats = {};
    let totalMoneyThisPeriod = 0;

    orders.forEach(o => {
      const tsDate = parseTimestamp(o.timestamp);
      if (tsDate >= sinceDate && tsDate <= untilDate) {
        const day = tsDate.toISOString().split('T')[0];
        const status = (o.status || "pending").toLowerCase();
        const price = parseInt(o.price) || 0;

        if (!dailyStats[day]) {
          dailyStats[day] = {
            successful: 0, unsuccessful: 0,
            birr_100: 0, birr_200: 0, birr_300: 0,
            total_price: 0
          };
        }

        if (status === "successful") {
          dailyStats[day].successful += 1;
          dailyStats[day].total_price += price;
          totalMoneyThisPeriod += price;

          if (price === 100) dailyStats[day].birr_100 += 1;
          else if (price === 200) dailyStats[day].birr_200 += 1;
          else if (price === 300) dailyStats[day].birr_300 += 1;
        } else if (status === "unsuccessful") {
          dailyStats[day].unsuccessful += 1;
        }
      }
    });

    // 2. Sort days and prepare table rows
    const sortedDays = Object.keys(dailyStats).sort();
    const rows = sortedDays.map(day => {
      const s = dailyStats[day];
      return [
        day,
        s.successful.toString(),
        s.unsuccessful.toString(),
        s.birr_100.toString(),
        s.birr_200.toString(),
        s.birr_300.toString(),
        (s.successful + s.unsuccessful).toString(),
        `${s.total_price} Br`
      ];
    });

    // 3. Calculate the "TOTAL" row (Python logic: Accurate TOTAL row calculation)
    const totals = sortedDays.reduce((acc, day) => {
      const s = dailyStats[day];
      acc.s += s.successful;
      acc.u += s.unsuccessful;
      acc.b1 += s.birr_100;
      acc.b2 += s.birr_200;
      acc.b3 += s.birr_300;
      acc.tp += s.total_price;
      return acc;
    }, { s: 0, u: 0, b1: 0, b2: 0, b3: 0, tp: 0 });

    rows.push([
      "TOTAL",
      totals.s.toString(),
      totals.u.toString(),
      totals.b1.toString(),
      totals.b2.toString(),
      totals.b3.toString(),
      (totals.s + totals.u).toString(),
      `${totals.tp} Br`
    ]);

    // 4. Define Summary Section matching Python p.drawString
    const summaryData = {
      "Total Money This Period": `${totalMoneyThisPeriod} Br`,
      "Report Range": label,
      "Total Successful": totals.s
    };

    const headers = ["Date", "✔️", "❌", "100 Br", "200 Br", "300 Br", "Total", "Total Price"];

    await generatePDF(
      res,
      "Daily Registrations Report",
      headers,
      rows,
      `Daily_Report_${days}d`,
      summaryData,
      label
    );

  } catch (err) {
    console.error(err);
    res.status(500).send("Daily PDF generation failed");
  }
});


app.get("/api/export/drivers-report", verifyToken, async (req, res) => {
  try {
    const { sinceDate, untilDate, days, label } = getDateRange(req);
    await logAudit(req.user, "export_report", { type: "drivers", days }, req.ip);

    const orders = await ordersCol.find({}).toArray();
    const drivers = await driversCol.find({}).toArray();

    // Map driver IDs to names for quick lookup
    const driverNameMap = {};
    drivers.forEach(d => {
      if (d._id) driverNameMap[d._id.toString()] = d.name || "Unnamed";
    });

    const driverStats = {};
    const dailyBreakdown = {};

    orders.forEach(o => {
      const tsDate = parseTimestamp(o.timestamp);
      const driverId = o.assigned_driver_id ? o.assigned_driver_id.toString() : null;

      // Filter: Within date range AND successful status AND has a driver
      if (tsDate >= sinceDate && tsDate <= untilDate && (o.status || "").toLowerCase() === "successful" && driverId) {
        const price = parseInt(o.price) || 0;
        const dateStr = tsDate.toISOString().split('T')[0];

        if (!driverStats[driverId]) {
          driverStats[driverId] = { count: 0, total_price: 0, birr_100: 0, birr_200: 0, birr_300: 0 };
          dailyBreakdown[driverId] = {};
        }

        driverStats[driverId].count++;
        driverStats[driverId].total_price += price;
        if (price === 100) driverStats[driverId].birr_100++;
        else if (price === 200) driverStats[driverId].birr_200++;
        else if (price === 300) driverStats[driverId].birr_300++;

        dailyBreakdown[driverId][dateStr] = (dailyBreakdown[driverId][dateStr] || 0) + 1;
      }
    });

    // Prepare Summary Table Rows
    const summaryRows = Object.keys(driverStats).map(id => {
      const s = driverStats[id];
      return [
        driverNameMap[id] || "Unknown",
        s.birr_100.toString(),
        s.birr_200.toString(),
        s.birr_300.toString(),
        s.count.toString(),
        `${s.total_price} Br`,
        (s.count / days).toFixed(2)
      ];
    });

    // Calculate Grand Total for Summary Row
    if (summaryRows.length > 0) {
      const grand = Object.values(driverStats).reduce((acc, s) => {
        acc.b1 += s.birr_100; acc.b2 += s.birr_200; acc.b3 += s.birr_300;
        acc.cnt += s.count; acc.tp += s.total_price;
        return acc;
      }, { b1: 0, b2: 0, b3: 0, cnt: 0, tp: 0 });

      summaryRows.push([
        "TOTAL", grand.b1.toString(), grand.b2.toString(), grand.b3.toString(),
        grand.cnt.toString(), `${grand.tp} Br`, (grand.cnt / days).toFixed(2)
      ]);
    }

    // Prepare Daily Breakdown Sections
    const breakdownData = Object.keys(dailyBreakdown).map(id => {
      const dates = Object.entries(dailyBreakdown[id])
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([date, count]) => [date, count.toString()]);

      return { driverName: driverNameMap[id] || "Unknown", rows: dates };
    });

    await generateComplexDriverPDF(res, days, summaryRows, breakdownData, label);

  } catch (err) {
    console.error("❌ Driver Report Error:", err);
    res.status(500).send("Driver PDF failed: " + err.message);
  }
});
app.get("/api/export/customers-report", verifyToken, async (req, res) => {
  try {
    await logAudit(req.user, "export_report", { type: "customers" }, req.ip);
    // 1. Fetch all deliveries
    const deliveries = await ordersCol.find({}).toArray();

    const senderCounts = {};
    const receiverCounts = {};

    // 2. Aggregate counts per phone number
    deliveries.forEach((d) => {
      const sender = d.sender_phone;
      const receiver = d.receiver_phone;

      if (sender) {
        if (!senderCounts[sender]) senderCounts[sender] = { sent: 0, location: d.pickup || "Unknown" };
        senderCounts[sender].sent += 1;
        senderCounts[sender].location = d.pickup || "Unknown";
      }
      if (receiver) {
        if (!receiverCounts[receiver]) receiverCounts[receiver] = { received: 0, location: d.dropoff || "Unknown" };
        receiverCounts[receiver].received += 1;
        receiverCounts[receiver].location = d.dropoff || "Unknown";
      }
    });

    // 3. Merge into a single customer list
    const allCustomersMap = {};

    // Process Senders
    Object.keys(senderCounts).forEach((phone) => {
      const data = senderCounts[phone];
      allCustomersMap[phone] = {
        phone,
        location: data.location,
        sent: data.sent,
        received: 0,
        total: data.sent,
      };
    });

    // Process Receivers (Merge or Add)
    Object.keys(receiverCounts).forEach((phone) => {
      const data = receiverCounts[phone];
      if (allCustomersMap[phone]) {
        allCustomersMap[phone].received = data.received;
        allCustomersMap[phone].total += data.received;
      } else {
        allCustomersMap[phone] = {
          phone,
          location: data.location,
          sent: 0,
          received: data.received,
          total: data.received,
        };
      }
    });

    // 4. Sort by total activity
    const sortedCustomers = Object.values(allCustomersMap).sort((a, b) => b.total - a.total);

    // 5. Prepare Table Data for PDF
    const headers = ["Phone", "Location", "Sent", "Received", "Total"];
    const rows = sortedCustomers.map((user) => [
      user.phone,
      user.location.toString().substring(0, 30), // Limit string length for PDF layout
      user.sent.toString(),
      user.received.toString(),
      user.total.toString(),
    ]);

    // 6. Generate PDF
    const { label: cusLabel } = getDateRange(req);
    await generatePDF(
      res,
      "Most Active Users Report",
      headers,
      rows,
      "most_active_users",
      null,
      cusLabel
    );

  } catch (err) {
    console.error("❌ Error generating user PDF:", err);
    res.status(500).send("Error generating PDF: " + err.message);
  }
});


app.post("/api/notify_driver_app", internalOnly, async (req, res) => {
  try {
    const { delivery_id, driver_id } = req.body;

    if (!delivery_id || !driver_id) {
      return res.status(400).json({ success: false, message: "Missing ID info" });
    }

    // --- 🔍 THE DUAL-CHECK LOGIC ---
    let order;

    // 1. Try finding as a STRING (common in Railway/Node setups)
    order = await ordersCol.findOne({ _id: delivery_id });

    // 2. If not found, try finding as an OBJECTID (native MongoDB format)
    if (!order) {
      try {
        order = await ordersCol.findOne({ _id: new ObjectId(delivery_id) });
      } catch (err) {
        // If delivery_id isn't a valid 24-char hex string, ObjectId() throws error
        console.log("Invalid ObjectId format, skipping check.");
      }
    }

    if (!order) {
      console.log(`❌ Order ${delivery_id} NOT FOUND in any format.`);
      return res.status(404).json({ success: false, message: "Order not found in Database" });
    }

    console.log(`✅ Order Found! Forwarding to Python...`);

    // 3. Forward to Python
    const PYTHON_URL = "https://driverappserver-production.up.railway.app/";
    const response = await axios.post(PYTHON_URL, { delivery_id, driver_id });

    return res.json(response.data);

  } catch (error) {
    console.error("❌ Node Proxy Error:", error.message);
    return res.status(500).json({ success: false, error: error.message });
  }
});
app.get("/api/drivers", verifyToken, async (req, res) => {
  try {
    const drivers = await driversCol.find({}).toArray();
    res.json(drivers);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch drivers" });
  }
});

// 2. ADD NEW DRIVER
app.post("/api/drivers/add", verifyToken, async (req, res) => {
  try {
    const { name, phone, vehicle } = req.body;

    if (!name || !phone) {
      return res.status(400).json({ error: "Name and Phone are required" });
    }

    const newDriver = {
      name,
      phone,
      vehicle: vehicle || "N/A",
      createdAt: new Date()
    };

    const result = await driversCol.insertOne(newDriver);
    await logAudit(req.user, "add_driver", { name, phone, id: result.insertedId }, req.ip);
    res.status(201).json({ message: "Driver added", id: result.insertedId });
  } catch (err) {
    res.status(500).json({ error: "Failed to add driver" });
  }
});

// 3. EDIT (UPDATE) DRIVER
app.put("/api/drivers/edit/:id", verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { name, phone, vehicle } = req.body;

    const result = await driversCol.updateOne(
      { _id: new ObjectId(id) },
      {
        $set: {
          name,
          phone,
          vehicle,
          updatedAt: new Date()
        }
      }
    );

    if (result.matchedCount === 0) {
      return res.status(404).json({ error: "Driver not found" });
    }

    await logAudit(req.user, "edit_driver", { id, name }, req.ip);
    res.json({ message: "Driver updated successfully" });
  } catch (err) {
    res.status(500).json({ error: "Update failed" });
  }
});

// 4. DELETE DRIVER
app.delete("/api/drivers/:id", verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    const result = await driversCol.deleteOne({ _id: new ObjectId(id) });

    if (result.deletedCount === 0) {
      return res.status(404).json({ error: "Driver not found" });
    }

    await logAudit(req.user, "delete_driver", { id }, req.ip);
    res.json({ message: "Driver deleted" });
  } catch (err) {
    res.status(500).json({ error: "Delete failed" });
  }
});

// ✅ NEW: Operator Approval Endpoint
app.post("/api/approve_delivery/:id", verifyToken, async (req, res) => {
  try {
    const _id = await resolveOrderId(req.params.id);
    if (!_id) return res.status(404).json({ error: "Order not found" });

    // Move from 'delivered' (or any status) to 'successful'
    const result = await ordersCol.findOneAndUpdate(
      { _id },
      {
        $set: {
          status: "successful",
          approved_at: new Date() // Track when operator clicked approve
        }
      },
      { returnDocument: "after" }
    );

    if (!result) return res.status(404).json({ error: "Order not found" });

    const updatedOrder = {
      ...result,
      _id: result._id.toString(),
    };

    await logAudit(req.user, "approve_delivery", { order_id: updatedOrder._id }, req.ip);

    // 🔥 Notify Dashboards to move the row to the 'Successful' tab
    io.emit("order_updated", updatedOrder);

    res.json({ success: true, order: updatedOrder });
  } catch (err) {
    console.error("Approval failed:", err);
    res.status(500).json({ error: "Server error during approval" });
  }
});


// 🚀 Consolidate: This redundant endpoint is removed in favor of the protected one at line 353.

/* ---------------- TELEGRAM NOTIFICATION ---------------- */

app.post("/api/send_telegram", verifyToken, async (req, res) => {
  try {
    const {
      order_id, pickup, dropoff,
      sender_phone, receiver_phone, price, driver_name, payment_from, item, quantity
    } = req.body;

    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    const chatId = process.env.TELEGRAM_CHAT_ID;

    if (!botToken || !chatId) {
      return res.status(500).json({ success: false, error: "Telegram credentials missing on server" });
    }

    await logAudit(req.user, "send_telegram", { order_id }, req.ip);

    const message = `

──────────────────
   *Pickup:* ${pickup}
   *Dropoff:* ${dropoff}
   *Sender:* ${sender_phone}
   *Receiver:* ${receiver_phone}
   *Price:* ${price} ETB
   *Assigned Driver:* ${driver_name}
   *payment_from:*${payment_from}
   *item*:${item || "N/A"}
   *quantity:*${quantity || "N/A"}
──────────────────

    `;

    const telegramUrl = `https://api.telegram.org/bot${botToken}/sendMessage`;

    await axios.post(telegramUrl, {
      chat_id: chatId,
      text: message,
      parse_mode: "Markdown",
    });

    console.log(`✈️ Telegram notification sent for Order: ${order_id}`);
    res.json({ success: true, message: "Telegram message sent!" });

  } catch (err) {
    console.error("❌ Telegram API Error:", err.response?.data || err.message);
    res.status(500).json({
      success: false,
      error: "Failed to send message to Telegram"
    });
  }
});

/* ---------------- START ---------------- */
(async () => {
  await initDb();
  server.listen(PORT, () =>
    console.log(`🚀 Server running on port ${PORT}`)
  );
})();





























