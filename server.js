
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
const serviceAccount = require("./firebase-key.json"); // Download from Firebase Console

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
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
const serviceAccount = require("./firebase-key.json"); // Download from Firebase Console

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
});

app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });


const MONGO_URI = process.env.MONGO_URI;
const ORDERS_DB = process.env.ORDERS_DB;
const ORDERS_COL = process.env.ORDERS_COL;
const DRIVERS_DB = process.env.DRIVERS_DB;
const DRIVERS_COL = process.env.DRIVERS_COL;
const PORT = process.env.PORT || 5001;
let ordersCol;
let driversCol;


const AFRO_TOKEN = process.env.AFRO_TOKEN;
const AFRO_SENDER_ID = process.env.AFRO_SENDER_ID;


/* ---------------- HELPERS ---------------- */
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

  console.log("✅ MongoDB connected (orders & drivers)");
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
io.on("connection", async (socket) => {
  console.log("🟢 Client connected:", socket.id);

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
        status: "pending",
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
// ✅ NEW: Receive updates from Python Worker
app.post("/api/status-sync", async (req, res) => {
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
app.post("/api/drivers/register-token", async (req, res) => {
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
app.post("/api/internal/driver-status-sync", async (req, res) => {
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
app.get("/api/drivers", async (_, res) => {
  const drivers = await driversCol.find({}).toArray();
  res.json(drivers);
});

// Deliveries
app.get("/api/deliveries", async (_, res) => {
  const docs = await ordersCol.find({}).sort({ timestamp: -1 }).toArray();
  res.json(docs.map((d) => ({ ...d, _id: d._id.toString() })));
});



app.post("/api/assign_driver/:id", async (req, res) => {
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

    // Prepare update (reset status to pending for driver re-assignment)
    const update = {
      assigned_driver_id: driverObjectId,
      assigned_driver_name: driver.name,
      status: "pending",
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
app.post("/api/update_delivery_status/:id", async (req, res) => {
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
app.post("/api/update_delivery_field/:id", async (req, res) => {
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
app.delete("/api/delete_order/:id", async (req, res) => {
  const _id = safeObjectId(req.params.id);
  if (!_id) return res.status(400).json({ error: "Invalid ID" });

  const order = await ordersCol.findOne({ _id });
  if (!order) return res.status(404).json({ error: "Order not found" });

  await ordersCol.deleteOne({ _id });
  io.emit("order_deleted", { _id: order._id.toString() });
  res.json({ success: true });
});


app.post("/api/create_delivery", async (req, res) => {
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

// API route to notify driver only
app.post("/api/send_driver_sms", async (req, res) => {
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

    const sent = await sendSms(driver.phone, messageDriver);
    if (!sent) throw new Error("AfroMessage failed");

    res.json({ success: true, message: "Driver notified successfully" });
  } catch (err) {
    console.error("❌ Error sending Driver SMS:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// API route to notify customer only
app.post("/api/send_customer_sms", async (req, res) => {
  try {
    const { delivery_id } = req.body;
    if (!delivery_id) return res.status(400).json({ success: false, error: "Missing delivery_id" });

    const delivery = await ordersCol.findOne({ _id: safeObjectId(delivery_id) });
    if (!delivery) return res.status(404).json({ success: false, error: "Order not found" });

    const driver = delivery.assigned_driver_id
      ? await driversCol.findOne({ _id: safeObjectId(delivery.assigned_driver_id) })
      : null;

    const pickup = delivery.pickup || "N/A";
    const dropoff = delivery.dropoff || "N/A";
    const senderPhone = delivery.sender_phone || "N/A";
    const receiverPhone = delivery.receiver_phone || "N/A";
    const item = delivery.item_description || "N/A";
    const price = delivery.price || "N/A";
    const quantity = delivery.quantity || 1;

    const messageCustomer =
      `📦 New Delivery Order / አዲስ ትዕዛዝ\nLocation: ${pickup} to ${dropoff}\nItems: ${item} (${price})\n Quantity: ${quantity}\n Driver: ${driver ? driver.name : "N/A"} - ${driver ? driver.phone : "N/A"} (${driver ? driver.vehicle_plate : "N/A"})\nTolo Delivery`;

    if (senderPhone && senderPhone !== "N/A") await sendSms(senderPhone, messageCustomer);
    if (receiverPhone && receiverPhone !== "N/A") await sendSms(receiverPhone, messageCustomer);

    res.json({ success: true, message: "Customer notified successfully" });
  } catch (err) {
    console.error("❌ Error sending Customer SMS:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});



app.get("/api/analytics/detailed", async (req, res) => {
  try {
    // 1. Get range and handle both 'days' and 'startDate/endDate'
    let sinceDate;
    if (req.query.startDate && req.query.endDate) {
      sinceDate = new Date(req.query.startDate);
    } else {
      const days = parseInt(req.query.days) || 30;
      sinceDate = new Date(Date.now() - (days * 24 * 60 * 60 * 1000));
    }
    const endDate = req.query.endDate ? new Date(req.query.endDate) : new Date();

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
      typeCounts: { payable: 0, free: 0 },
      driverPerformance: {},
      totalUsers: 0,
      totalMoney: 0,
      birrCounts: { 100: 0, 150: 0, 200: 0, 250: 0, 300: 0, 350: 0, 400: 0, 450: 0 },
      customerStats: []
    };

    const senderCounts = {};
    const receiverCounts = {};
    const uniqueSenders = new Set();

    deliveries.forEach((d) => {
      // Resolve timestamp from whichever field is available
      let tsRaw = d.timestamp || d.createdAt;

      // Handle { $date: "..." } objects (shouldn't normally arrive from driver, but just in case)
      if (tsRaw && typeof tsRaw === 'object' && tsRaw.$date) tsRaw = tsRaw.$date;

      let ts;
      if (tsRaw instanceof Date) {
        ts = tsRaw;
      } else if (typeof tsRaw === 'string') {
        // "2026-03-21 12:55:16" format — treat as UTC (matches how createdAt is stored)
        const normalized = tsRaw.replace(' ', 'T');
        ts = new Date(normalized.includes('Z') || normalized.includes('+') ? normalized : normalized + 'Z');
      } else {
        return; // skip if no valid timestamp
      }

      if (!(ts instanceof Date) || isNaN(ts.getTime())) return;

      // --- Time Range Filter ---
      if (ts < sinceDate || ts > endDate) return;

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
        if (stats.birrCounts.hasOwnProperty(price)) stats.birrCounts[price]++;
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

const parseTimestamp = (ts) => {
  if (!ts) return new Date(0);
  // Handle { $date: "..." } wrapper
  if (typeof ts === 'object' && ts.$date) return new Date(ts.$date);
  if (ts instanceof Date) return ts;
  if (typeof ts === 'string') {
    // Normalize "YYYY-MM-DD HH:MM:SS" -> "YYYY-MM-DDTHH:MM:SSZ" (treat as UTC)
    const normalized = ts.replace(' ', 'T');
    return new Date(normalized.includes('Z') || normalized.includes('+') ? normalized : normalized + 'Z');
  }
  return new Date(ts);
};

const generatePDF = async (res, title, headers, rows, fileName, summaryData = null) => {
  const doc = new PDFDocument({ margin: 30, size: 'A4' });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename=${fileName}.pdf`);
  doc.pipe(res);

  doc.fontSize(16).font('Helvetica-Bold').text(title);
  doc.moveDown(0.5);

  if (summaryData) {
    doc.fontSize(11).font('Helvetica-Bold');
    Object.entries(summaryData).forEach(([label, value]) => {
      doc.text(`${label}: ${value}`);
    });
    doc.moveDown();
  }

  // Define dynamic column sizes based on number of headers
  // For 8 columns (Daily Report), we use narrower widths
  const columnCount = headers.length;
  const colWidth = columnCount > 6 ? 65 : 90;

  await doc.table({
    headers: headers,
    rows: rows
  }, {
    prepareHeader: () => doc.fontSize(8).font("Helvetica-Bold"),
    prepareRow: (row, i) => {
      // Bold the TOTAL row at the bottom
      const isTotal = row[0] === "TOTAL";
      doc.fontSize(8).font(isTotal ? "Helvetica-Bold" : "Helvetica");
    },
    padding: 3
  });

  doc.end();
};

const generateComplexDriverPDF = async (res, days, summaryRows, breakdownData) => {
  const doc = new PDFDocument({ margin: 40, size: 'A4' });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename=driver_report.pdf`);
  doc.pipe(res);

  // Section 1: Summary Title
  doc.fontSize(16).font('Helvetica-Bold').text(`Successful Deliveries Report (Last ${days} Days)`);
  doc.moveDown();

  // Summary Table
  await doc.table({
    headers: ["Driver", "100", "150", "200", "250", "300", "350", "400", "450", "Total", "Price", "Avg"],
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
const generateMasterRegistrationPDF = async (res, days, summary, daily, drivers, locations) => {
  const PDFDocument = require("pdfkit-table");
  const doc = new PDFDocument({ margin: 40, size: 'A4' });

  doc.on('error', err => {
    console.error("PDF stream error:", err);
  });

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename=Master_Report.pdf`);
  doc.pipe(res);

  doc.fontSize(18).font('Helvetica-Bold').text(`📋 Registration Analytics Report (Last ${days} Days)`, { align: 'center' });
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
app.get("/api/export/master-report", async (req, res) => {
  try {
    let sinceDate, endDate;
    if (req.query.startDate && req.query.endDate) {
      sinceDate = new Date(req.query.startDate);
      endDate = new Date(req.query.endDate);
    } else {
      const days = parseInt(req.query.days) || 30;
      sinceDate = getFilterDate(days);
      endDate = new Date();
    }

    const deliveries = await ordersCol.find({}).toArray();
    const driversData = await driversCol.find({}).toArray();

    const driverMap = {};
    driversData.forEach(d => driverMap[d._id.toString()] = d.name || "Unnamed");

    let totalRegistrations = 0;
    const dailyTrends = {};
    const serviceTypeCounts = { payable: 0, free: 0, unknown: 0 };
    const locationCounts = {};
    const driverSuccess = {};

    const birrCounts = { 100: 0, 150: 0, 200: 0, 250: 0, 300: 0, 350: 0, 400: 0, 450: 0 };

    deliveries.forEach(d => {
      const tsDate = parseTimestamp(d.timestamp);
      if (tsDate >= sinceDate && tsDate <= endDate) {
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

        // Add Birr Counts logic
        if (d.status === "successful") {
          const price = parseInt(d.price);
          if (birrCounts.hasOwnProperty(price)) birrCounts[price]++;
        }
      }
    });

    // Sanitized Row Preparation
    const summaryRows = [
      ["Total Registrations", String(totalRegistrations)],
      ["Total Drivers", String(driversData.length)],
      ["Unique Locations", String(Object.keys(locationCounts).length)],
      ["Total Payable", String(serviceTypeCounts.payable)],
      ["Total Free", String(serviceTypeCounts.free)],
      ["Total 100 Br", String(birrCounts[100])],
      ["Total 150 Br", String(birrCounts[150])],
      ["Total 200 Br", String(birrCounts[200])],
      ["Total 250 Br", String(birrCounts[250])],
      ["Total 300 Br", String(birrCounts[300])],
      ["Total 350 Br", String(birrCounts[350])],
      ["Total 400 Br", String(birrCounts[400])],
      ["Total 450 Br", String(birrCounts[450])]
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

    await generateMasterRegistrationPDF(res, days, summaryRows, dailyRows, driverRows, locationRows);

  } catch (err) {
    console.error("❌ Master PDF Route Error:", err);
    if (!res.headersSent) res.status(500).send("Error generating master report");
  }
});

app.get("/api/export/daily-report", async (req, res) => {
  try {
    let sinceDate, endDate, displayRange;
    if (req.query.startDate && req.query.endDate) {
      sinceDate = new Date(req.query.startDate);
      endDate = new Date(req.query.endDate);
      displayRange = `${sinceDate.toLocaleDateString()} - ${endDate.toLocaleDateString()}`;
    } else {
      const days = parseInt(req.query.days) || 30;
      sinceDate = getFilterDate(days);
      endDate = new Date();
      displayRange = `Last ${days} Days`;
    }
    const orders = await ordersCol.find({}).toArray();

    // 1. Initialize logic matching your Python 'defaultdict'
    const dailyStats = {};
    let totalMoneyThisPeriod = 0;

    orders.forEach(o => {
      const tsDate = parseTimestamp(o.timestamp);
      if (tsDate >= sinceDate && tsDate <= endDate) {
        const day = tsDate.toISOString().split('T')[0];
        const status = (o.status || "pending").toLowerCase();
        const price = parseInt(o.price) || 0;

        if (!dailyStats[day]) {
          dailyStats[day] = {
            successful: 0, unsuccessful: 0,
            birr_100: 0, birr_150: 0, birr_200: 0, birr_250: 0, birr_300: 0, birr_350: 0, birr_400: 0, birr_450: 0,
            total_price: 0
          };
        }

        if (status === "successful") {
          dailyStats[day].successful += 1;
          dailyStats[day].total_price += price;
          totalMoneyThisPeriod += price;

          if (dailyStats[day].hasOwnProperty(`birr_${price}`)) {
            dailyStats[day][`birr_${price}`] += 1;
          }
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
        s.birr_150.toString(),
        s.birr_200.toString(),
        s.birr_250.toString(),
        s.birr_300.toString(),
        s.birr_350.toString(),
        s.birr_400.toString(),
        s.birr_450.toString(),
        (s.successful + s.unsuccessful).toString(),
        `${s.total_price} Br`
      ];
    });

    // 3. Calculate the "TOTAL" row (Python logic: Accurate TOTAL row calculation)
    const totals = sortedDays.reduce((acc, day) => {
      const s = dailyStats[day];
      acc.s += s.successful;
      acc.u += s.unsuccessful;
      acc.b1 += s.birr_100; acc.b15 += s.birr_150;
      acc.b2 += s.birr_200; acc.b25 += s.birr_250;
      acc.b3 += s.birr_300; acc.b35 += s.birr_350;
      acc.b4 += s.birr_400; acc.b45 += s.birr_450;
      acc.tp += s.total_price;
      return acc;
    }, { s: 0, u: 0, b1: 0, b15: 0, b2: 0, b25: 0, b3: 0, b35: 0, b4: 0, b45: 0, tp: 0 });

    rows.push([
      "TOTAL",
      totals.s.toString(),
      totals.u.toString(),
      totals.b1.toString(),
      totals.b15.toString(),
      totals.b2.toString(),
      totals.b25.toString(),
      totals.b3.toString(),
      totals.b35.toString(),
      totals.b4.toString(),
      totals.b45.toString(),
      (totals.s + totals.u).toString(),
      `${totals.tp} Br`
    ]);

    // 4. Define Summary Section matching Python p.drawString
    const summaryData = {
      "Total Money This Period": `${totalMoneyThisPeriod} Br`,
      "Report Range": displayRange,
      "Total Successful": totals.s
    };

    const headers = ["Date", "✔️", "❌", "100", "150", "200", "250", "300", "350", "400", "450", "Total", "Price"];

    await generatePDF(
      res,
      "Daily Registrations Report",
      headers,
      rows,
      `Daily_Report_${req.query.days || 30}d`,
      summaryData
    );

  } catch (err) {
    console.error(err);
    res.status(500).send("Daily PDF generation failed");
  }
});


app.get("/api/export/drivers-report", async (req, res) => {
  try {
    let sinceDate, endDate;
    if (req.query.startDate && req.query.endDate) {
      sinceDate = new Date(req.query.startDate);
      endDate = new Date(req.query.endDate);
    } else {
      const days = parseInt(req.query.days) || 30;
      sinceDate = getFilterDate(days);
      endDate = new Date();
    }

    // ✅ FIX: Use driversCol (already defined at top of file) instead of db.collection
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
      if (tsDate >= sinceDate && tsDate <= endDate && (o.status || "").toLowerCase() === "successful" && driverId) {
        const price = parseInt(o.price) || 0;
        const dateStr = tsDate.toISOString().split('T')[0];

        if (!driverStats[driverId]) {
          driverStats[driverId] = {
            count: 0, total_price: 0,
            birr_100: 0, birr_150: 0, birr_200: 0, birr_250: 0, birr_300: 0, birr_350: 0, birr_400: 0, birr_450: 0
          };
          dailyBreakdown[driverId] = {};
        }

        driverStats[driverId].count++;
        driverStats[driverId].total_price += price;
        if (driverStats[driverId].hasOwnProperty(`birr_${price}`)) {
          driverStats[driverId][`birr_${price}`]++;
        }

        dailyBreakdown[driverId][dateStr] = (dailyBreakdown[driverId][dateStr] || 0) + 1;
      }
    });

    // Prepare Summary Table Rows
    const summaryRows = Object.keys(driverStats).map(id => {
      const s = driverStats[id];
      return [
        driverNameMap[id] || "Unknown",
        s.birr_100.toString(), s.birr_150.toString(),
        s.birr_200.toString(), s.birr_250.toString(),
        s.birr_300.toString(), s.birr_350.toString(),
        s.birr_400.toString(), s.birr_450.toString(),
        s.count.toString(),
        `${s.total_price} Br`,
        (s.count / (parseInt(req.query.days) || 30)).toFixed(2)
      ];
    });

    // Calculate Grand Total for Summary Row
    if (summaryRows.length > 0) {
      const grand = Object.values(driverStats).reduce((acc, s) => {
        acc.b1 += s.birr_100; acc.b15 += s.birr_150;
        acc.b2 += s.birr_200; acc.b25 += s.birr_250;
        acc.b3 += s.birr_300; acc.b35 += s.birr_350;
        acc.b4 += s.birr_400; acc.b45 += s.birr_450;
        acc.cnt += s.count; acc.tp += s.total_price;
        return acc;
      }, { b1: 0, b15: 0, b2: 0, b25: 0, b3: 0, b35: 0, b4: 0, b45: 0, cnt: 0, tp: 0 });

      summaryRows.push([
        "TOTAL",
        grand.b1.toString(), grand.b15.toString(),
        grand.b2.toString(), grand.b25.toString(),
        grand.b3.toString(), grand.b35.toString(),
        grand.b4.toString(), grand.b45.toString(),
        grand.cnt.toString(), `${grand.tp} Br`,
        (grand.cnt / (parseInt(req.query.days) || 30)).toFixed(2)
      ]);
    }

    // Prepare Daily Breakdown Sections
    const breakdownData = Object.keys(dailyBreakdown).map(id => {
      const dates = Object.entries(dailyBreakdown[id])
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([date, count]) => [date, count.toString()]);

      return { driverName: driverNameMap[id] || "Unknown", rows: dates };
    });

    const daysVal = parseInt(req.query.days) || 30;
    await generateComplexDriverPDF(res, daysVal, summaryRows, breakdownData);

  } catch (err) {
    console.error("❌ Driver Report Error:", err);
    res.status(500).send("Driver PDF failed: " + err.message);
  }
});
app.get("/api/export/customers-report", async (req, res) => {
  try {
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
    await generatePDF(
      res,
      "Most Active Users Report",
      headers,
      rows,
      "most_active_users"
    );

  } catch (err) {
    console.error("❌ Error generating user PDF:", err);
    res.status(500).send("Error generating PDF: " + err.message);
  }
});


app.post("/api/notify_driver_app", async (req, res) => {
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
app.get("/api/drivers", async (req, res) => {
  try {
    // Assuming 'driversCol' is your MongoDB collection variable
    const drivers = await driversCol.find({}).toArray();
    res.json(drivers);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch drivers" });
  }
});

// 2. ADD NEW DRIVER
app.post("/api/drivers/add", async (req, res) => {
  try {
    const { name, phone, vehicle_plate, driver_type } = req.body;

    if (!name || !phone) {
      return res.status(400).json({ error: "Name and Phone are required" });
    }

    const newDriver = {
      name,
      phone,
      vehicle_plate: vehicle_plate || "N/A",
      driver_type: driver_type || "official",
      createdAt: new Date()
    };

    const result = await driversCol.insertOne(newDriver);
    res.status(201).json({ message: "Driver added", id: result.insertedId });
  } catch (err) {
    res.status(500).json({ error: "Failed to add driver" });
  }
});

// 3. EDIT (UPDATE) DRIVER
app.put("/api/drivers/edit/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const { name, phone, vehicle_plate, driver_type } = req.body;

    const result = await driversCol.updateOne(
      { _id: new ObjectId(id) },
      {
        $set: {
          name,
          phone,
          vehicle_plate,
          driver_type,
          updatedAt: new Date()
        }
      }
    );

    if (result.matchedCount === 0) {
      return res.status(404).json({ error: "Driver not found" });
    }

    res.json({ message: "Driver updated successfully" });
  } catch (err) {
    res.status(500).json({ error: "Update failed" });
  }
});

// 4. DELETE DRIVER
app.delete("/api/drivers/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const result = await driversCol.deleteOne({ _id: new ObjectId(id) });

    if (result.deletedCount === 0) {
      return res.status(404).json({ error: "Driver not found" });
    }

    res.json({ message: "Driver deleted" });
  } catch (err) {
    res.status(500).json({ error: "Delete failed" });
  }
});

// ✅ NEW: Operator Approval Endpoint
app.post("/api/approve_delivery/:id", async (req, res) => {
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

    // 🔥 Notify Dashboards to move the row to the 'Successful' tab
    io.emit("order_updated", updatedOrder);

    res.json({ success: true, order: updatedOrder });
  } catch (err) {
    console.error("Approval failed:", err);
    res.status(500).json({ error: "Server error during approval" });
  }
});


app.post("/api/status-sync", (req, res) => {
  const { order_id, status, completed_at } = req.body;

  // This is what pushes the update to your React Dashboard instantly
  io.emit("order_status_updated", {
    order_id,
    status,
    completed_at
  });

  res.status(200).send("Synced");
});

/* ---------------- TELEGRAM NOTIFICATION ---------------- */

app.post("/api/send_telegram", async (req, res) => {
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
























});

app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });


const MONGO_URI = process.env.MONGO_URI;
const ORDERS_DB = process.env.ORDERS_DB;
const ORDERS_COL = process.env.ORDERS_COL;
const DRIVERS_DB = process.env.DRIVERS_DB;
const DRIVERS_COL = process.env.DRIVERS_COL;
const PORT = process.env.PORT || 5001;
let ordersCol;
let driversCol;


const AFRO_TOKEN = process.env.AFRO_TOKEN;
const AFRO_SENDER_ID = process.env.AFRO_SENDER_ID;


/* ---------------- HELPERS ---------------- */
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

  console.log("✅ MongoDB connected (orders & drivers)");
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
io.on("connection", async (socket) => {
  console.log("🟢 Client connected:", socket.id);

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
        status: "pending",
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
// ✅ NEW: Receive updates from Python Worker
app.post("/api/status-sync", async (req, res) => {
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
app.post("/api/drivers/register-token", async (req, res) => {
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
app.post("/api/internal/driver-status-sync", async (req, res) => {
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
app.get("/api/drivers", async (_, res) => {
  const drivers = await driversCol.find({}).toArray();
  res.json(drivers);
});

// Deliveries
app.get("/api/deliveries", async (_, res) => {
  const docs = await ordersCol.find({}).sort({ timestamp: -1 }).toArray();
  res.json(docs.map((d) => ({ ...d, _id: d._id.toString() })));
});



app.post("/api/assign_driver/:id", async (req, res) => {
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

    // Prepare update (reset status to pending for driver re-assignment)
    const update = {
      assigned_driver_id: driverObjectId,
      assigned_driver_name: driver.name,
      status: "pending",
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
app.post("/api/update_delivery_status/:id", async (req, res) => {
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
app.post("/api/update_delivery_field/:id", async (req, res) => {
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
app.delete("/api/delete_order/:id", async (req, res) => {
  const _id = safeObjectId(req.params.id);
  if (!_id) return res.status(400).json({ error: "Invalid ID" });

  const order = await ordersCol.findOne({ _id });
  if (!order) return res.status(404).json({ error: "Order not found" });

  await ordersCol.deleteOne({ _id });
  io.emit("order_deleted", { _id: order._id.toString() });
  res.json({ success: true });
});


app.post("/api/create_delivery", async (req, res) => {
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

// API route to notify driver only
app.post("/api/send_driver_sms", async (req, res) => {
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

    const sent = await sendSms(driver.phone, messageDriver);
    if (!sent) throw new Error("AfroMessage failed");

    res.json({ success: true, message: "Driver notified successfully" });
  } catch (err) {
    console.error("❌ Error sending Driver SMS:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// API route to notify customer only
app.post("/api/send_customer_sms", async (req, res) => {
  try {
    const { delivery_id } = req.body;
    if (!delivery_id) return res.status(400).json({ success: false, error: "Missing delivery_id" });

    const delivery = await ordersCol.findOne({ _id: safeObjectId(delivery_id) });
    if (!delivery) return res.status(404).json({ success: false, error: "Order not found" });

    const driver = delivery.assigned_driver_id
      ? await driversCol.findOne({ _id: safeObjectId(delivery.assigned_driver_id) })
      : null;

    const pickup = delivery.pickup || "N/A";
    const dropoff = delivery.dropoff || "N/A";
    const senderPhone = delivery.sender_phone || "N/A";
    const receiverPhone = delivery.receiver_phone || "N/A";
    const item = delivery.item_description || "N/A";
    const price = delivery.price || "N/A";
    const quantity = delivery.quantity || 1;

    const messageCustomer =
      `📦 New Delivery Order / አዲስ ትዕዛዝ\nLocation: ${pickup} to ${dropoff}\nItems: ${item} (${price})\n Quantity: ${quantity}\n Driver: ${driver ? driver.name : "N/A"} - ${driver ? driver.phone : "N/A"} (${driver ? driver.vehicle_plate : "N/A"})\nTolo Delivery`;

    if (senderPhone && senderPhone !== "N/A") await sendSms(senderPhone, messageCustomer);
    if (receiverPhone && receiverPhone !== "N/A") await sendSms(receiverPhone, messageCustomer);

    res.json({ success: true, message: "Customer notified successfully" });
  } catch (err) {
    console.error("❌ Error sending Customer SMS:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});



app.get("/api/analytics/detailed", async (req, res) => {
  try {
    // 1. Get range and handle both 'days' and 'startDate/endDate'
    let sinceDate;
    if (req.query.startDate && req.query.endDate) {
      sinceDate = new Date(req.query.startDate);
    } else {
      const days = parseInt(req.query.days) || 30;
      sinceDate = new Date(Date.now() - (days * 24 * 60 * 60 * 1000));
    }
    const endDate = req.query.endDate ? new Date(req.query.endDate) : new Date();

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
      typeCounts: { payable: 0, free: 0 },
      driverPerformance: {},
      totalUsers: 0,
      totalMoney: 0,
      birrCounts: { 100: 0, 150: 0, 200: 0, 250: 0, 300: 0, 350: 0, 400: 0, 450: 0 },
      customerStats: []
    };

    const senderCounts = {};
    const receiverCounts = {};
    const uniqueSenders = new Set();

    deliveries.forEach((d) => {
      // Use createdAt (a real Date object) for reliable filtering.
      // Fall back to parsing the timestamp string if createdAt is missing.
      let ts = d.createdAt ? new Date(d.createdAt) : null;
      if (!ts || isNaN(ts)) {
        // fallback: parse timestamp string treating it as UTC (same convention as createdAt)
        const raw = d.timestamp;
        if (typeof raw === 'string') {
          ts = new Date(raw.replace(' ', 'T') + 'Z');
        }
      }
      if (!(ts instanceof Date) || isNaN(ts)) return;

      // --- Time Range Filter ---
      if (ts < sinceDate || ts > endDate) return;

      const status = (d.status || "pending").toLowerCase();
      const price = parseInt(d.price) || 0;
      const dType = (d.delivery_type || "payable").toLowerCase();

      // 1. Daily Volume — extract date from createdAt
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
        if (stats.birrCounts.hasOwnProperty(price)) stats.birrCounts[price]++;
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

const parseTimestamp = (ts) => {
  if (!ts) return new Date(0);
  if (ts instanceof Date) return ts;
  // If it's a MongoDB date object { $date: '...' }, unwrap it
  if (typeof ts === 'object' && ts.$date) return new Date(ts.$date);
  if (typeof ts === 'string') {
    // Treat the string as UTC (EAT local time stored with Z convention)
    // e.g. "2026-03-21 11:45:03" → "2026-03-21T11:45:03Z"
    return new Date(ts.replace(' ', 'T') + 'Z');
  }
  return new Date(ts);
};

const generatePDF = async (res, title, headers, rows, fileName, summaryData = null) => {
  const doc = new PDFDocument({ margin: 30, size: 'A4' });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename=${fileName}.pdf`);
  doc.pipe(res);

  doc.fontSize(16).font('Helvetica-Bold').text(title);
  doc.moveDown(0.5);

  if (summaryData) {
    doc.fontSize(11).font('Helvetica-Bold');
    Object.entries(summaryData).forEach(([label, value]) => {
      doc.text(`${label}: ${value}`);
    });
    doc.moveDown();
  }

  // Define dynamic column sizes based on number of headers
  // For 8 columns (Daily Report), we use narrower widths
  const columnCount = headers.length;
  const colWidth = columnCount > 6 ? 65 : 90;

  await doc.table({
    headers: headers,
    rows: rows
  }, {
    prepareHeader: () => doc.fontSize(8).font("Helvetica-Bold"),
    prepareRow: (row, i) => {
      // Bold the TOTAL row at the bottom
      const isTotal = row[0] === "TOTAL";
      doc.fontSize(8).font(isTotal ? "Helvetica-Bold" : "Helvetica");
    },
    padding: 3
  });

  doc.end();
};

const generateComplexDriverPDF = async (res, days, summaryRows, breakdownData) => {
  const doc = new PDFDocument({ margin: 40, size: 'A4' });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename=driver_report.pdf`);
  doc.pipe(res);

  // Section 1: Summary Title
  doc.fontSize(16).font('Helvetica-Bold').text(`Successful Deliveries Report (Last ${days} Days)`);
  doc.moveDown();

  // Summary Table
  await doc.table({
    headers: ["Driver", "100", "150", "200", "250", "300", "350", "400", "450", "Total", "Price", "Avg"],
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
const generateMasterRegistrationPDF = async (res, days, summary, daily, drivers, locations) => {
  const PDFDocument = require("pdfkit-table");
  const doc = new PDFDocument({ margin: 40, size: 'A4' });

  doc.on('error', err => {
    console.error("PDF stream error:", err);
  });

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename=Master_Report.pdf`);
  doc.pipe(res);

  doc.fontSize(18).font('Helvetica-Bold').text(`📋 Registration Analytics Report (Last ${days} Days)`, { align: 'center' });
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
app.get("/api/export/master-report", async (req, res) => {
  try {
    let sinceDate, endDate;
    if (req.query.startDate && req.query.endDate) {
      sinceDate = new Date(req.query.startDate);
      endDate = new Date(req.query.endDate);
    } else {
      const days = parseInt(req.query.days) || 30;
      sinceDate = getFilterDate(days);
      endDate = new Date();
    }

    const deliveries = await ordersCol.find({}).toArray();
    const driversData = await driversCol.find({}).toArray();

    const driverMap = {};
    driversData.forEach(d => driverMap[d._id.toString()] = d.name || "Unnamed");

    let totalRegistrations = 0;
    const dailyTrends = {};
    const serviceTypeCounts = { payable: 0, free: 0, unknown: 0 };
    const locationCounts = {};
    const driverSuccess = {};

    const birrCounts = { 100: 0, 150: 0, 200: 0, 250: 0, 300: 0, 350: 0, 400: 0, 450: 0 };

    deliveries.forEach(d => {
      const tsDate = parseTimestamp(d.createdAt ?? d.timestamp);
      if (tsDate >= sinceDate && tsDate <= endDate) {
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

        // Add Birr Counts logic
        if (d.status === "successful") {
          const price = parseInt(d.price);
          if (birrCounts.hasOwnProperty(price)) birrCounts[price]++;
        }
      }
    });

    // Sanitized Row Preparation
    const summaryRows = [
      ["Total Registrations", String(totalRegistrations)],
      ["Total Drivers", String(driversData.length)],
      ["Unique Locations", String(Object.keys(locationCounts).length)],
      ["Total Payable", String(serviceTypeCounts.payable)],
      ["Total Free", String(serviceTypeCounts.free)],
      ["Total 100 Br", String(birrCounts[100])],
      ["Total 150 Br", String(birrCounts[150])],
      ["Total 200 Br", String(birrCounts[200])],
      ["Total 250 Br", String(birrCounts[250])],
      ["Total 300 Br", String(birrCounts[300])],
      ["Total 350 Br", String(birrCounts[350])],
      ["Total 400 Br", String(birrCounts[400])],
      ["Total 450 Br", String(birrCounts[450])]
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

    await generateMasterRegistrationPDF(res, days, summaryRows, dailyRows, driverRows, locationRows);

  } catch (err) {
    console.error("❌ Master PDF Route Error:", err);
    if (!res.headersSent) res.status(500).send("Error generating master report");
  }
});

app.get("/api/export/daily-report", async (req, res) => {
  try {
    let sinceDate, endDate, displayRange;
    if (req.query.startDate && req.query.endDate) {
      sinceDate = new Date(req.query.startDate);
      endDate = new Date(req.query.endDate);
      displayRange = `${sinceDate.toLocaleDateString()} - ${endDate.toLocaleDateString()}`;
    } else {
      const days = parseInt(req.query.days) || 30;
      sinceDate = getFilterDate(days);
      endDate = new Date();
      displayRange = `Last ${days} Days`;
    }
    const orders = await ordersCol.find({}).toArray();

    // 1. Initialize logic matching your Python 'defaultdict'
    const dailyStats = {};
    let totalMoneyThisPeriod = 0;

    orders.forEach(o => {
      const tsDate = parseTimestamp(o.createdAt ?? o.timestamp);
      if (tsDate >= sinceDate && tsDate <= endDate) {
        const day = tsDate.toISOString().split('T')[0];
        const status = (o.status || "pending").toLowerCase();
        const price = parseInt(o.price) || 0;

        if (!dailyStats[day]) {
          dailyStats[day] = {
            successful: 0, unsuccessful: 0,
            birr_100: 0, birr_150: 0, birr_200: 0, birr_250: 0, birr_300: 0, birr_350: 0, birr_400: 0, birr_450: 0,
            total_price: 0
          };
        }

        if (status === "successful") {
          dailyStats[day].successful += 1;
          dailyStats[day].total_price += price;
          totalMoneyThisPeriod += price;

          if (dailyStats[day].hasOwnProperty(`birr_${price}`)) {
            dailyStats[day][`birr_${price}`] += 1;
          }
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
        s.birr_150.toString(),
        s.birr_200.toString(),
        s.birr_250.toString(),
        s.birr_300.toString(),
        s.birr_350.toString(),
        s.birr_400.toString(),
        s.birr_450.toString(),
        (s.successful + s.unsuccessful).toString(),
        `${s.total_price} Br`
      ];
    });

    // 3. Calculate the "TOTAL" row (Python logic: Accurate TOTAL row calculation)
    const totals = sortedDays.reduce((acc, day) => {
      const s = dailyStats[day];
      acc.s += s.successful;
      acc.u += s.unsuccessful;
      acc.b1 += s.birr_100; acc.b15 += s.birr_150;
      acc.b2 += s.birr_200; acc.b25 += s.birr_250;
      acc.b3 += s.birr_300; acc.b35 += s.birr_350;
      acc.b4 += s.birr_400; acc.b45 += s.birr_450;
      acc.tp += s.total_price;
      return acc;
    }, { s: 0, u: 0, b1: 0, b15: 0, b2: 0, b25: 0, b3: 0, b35: 0, b4: 0, b45: 0, tp: 0 });

    rows.push([
      "TOTAL",
      totals.s.toString(),
      totals.u.toString(),
      totals.b1.toString(),
      totals.b15.toString(),
      totals.b2.toString(),
      totals.b25.toString(),
      totals.b3.toString(),
      totals.b35.toString(),
      totals.b4.toString(),
      totals.b45.toString(),
      (totals.s + totals.u).toString(),
      `${totals.tp} Br`
    ]);

    // 4. Define Summary Section matching Python p.drawString
    const summaryData = {
      "Total Money This Period": `${totalMoneyThisPeriod} Br`,
      "Report Range": displayRange,
      "Total Successful": totals.s
    };

    const headers = ["Date", "✔️", "❌", "100", "150", "200", "250", "300", "350", "400", "450", "Total", "Price"];

    await generatePDF(
      res,
      "Daily Registrations Report",
      headers,
      rows,
      `Daily_Report_${req.query.days || 30}d`,
      summaryData
    );

  } catch (err) {
    console.error(err);
    res.status(500).send("Daily PDF generation failed");
  }
});


app.get("/api/export/drivers-report", async (req, res) => {
  try {
    let sinceDate, endDate;
    if (req.query.startDate && req.query.endDate) {
      sinceDate = new Date(req.query.startDate);
      endDate = new Date(req.query.endDate);
    } else {
      const days = parseInt(req.query.days) || 30;
      sinceDate = getFilterDate(days);
      endDate = new Date();
    }

    // ✅ FIX: Use driversCol (already defined at top of file) instead of db.collection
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
      const tsDate = parseTimestamp(o.createdAt ?? o.timestamp);
      const driverId = o.assigned_driver_id ? o.assigned_driver_id.toString() : null;

      // Filter: Within date range AND successful status AND has a driver
      if (tsDate >= sinceDate && tsDate <= endDate && (o.status || "").toLowerCase() === "successful" && driverId) {
        const price = parseInt(o.price) || 0;
        const dateStr = tsDate.toISOString().split('T')[0];

        if (!driverStats[driverId]) {
          driverStats[driverId] = {
            count: 0, total_price: 0,
            birr_100: 0, birr_150: 0, birr_200: 0, birr_250: 0, birr_300: 0, birr_350: 0, birr_400: 0, birr_450: 0
          };
          dailyBreakdown[driverId] = {};
        }

        driverStats[driverId].count++;
        driverStats[driverId].total_price += price;
        if (driverStats[driverId].hasOwnProperty(`birr_${price}`)) {
          driverStats[driverId][`birr_${price}`]++;
        }

        dailyBreakdown[driverId][dateStr] = (dailyBreakdown[driverId][dateStr] || 0) + 1;
      }
    });

    // Prepare Summary Table Rows
    const summaryRows = Object.keys(driverStats).map(id => {
      const s = driverStats[id];
      return [
        driverNameMap[id] || "Unknown",
        s.birr_100.toString(), s.birr_150.toString(),
        s.birr_200.toString(), s.birr_250.toString(),
        s.birr_300.toString(), s.birr_350.toString(),
        s.birr_400.toString(), s.birr_450.toString(),
        s.count.toString(),
        `${s.total_price} Br`,
        (s.count / (parseInt(req.query.days) || 30)).toFixed(2)
      ];
    });

    // Calculate Grand Total for Summary Row
    if (summaryRows.length > 0) {
      const grand = Object.values(driverStats).reduce((acc, s) => {
        acc.b1 += s.birr_100; acc.b15 += s.birr_150;
        acc.b2 += s.birr_200; acc.b25 += s.birr_250;
        acc.b3 += s.birr_300; acc.b35 += s.birr_350;
        acc.b4 += s.birr_400; acc.b45 += s.birr_450;
        acc.cnt += s.count; acc.tp += s.total_price;
        return acc;
      }, { b1: 0, b15: 0, b2: 0, b25: 0, b3: 0, b35: 0, b4: 0, b45: 0, cnt: 0, tp: 0 });

      summaryRows.push([
        "TOTAL",
        grand.b1.toString(), grand.b15.toString(),
        grand.b2.toString(), grand.b25.toString(),
        grand.b3.toString(), grand.b35.toString(),
        grand.b4.toString(), grand.b45.toString(),
        grand.cnt.toString(), `${grand.tp} Br`,
        (grand.cnt / (parseInt(req.query.days) || 30)).toFixed(2)
      ]);
    }

    // Prepare Daily Breakdown Sections
    const breakdownData = Object.keys(dailyBreakdown).map(id => {
      const dates = Object.entries(dailyBreakdown[id])
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([date, count]) => [date, count.toString()]);

      return { driverName: driverNameMap[id] || "Unknown", rows: dates };
    });

    const daysVal = parseInt(req.query.days) || 30;
    await generateComplexDriverPDF(res, daysVal, summaryRows, breakdownData);

  } catch (err) {
    console.error("❌ Driver Report Error:", err);
    res.status(500).send("Driver PDF failed: " + err.message);
  }
});
app.get("/api/export/customers-report", async (req, res) => {
  try {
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
    await generatePDF(
      res,
      "Most Active Users Report",
      headers,
      rows,
      "most_active_users"
    );

  } catch (err) {
    console.error("❌ Error generating user PDF:", err);
    res.status(500).send("Error generating PDF: " + err.message);
  }
});


app.post("/api/notify_driver_app", async (req, res) => {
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
app.get("/api/drivers", async (req, res) => {
  try {
    // Assuming 'driversCol' is your MongoDB collection variable
    const drivers = await driversCol.find({}).toArray();
    res.json(drivers);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch drivers" });
  }
});

// 2. ADD NEW DRIVER
app.post("/api/drivers/add", async (req, res) => {
  try {
    const { name, phone, vehicle_plate, driver_type } = req.body;

    if (!name || !phone) {
      return res.status(400).json({ error: "Name and Phone are required" });
    }

    const newDriver = {
      name,
      phone,
      vehicle_plate: vehicle_plate || "N/A",
      driver_type: driver_type || "official",
      createdAt: new Date()
    };

    const result = await driversCol.insertOne(newDriver);
    res.status(201).json({ message: "Driver added", id: result.insertedId });
  } catch (err) {
    res.status(500).json({ error: "Failed to add driver" });
  }
});

// 3. EDIT (UPDATE) DRIVER
app.put("/api/drivers/edit/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const { name, phone, vehicle_plate, driver_type } = req.body;

    const result = await driversCol.updateOne(
      { _id: new ObjectId(id) },
      {
        $set: {
          name,
          phone,
          vehicle_plate,
          driver_type,
          updatedAt: new Date()
        }
      }
    );

    if (result.matchedCount === 0) {
      return res.status(404).json({ error: "Driver not found" });
    }

    res.json({ message: "Driver updated successfully" });
  } catch (err) {
    res.status(500).json({ error: "Update failed" });
  }
});

// 4. DELETE DRIVER
app.delete("/api/drivers/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const result = await driversCol.deleteOne({ _id: new ObjectId(id) });

    if (result.deletedCount === 0) {
      return res.status(404).json({ error: "Driver not found" });
    }

    res.json({ message: "Driver deleted" });
  } catch (err) {
    res.status(500).json({ error: "Delete failed" });
  }
});

// ✅ NEW: Operator Approval Endpoint
app.post("/api/approve_delivery/:id", async (req, res) => {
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

    // 🔥 Notify Dashboards to move the row to the 'Successful' tab
    io.emit("order_updated", updatedOrder);

    res.json({ success: true, order: updatedOrder });
  } catch (err) {
    console.error("Approval failed:", err);
    res.status(500).json({ error: "Server error during approval" });
  }
});


app.post("/api/status-sync", (req, res) => {
  const { order_id, status, completed_at } = req.body;

  // This is what pushes the update to your React Dashboard instantly
  io.emit("order_status_updated", {
    order_id,
    status,
    completed_at
  });

  res.status(200).send("Synced");
});

/* ---------------- TELEGRAM NOTIFICATION ---------------- */

app.post("/api/send_telegram", async (req, res) => {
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























