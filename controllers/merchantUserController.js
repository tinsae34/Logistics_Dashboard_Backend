const { collections } = require("../config/db");
const { ObjectId } = require("mongodb");

// ── helpers ─────────────────────────────────────────────────────────────────

function safeOid(id) {
  try { return ObjectId.isValid(id) ? new ObjectId(id) : null; } catch { return null; }
}

function cleanUser(doc) {
  if (!doc) return null;
  return { ...doc, _id: String(doc._id) };
}

function generateMerchantId(role) {
  // Senders and "both" get MC- (Merchant Customer)
  // Receivers get CU- (Customer)
  const prefix = (role === "receiver") ? "CU" : "MC";
  const rand = Math.random().toString(36).substring(2, 7).toUpperCase();
  return `${prefix}-${rand}`;
}

// ── GET /api/merchant-users ──────────────────────────────────────────────────
exports.listUsers = async (req, res) => {
  try {
    const { merchantUsersCol } = collections;
    const { search, role, page = 1, limit = 50 } = req.query;

    const filter = {};
    if (role && role !== "all") filter.role = role;
    if (search) {
      const re = { $regex: search, $options: "i" };
      filter.$or = [{ name: re }, { phone: re }, { merchant_id: re }];
    }

    const skip = (Number(page) - 1) * Number(limit);
    const [users, total, roleCounts] = await Promise.all([
      merchantUsersCol.find(filter).sort({ created_at: -1 }).skip(skip).limit(Number(limit)).toArray(),
      merchantUsersCol.countDocuments(filter),
      // Get role counts for ALL users (not just filtered)
      merchantUsersCol.aggregate([
        { $group: { _id: "$role", count: { $sum: 1 } } }
      ]).toArray()
    ]);

    // Convert role counts to object
    const stats = {
      total: await merchantUsersCol.countDocuments(),
      senders: 0,
      receivers: 0,
      both: 0
    };

    roleCounts.forEach(({ _id, count }) => {
      if (_id === "sender") stats.senders = count;
      else if (_id === "receiver") stats.receivers = count;
      else if (_id === "both") stats.both = count;
    });

    res.json({
      success: true,
      users: users.map(cleanUser),
      total,
      page: Number(page),
      stats // Add stats to response
    });
  } catch (err) {
    console.error("listUsers error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── POST /api/merchant-users ─────────────────────────────────────────────────
exports.createUser = async (req, res) => {
  try {
    const { merchantUsersCol } = collections;
    const { name, phone, role, merchant_id } = req.body;

    if (!name || !phone || !role) {
      return res.status(400).json({ success: false, error: "name, phone and role are required" });
    }

    const existing = await merchantUsersCol.findOne({ phone });
    if (existing) {
      return res.status(409).json({ success: false, error: "A user with this phone already exists" });
    }

    const doc = {
      merchant_id: merchant_id || generateMerchantId(role),
      name: name.trim(),
      phone: phone.trim(),
      role, // "sender" | "receiver" | "both" | "call-center"
      created_at: new Date(),
      created_by: req.user?.email || "hr",
    };

    const result = await merchantUsersCol.insertOne(doc);
    res.status(201).json({ success: true, user: cleanUser({ ...doc, _id: result.insertedId }) });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ success: false, error: "Phone number already registered" });
    }
    console.error("createUser error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── PUT /api/merchant-users/:id ──────────────────────────────────────────────
exports.updateUser = async (req, res) => {
  try {
    const { merchantUsersCol } = collections;
    const _id = safeOid(req.params.id);
    if (!_id) return res.status(400).json({ success: false, error: "Invalid user ID" });

    const { name, phone, role, merchant_id } = req.body;
    const $set = { updated_at: new Date() };
    if (name) $set.name = name.trim();
    if (phone) $set.phone = phone.trim();
    if (role) $set.role = role;
    if (merchant_id) $set.merchant_id = merchant_id;

    const result = await merchantUsersCol.findOneAndUpdate(
      { _id },
      { $set },
      { returnDocument: "after" }
    );

    if (!result) return res.status(404).json({ success: false, error: "User not found" });
    res.json({ success: true, user: cleanUser(result) });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ success: false, error: "Phone number already in use" });
    }
    console.error("updateUser error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── DELETE /api/merchant-users/:id ───────────────────────────────────────────
exports.deleteUser = async (req, res) => {
  try {
    const { merchantUsersCol } = collections;
    const _id = safeOid(req.params.id);
    if (!_id) return res.status(400).json({ success: false, error: "Invalid user ID" });

    const result = await merchantUsersCol.deleteOne({ _id });
    if (result.deletedCount === 0) {
      return res.status(404).json({ success: false, error: "User not found" });
    }
    res.json({ success: true });
  } catch (err) {
    console.error("deleteUser error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── GET /api/merchant-users/:id/analytics ────────────────────────────────────
exports.getUserAnalytics = async (req, res) => {
  try {
    const { merchantUsersCol, ordersCol } = collections;
    const _id = safeOid(req.params.id);
    if (!_id) return res.status(400).json({ success: false, error: "Invalid user ID" });

    const user = await merchantUsersCol.findOne({ _id });
    if (!user) return res.status(404).json({ success: false, error: "User not found" });

    const phone = user.phone;

    // Query orders as sender and receiver in parallel
    const [asSender, asReceiver] = await Promise.all([
      ordersCol.find({ sender_phone: { $regex: phone.replace(/^\+/, "\\+"), $options: "i" } })
        .sort({ createdAt: -1 }).limit(200).toArray(),
      ordersCol.find({ receiver_phone: { $regex: phone.replace(/^\+/, "\\+"), $options: "i" } })
        .sort({ createdAt: -1 }).limit(200).toArray(),
    ]);

    // Build status breakdown across all orders
    const allOrders = [...asSender, ...asReceiver];
    const uniqueIds = new Set();
    const uniqueOrders = allOrders.filter(o => {
      const id = String(o._id);
      if (uniqueIds.has(id)) return false;
      uniqueIds.add(id);
      return true;
    });

    const statusMap = {};
    uniqueOrders.forEach(o => {
      const s = o.status || "unknown";
      statusMap[s] = (statusMap[s] || 0) + 1;
    });

    const serialize = (orders) =>
      orders.map(o => ({
        _id: String(o._id),
        status: o.status,
        pickup: o.pickup,
        dropoff: o.dropoff,
        price: o.price,
        createdAt: o.createdAt || o.timestamp,
        assigned_driver_id: o.assigned_driver_id || null,
      }));

    res.json({
      success: true,
      user: cleanUser(user),
      stats: {
        sent_count: asSender.length,
        received_count: asReceiver.length,
        total_count: uniqueOrders.length,
        status_breakdown: statusMap,
        delivered: statusMap["delivered"] || statusMap["successful"] || 0,
        canceled: statusMap["canceled"] || 0,
        pending: statusMap["pending"] || 0,
      },
      orders_as_sender: serialize(asSender),
      orders_as_receiver: serialize(asReceiver),
    });
  } catch (err) {
    console.error("getUserAnalytics error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── POST /api/merchant-users/migrate-from-orders ─────────────────────────────
exports.migrateFromOrders = async (req, res) => {
  try {
    const { ordersCol, merchantUsersCol } = collections;

    // Migrate from ALL orders (not just mini_app)
    const orders = await ordersCol.find({
      $or: [
        { sender_phone: { $exists: true, $ne: null, $ne: "" } },
        { receiver_phone: { $exists: true, $ne: null, $ne: "" } }
      ]
    }).toArray();

    const userMap = new Map();

    // Process both senders and receivers
    for (const order of orders) {
      // Process sender
      if (order.sender_phone && order.sender_phone.trim()) {
        const phone = order.sender_phone.trim();
        const name = order.username || order.user_name || order.sender_name || "Unknown User";
        const createdAt = order.createdAt || order.timestamp || new Date();

        if (!userMap.has(phone)) {
          userMap.set(phone, {
            name,
            phone,
            role: "sender",
            created_at: new Date(createdAt),
          });
        } else {
          const existing = userMap.get(phone);
          if (existing.name === "Unknown User" && name !== "Unknown User") {
            existing.name = name;
          }
          const currentOrderDate = new Date(createdAt);
          if (currentOrderDate < existing.created_at) {
            existing.created_at = currentOrderDate;
          }
          // Upgrade role if user is also a receiver
          if (existing.role === "sender") {
            existing.role = "sender";
          }
        }
      }

      // Process receiver
      if (order.receiver_phone && order.receiver_phone.trim()) {
        const phone = order.receiver_phone.trim();
        const name = order.receiver_name || "Unknown User";
        const createdAt = order.createdAt || order.timestamp || new Date();

        if (!userMap.has(phone)) {
          userMap.set(phone, {
            name,
            phone,
            role: "receiver",
            created_at: new Date(createdAt),
          });
        } else {
          const existing = userMap.get(phone);
          if (existing.name === "Unknown User" && name !== "Unknown User") {
            existing.name = name;
          }
          const currentOrderDate = new Date(createdAt);
          if (currentOrderDate < existing.created_at) {
            existing.created_at = currentOrderDate;
          }
          // Upgrade to "both" if user is both sender and receiver
          if (existing.role === "sender") {
            existing.role = "both";
          }
        }
      }
    }

    let insertedCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;

    for (const [phone, userInfo] of userMap.entries()) {
      // Check for special users that should be call-center
      const normalizedName = userInfo.name.toLowerCase().trim();
      const isCallCenter = normalizedName.includes("arsema") ||
        normalizedName.includes("eyu degu") ||
        normalizedName === "arsema" ||
        normalizedName === "eyu degu";

      const existingUser = await merchantUsersCol.findOne({ phone });

      if (existingUser) {
        // Update existing user if they should be call-center
        if (isCallCenter && existingUser.role !== "call-center") {
          await merchantUsersCol.updateOne(
            { _id: existingUser._id },
            { $set: { role: "call-center", updated_at: new Date() } }
          );
          updatedCount++;
        } else {
          skippedCount++;
        }
        continue;
      }

      const merchantUser = {
        merchant_id: generateMerchantId(isCallCenter ? "call-center" : userInfo.role),
        name: userInfo.name.trim(),
        phone: userInfo.phone,
        role: isCallCenter ? "call-center" : userInfo.role,
        created_at: userInfo.created_at,
        created_by: req.user?.email || "hr_migration",
      };

      await merchantUsersCol.insertOne(merchantUser);
      insertedCount++;
    }

    res.json({
      success: true,
      message: `Migration completed. Migrated ${insertedCount} new users, updated ${updatedCount} to call-center, skipped ${skippedCount} existing users.`,
      migrated: insertedCount,
      updated: updatedCount,
      skipped: skippedCount,
    });
  } catch (err) {
    console.error("migrateFromOrders error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};
