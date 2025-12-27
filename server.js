// server.js
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const cors = require("cors");
const { MongoClient, ObjectId } = require("mongodb");
const axios = require("axios");
const app = express();
const crypto = require("crypto"); // Add this import at the very top
const INTERNAL_SECRET = process.env.SECRET_KEY; /
app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

// Configuration from process.env
const MONGO_URI = process.env.MONGO_URI;
const ORDERS_DB = process.env.ORDERS_DB;
const ORDERS_COL = process.env.ORDERS_COL;
const DRIVERS_DB = process.env.DRIVERS_DB;
const DRIVERS_COL = process.env.DRIVERS_COL;
const PORT = process.env.PORT || 5001;

const AFRO_TOKEN = process.env.AFRO_TOKEN;
const AFRO_SENDER_ID = process.env.AFRO_SENDER_ID;

let ordersCol;
let driversCol;




/* ---------------- HELPERS ---------------- */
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

const broadcastUpdate = (order) => {
  io.emit("order_updated", {
    ...order,
    _id: order._id.toString(),
  });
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


/* ---------------- SOCKET ---------------- */
io.on("connection", async (socket) => {
  console.log("🟢 Client connected:", socket.id);

  // Initial orders
  const orders = await ordersCol
    .find({})
    .sort({ timestamp: -1 })
    .limit(500)
    .toArray();

  socket.emit(
    "init_orders",
    orders.map((o) => ({ ...o, _id: o._id.toString() }))
  );

  //  SECURELY RECEIVE NEW ORDER FROM BOT AND BROADCAST
    socket.on("new_order", async (data) => {
        try {
            // 1. Security Check: Verify HMAC Signature
            if (!INTERNAL_SECRET) {
                console.error("❌ INTERNAL_SECRET_KEY is missing in backend variables!");
                return;
            }

            const msg = `${data._id}${data.timestamp}`;
            const expectedSig = crypto
                .createHmac("sha256", INTERNAL_SECRET)
                .update(msg)
                .digest("hex");

            if (data.internal_sig !== expectedSig) {
                console.error("🚫 FAKE ORDER DETECTED: Signature mismatch from source:", data.source);
                return; // Stop here, do not broadcast fake data
            }

            console.log("✅ Secure Order Verified from:", data.source);

            // 2. Fetch fresh data from DB using the ID
            const _id = safeObjectId(data._id);
            if (!_id) return;

            const saved = await ordersCol.findOne({ _id });
            if (!saved) return;

            // 3. Broadcast to all Dashboards
            io.emit("order_created", {
                ...saved,
                _id: saved._id.toString(),
            });
        } catch (err) {
            console.error("❌ new_order broadcast failed:", err);
        }
    });

  // Generic update
  socket.on("update_order", async ({ order_id, updates }, ack) => {
    try {
      const _id = safeObjectId(order_id);
      if (!_id) return ack({ success: false, message: "Invalid ID" });

      const res = await ordersCol.findOneAndUpdate(
        { _id },
        { $set: updates },
        { returnDocument: "after" }
      );

      if (!res.value)
        return ack({ success: false, message: "Order not found" });

      broadcastUpdate(res.value);
      ack({ success: true });
    } catch (err) {
      console.error(err);
      ack({ success: false });
    }
  });
  socket.on("join_driver", (driverId) => {
    if (!driverId) return;
      socket.join(driverId);
      console.log(`🚗 Driver joined room: ${driverId}`);
    });
  // ✅ SOCKET: Assign driver (SOURCE OF TRUTH)
  socket.on("notify_driver", async ({ order_id, driver_id }, ack) => {
  try {
    const _id = safeObjectId(order_id);
    if (!_id) return ack({ success: false, error: "Invalid order ID" });

    const order = await ordersCol.findOne({ _id });
    if (!order) return ack({ success: false, error: "Order not found" });

    if (!driver_id) return ack({ success: false, error: "Driver ID missing" });

    // Emit only to the driver room
    io.to(driver_id).emit("driver_new_order", {
      ...order,
      _id: order._id.toString(),
    });

    ack({ success: true });
  } catch (err) {
    console.error("notify_driver failed:", err);
    ack({ success: false, error: err.message });
  }
});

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

      if (!order) {
        return ack?.({ success: false, error: "Order not found" });
      }

      if (!driver) {
        return ack?.({ success: false, error: "Driver not found" });
      }

      // 🔒 Optional safety: prevent reassignment
      // if (order.assigned_driver_id) {
      //   return ack?.({ success: false, error: "Order already assigned" });
      // }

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

      const updatedOrder = {
        ...result.value,
        _id: result.value._id.toString(),
      };

      // 🔥 Broadcast to ALL dashboards
      io.emit("order_updated", updatedOrder);

      // 🔔 Notify driver room only
      socket.to(driver_id).emit("driver_assigned", {
        order_id: updatedOrder._id,
      });

      ack?.({ success: true, order: updatedOrder });

    } catch (err) {
      console.error("❌ assign_driver socket error:", err);
      ack?.({ success: false, error: "Server error" });
    }
  });


  socket.on("disconnect", () => {
    console.log("🔴 Client disconnected:", socket.id);
  });
});

/* ---------------- API ---------------- */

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
    const allowed = ["successful", "unsuccessful", "pending"];

    if (!allowed.includes(status))
      return res.status(400).json({ error: "Invalid status" });

    const update = { status };
    if (status === "unsuccessful" && reason)
      update.unsuccess_reason = reason;

    const result = await ordersCol.findOneAndUpdate(
      { _id },
      { $set: update },
      { returnDocument: "after" }
    );

    const order = {
      ...result.value,
      _id: result.value._id.toString(),
    };

    io.emit("order_updated", order);

    res.json(order);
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

    // --- FIX: ADDIS ABABA TIMESTAMP (UTC+3) ---
    const now = new Date();
    // Add 3 hours (3 * 60 * 60 * 1000 ms) to UTC time
    const etTime = new Date(now.getTime() + (3 * 60 * 60 * 1000));
    
    const timestamp = etTime.toISOString()
      .replace(/T/, ' ')      // Replace T with a space
      .replace(/\..+/, '');   // Remove milliseconds and Z
    // Result format: "2025-12-26 13:22:50"
    // ------------------------------------------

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
      timestamp, // Corrected Ethiopian timestamp
      status: "pending",
    };

    const result = await ordersCol.insertOne(newOrder);
    newOrder._id = result.insertedId;

    // Emit to Socket.IO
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

// API route to notify driver & customer
app.post("/api/send_sms", async (req, res) => {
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

    const messageDriver = 
      `🚚 New Delivery Order\nPickup (Sender): ${pickup} (${senderPhone})\nDrop (Receiver): ${dropoff} (${receiverPhone})\nItems: ${item} (${price})\nPayment Collect from: ${collectFrom}`;

    const messageCustomer = 
      `📦 New Delivery Order / አዲስ ትዕዛዝ\nLocation: ${pickup} to ${dropoff}\nItems: ${item} (${price})\nDriver: ${driver.name || "N/A"} - ${driver.phone || "N/A"} (${driver.vehicle_plate || "N/A"})\nTolo Delivery`;

    await sendSms(driver.phone, messageDriver);
    await sendSms(senderPhone, messageCustomer);
    await sendSms(receiverPhone, messageCustomer);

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

// API to manually trigger a notification to the Driver App from the Dashboard
// Inside your Node.js server.js
const DRIVER_BACKEND_URL = process.env.DRIVER_BACKEND_URL || "http://localhost:6000";

app.post("/api/notify_driver_app", async (req, res) => {
  try {
    const { delivery_id, driver_id } = req.body;

    if (!delivery_id || !driver_id) {
      return res.status(400).json({ success: false, error: "Missing IDs" });
    }

    // 1. Fetch delivery details
    const delivery = await ordersCol.findOne({ _id: safeObjectId(delivery_id) });
    if (!delivery) return res.status(404).json({ success: false, error: "Delivery not found" });

    // 2. FORWARD TO PYTHON DRIVER BACKEND
    // This triggers the socket.io emit inside the Python service
    const pythonResponse = await axios.post(`${DRIVER_BACKEND_URL}/api/internal/notify_driver`, {
      driver_id: driver_id,
      delivery_id: delivery_id
    });

    if (pythonResponse.data.success) {
      console.log(`🔔 Notified Python Backend for Driver: ${driver_id}`);
      return res.json({ success: true, message: "Notification sent to driver app" });
    } else {
      throw new Error("Python backend failed to notify driver");
    }

  } catch (err) {
    console.error("❌ App notification failed:", err.message);
    res.status(500).json({ success: false, error: "Could not reach driver app" });
  }
});
/* ---------------- START ---------------- */
(async () => {
  await initDb();
  server.listen(PORT, () =>
    console.log(`🚀 Server running on port ${PORT}`)
  );
})();








