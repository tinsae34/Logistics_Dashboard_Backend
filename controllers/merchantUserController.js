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

function calculateMerchantMetrics(merchant, orders = []) {
  if (!merchant) return null;
  const now = new Date();
  const threeMonthsAgo = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000); // 90 days

  // Filter completed/delivered orders
  const completedOrders = orders.filter(
    o => o.status === "successful" || o.status === "delivered"
  );

  const total_deliveries = completedOrders.length;
  const total_revenue = completedOrders.reduce((sum, o) => sum + (Number(o.price) || 0), 0);

  const lastDeliveryOrder = completedOrders[completedOrders.length - 1];
  const last_delivery_date = lastDeliveryOrder
    ? (lastDeliveryOrder.createdAt || lastDeliveryOrder.timestamp)
    : null;

  const firstCompletedOrder = completedOrders[0];
  const activation_date = firstCompletedOrder
    ? (firstCompletedOrder.createdAt || firstCompletedOrder.timestamp)
    : null;

  const lastOrder = orders[orders.length - 1];
  const last_order_date = lastOrder
    ? (lastOrder.createdAt || lastOrder.timestamp)
    : null;

  // Default to stored values
  let status = merchant.merchant_status || "Not Contacted";
  let type = merchant.merchant_type || "New Merchant";
  let reactivation_date = merchant.reactivation_date || null;

  const regDate = merchant.registration_date
    ? new Date(merchant.registration_date)
    : new Date(merchant.created_at || now);

  if (orders.length > 0) {
    const lastOrderDateObj = new Date(last_order_date);
    if (lastOrderDateObj < threeMonthsAgo) {
      status = "Dormant";
    } else {
      // Find reactivation events
      let hasReactivation = false;
      let lastReactivationTime = null;

      for (let i = 0; i < orders.length; i++) {
        const currentOrderDate = new Date(orders[i].createdAt || orders[i].timestamp);
        const prevDate = i === 0 ? regDate : new Date(orders[i - 1].createdAt || orders[i - 1].timestamp);

        const gapMs = currentOrderDate.getTime() - prevDate.getTime();
        const gapDays = gapMs / (1000 * 60 * 60 * 24);

        if (gapDays >= 90) {
          hasReactivation = true;
          lastReactivationTime = currentOrderDate;
        }
      }

      if (hasReactivation) {
        reactivation_date = lastReactivationTime;
        const lastOrderDateObj = new Date(lastOrder.createdAt || lastOrder.timestamp);
        if (lastOrderDateObj.getTime() === lastReactivationTime.getTime()) {
          status = "Reactivated (First Order Completed)";
          type = "Reactivated Merchant";
        } else {
          status = "Active";
          type = "Reactivated Merchant";
        }
      } else {
        if (orders.length === 1) {
          status = "Activated";
        } else {
          status = "Active";
        }

        if (regDate < threeMonthsAgo) {
          type = "Historical Merchant";
        } else {
          type = "New Merchant";
        }
      }
    }
  } else {
    // No orders
    if (!["Not Contacted", "Contacted", "Interested"].includes(status)) {
      status = "Not Contacted";
    }
    if (regDate < threeMonthsAgo) {
      type = "Historical Merchant";
    } else {
      type = "New Merchant";
    }
  }

  return {
    ...merchant,
    _id: String(merchant._id),
    merchant_status: status,
    merchant_type: type,
    registration_date: merchant.registration_date || merchant.created_at || null,
    reactivation_date,
    activation_date,
    total_deliveries,
    total_revenue,
    last_delivery_date,
  };
}

// ── GET /api/merchant-users ──────────────────────────────────────────────────
exports.listUsers = async (req, res) => {
  try {
    const { merchantUsersCol, ordersCol } = collections;
    const { search, role, page = 1, limit = 50 } = req.query;

    const filter = {};
    if (role && role !== "all") filter.role = role;
    if (search) {
      const re = { $regex: search, $options: "i" };
      filter.$or = [
        { name: re },
        { business_name: re },
        { phone: re },
        { merchant_id: re },
        { category: re },
        { location: re },
        { sales_agent_id: re }
      ];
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

    // Enrich merchants with order metrics dynamically
    const phones = users.map(u => u.phone).filter(Boolean);
    const allOrders = phones.length > 0
      ? await ordersCol.find({ sender_phone: { $in: phones } }).toArray()
      : [];

    const ordersByPhone = {};
    allOrders.forEach(o => {
      if (!o.sender_phone) return;
      if (!ordersByPhone[o.sender_phone]) ordersByPhone[o.sender_phone] = [];
      ordersByPhone[o.sender_phone].push(o);
    });

    // Sort ascending chronologically
    Object.keys(ordersByPhone).forEach(p => {
      ordersByPhone[p].sort((a, b) => {
        const dA = new Date(a.createdAt || a.timestamp || 0);
        const dB = new Date(b.createdAt || b.timestamp || 0);
        return dA - dB;
      });
    });

    const enrichedUsers = users.map(u => {
      const uOrders = ordersByPhone[u.phone] || [];
      return calculateMerchantMetrics(u, uOrders);
    });

    res.json({
      success: true,
      users: enrichedUsers,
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
    const {
      name, phone, role, merchant_id,
      business_name, category, location, sales_agent_id,
      merchant_status, merchant_type, registration_date
    } = req.body;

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
      business_name: business_name ? business_name.trim() : "",
      category: category ? category.trim() : "",
      location: location ? location.trim() : "",
      sales_agent_id: sales_agent_id ? sales_agent_id.trim() : "",
      merchant_status: merchant_status || "Not Contacted",
      merchant_type: merchant_type || "New Merchant",
      registration_date: registration_date ? new Date(registration_date) : new Date(),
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

    const {
      name, phone, role, merchant_id,
      business_name, category, location, sales_agent_id,
      merchant_status, merchant_type, registration_date
    } = req.body;

    const $set = { updated_at: new Date() };
    if (name !== undefined) $set.name = name.trim();
    if (phone !== undefined) $set.phone = phone.trim();
    if (role !== undefined) $set.role = role;
    if (merchant_id !== undefined) $set.merchant_id = merchant_id;

    if (business_name !== undefined) $set.business_name = business_name.trim();
    if (category !== undefined) $set.category = category.trim();
    if (location !== undefined) $set.location = location.trim();
    if (sales_agent_id !== undefined) $set.sales_agent_id = sales_agent_id.trim();
    if (merchant_status !== undefined) $set.merchant_status = merchant_status;
    if (merchant_type !== undefined) $set.merchant_type = merchant_type;
    if (registration_date !== undefined) $set.registration_date = registration_date ? new Date(registration_date) : null;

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

    const sortedAsSender = [...asSender].reverse();
    const enrichedUser = calculateMerchantMetrics(user, sortedAsSender);

    res.json({
      success: true,
      user: enrichedUser,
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
