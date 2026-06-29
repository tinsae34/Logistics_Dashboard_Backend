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
    const {
      search, role, page = 1, limit = 50,
      merchant_id, merchant_type, merchant_status,
      sales_agent_id, location, phone, name,
      date_type, start_date, end_date
    } = req.query;

    const filter = {};
    if (role && role !== "all") filter.role = role;

    if (merchant_id) {
      filter.merchant_id = { $regex: merchant_id, $options: "i" };
    }
    if (merchant_type && merchant_type !== "all") {
      filter.merchant_type = merchant_type;
    }
    if (merchant_status && merchant_status !== "all") {
      filter.merchant_status = merchant_status;
    }
    if (sales_agent_id) {
      filter.sales_agent_id = { $regex: sales_agent_id, $options: "i" };
    }
    if (location) {
      filter.location = { $regex: location, $options: "i" };
    }
    if (phone) {
      filter.phone = { $regex: phone, $options: "i" };
    }
    if (name) {
      const re = { $regex: name, $options: "i" };
      filter.$or = [
        { name: re },
        { business_name: re }
      ];
    }

    if (date_type && (start_date || end_date)) {
      const dateFilter = {};
      if (start_date) {
        dateFilter.$gte = new Date(start_date);
      }
      if (end_date) {
        const end = new Date(end_date);
        end.setHours(23, 59, 59, 999);
        dateFilter.$lte = end;
      }

      if (date_type === "registration_date") {
        filter.$or = [
          { registration_date: dateFilter },
          { registration_date: { $exists: false }, created_at: dateFilter }
        ];
      } else if (date_type === "activation_date") {
        filter.activation_date = dateFilter;
      } else if (date_type === "reactivation_date") {
        filter.reactivation_date = dateFilter;
      }
    }

    if (search) {
      const re = { $regex: search, $options: "i" };
      const searchFilter = {
        $or: [
          { name: re },
          { business_name: re },
          { phone: re },
          { merchant_id: re },
          { category: re },
          { location: re },
          { sales_agent_id: re }
        ]
      };
      if (Object.keys(filter).length > 0) {
        filter.$and = [searchFilter];
      } else {
        Object.assign(filter, searchFilter);
      }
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
    await syncMerchantMetricsForPhone(phone.trim(), name.trim(), role);
    const savedUser = await merchantUsersCol.findOne({ _id: result.insertedId });
    res.status(201).json({ success: true, user: cleanUser(savedUser) });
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

    const oldUser = await merchantUsersCol.findOne({ _id });
    if (!oldUser) return res.status(404).json({ success: false, error: "User not found" });

    const result = await merchantUsersCol.findOneAndUpdate(
      { _id },
      { $set },
      { returnDocument: "after" }
    );

    const updatedUser = result.value || result;
    if (!updatedUser) return res.status(404).json({ success: false, error: "User not found" });

    if (phone !== undefined || name !== undefined || role !== undefined) {
      if (oldUser.phone !== updatedUser.phone) {
        // Recalculate metrics for the old phone as it no longer has these orders
        await syncMerchantMetricsForPhone(oldUser.phone);
      }
      await syncMerchantMetricsForPhone(updatedUser.phone, updatedUser.name, updatedUser.role);
    }

    const finalUser = await merchantUsersCol.findOne({ _id });
    res.json({ success: true, user: cleanUser(finalUser) });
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
            orders: [order]
          });
        } else {
          const existing = userMap.get(phone);
          existing.orders.push(order);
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
            orders: [order]
          });
        } else {
          const existing = userMap.get(phone);
          existing.orders.push(order);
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

      const uOrders = userInfo.orders || [];
      // Sort orders chronologically ascending
      uOrders.sort((a, b) => {
        const dA = new Date(a.createdAt || a.timestamp || 0);
        const dB = new Date(b.createdAt || b.timestamp || 0);
        return dA - dB;
      });

      // Filter sender-only orders for metrics calculation
      const senderOrders = uOrders.filter(o => o.sender_phone && o.sender_phone.trim() === phone);
      const metrics = calculateMerchantMetrics({
        phone: userInfo.phone,
        created_at: userInfo.created_at,
        merchant_status: existingUser ? existingUser.merchant_status : "Not Contacted",
        merchant_type: existingUser ? existingUser.merchant_type : "New Merchant",
        reactivation_date: existingUser ? existingUser.reactivation_date : null,
      }, senderOrders);

      if (existingUser) {
        // Update existing user metrics
        const updates = {
          merchant_status: metrics.merchant_status,
          merchant_type: metrics.merchant_type,
          registration_date: metrics.registration_date ? new Date(metrics.registration_date) : null,
          activation_date: metrics.activation_date ? new Date(metrics.activation_date) : null,
          reactivation_date: metrics.reactivation_date ? new Date(metrics.reactivation_date) : null,
          total_deliveries: metrics.total_deliveries,
          total_revenue: metrics.total_revenue,
          last_delivery_date: metrics.last_delivery_date ? new Date(metrics.last_delivery_date) : null,
          updated_at: new Date()
        };
        if (isCallCenter && existingUser.role !== "call-center") {
          updates.role = "call-center";
          updatedCount++;
        } else {
          skippedCount++;
        }
        await merchantUsersCol.updateOne(
          { _id: existingUser._id },
          { $set: updates }
        );
        continue;
      }

      const role = isCallCenter ? "call-center" : userInfo.role;
      const merchantUser = {
        merchant_id: generateMerchantId(role),
        name: userInfo.name.trim(),
        phone: userInfo.phone,
        role: role,
        business_name: "",
        category: "",
        location: "",
        sales_agent_id: "",
        created_at: userInfo.created_at,
        created_by: req.user?.email || "hr_migration",
        merchant_status: metrics.merchant_status,
        merchant_type: metrics.merchant_type,
        registration_date: metrics.registration_date ? new Date(metrics.registration_date) : null,
        activation_date: metrics.activation_date ? new Date(metrics.activation_date) : null,
        reactivation_date: metrics.reactivation_date ? new Date(metrics.reactivation_date) : null,
        total_deliveries: metrics.total_deliveries,
        total_revenue: metrics.total_revenue,
        last_delivery_date: metrics.last_delivery_date ? new Date(metrics.last_delivery_date) : null,
      };

      await merchantUsersCol.insertOne(merchantUser);
      insertedCount++;
    }

    res.json({
      success: true,
      message: `Migration completed. Migrated ${insertedCount} new users, updated ${updatedCount} to call-center, updated metrics for all users.`,
      migrated: insertedCount,
      updated: updatedCount,
      skipped: skippedCount,
    });
  } catch (err) {
    console.error("migrateFromOrders error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── HELPER: Sync and recalculate metrics for a single merchant phone ───────────
const syncMerchantMetricsForPhone = async (phone, nameHint = null, roleHint = null) => {
  if (!phone) return null;
  const normalizedPhone = phone.trim();
  if (!normalizedPhone) return null;

  const { merchantUsersCol, ordersCol } = collections;

  // 1. Fetch user by phone
  let merchant = await merchantUsersCol.findOne({ phone: normalizedPhone });

  // 2. Fetch all orders for this phone
  const asSender = await ordersCol.find({ sender_phone: { $regex: normalizedPhone.replace(/^\+/, "\\+"), $options: "i" } }).toArray();
  const asReceiver = await ordersCol.find({ receiver_phone: { $regex: normalizedPhone.replace(/^\+/, "\\+"), $options: "i" } }).toArray();

  // Determine role dynamically based on order participation
  let role = roleHint || (merchant ? merchant.role : "sender");
  if (asSender.length > 0 && asReceiver.length > 0) {
    if (role !== "call-center") role = "both";
  } else if (asSender.length > 0) {
    if (role !== "call-center" && role !== "both") role = "sender";
  } else if (asReceiver.length > 0) {
    if (role !== "call-center" && role !== "both") role = "receiver";
  }

  // Calculate metrics using sender orders
  const senderOrders = [...asSender];
  senderOrders.sort((a, b) => {
    const dA = new Date(a.createdAt || a.timestamp || 0);
    const dB = new Date(b.createdAt || b.timestamp || 0);
    return dA - dB;
  });

  const dummyMerchant = merchant || {
    phone: normalizedPhone,
    merchant_status: "Not Contacted",
    merchant_type: "New Merchant",
    registration_date: new Date()
  };

  const metrics = calculateMerchantMetrics(dummyMerchant, senderOrders);

  if (merchant) {
    // Update existing merchant document
    await merchantUsersCol.updateOne(
      { _id: merchant._id },
      {
        $set: {
          role,
          merchant_status: metrics.merchant_status,
          merchant_type: metrics.merchant_type,
          registration_date: metrics.registration_date ? new Date(metrics.registration_date) : null,
          activation_date: metrics.activation_date ? new Date(metrics.activation_date) : null,
          reactivation_date: metrics.reactivation_date ? new Date(metrics.reactivation_date) : null,
          total_deliveries: metrics.total_deliveries,
          total_revenue: metrics.total_revenue,
          last_delivery_date: metrics.last_delivery_date ? new Date(metrics.last_delivery_date) : null,
          updated_at: new Date()
        }
      }
    );
  } else {
    // Automatically create new merchant user (Live Registration)
    const name = nameHint || "Unknown User";
    const newMerchant = {
      merchant_id: generateMerchantId(role),
      name,
      phone: normalizedPhone,
      role,
      business_name: "",
      category: "",
      location: "",
      sales_agent_id: "",
      merchant_status: metrics.merchant_status,
      merchant_type: metrics.merchant_type,
      registration_date: metrics.registration_date ? new Date(metrics.registration_date) : new Date(),
      activation_date: metrics.activation_date ? new Date(metrics.activation_date) : null,
      reactivation_date: metrics.reactivation_date ? new Date(metrics.reactivation_date) : null,
      total_deliveries: metrics.total_deliveries,
      total_revenue: metrics.total_revenue,
      last_delivery_date: metrics.last_delivery_date ? new Date(metrics.last_delivery_date) : null,
      created_at: new Date(),
      created_by: "system_live_sync"
    };
    await merchantUsersCol.insertOne(newMerchant);
  }
};

exports.calculateMerchantMetrics = calculateMerchantMetrics;
exports.syncMerchantMetricsForPhone = syncMerchantMetricsForPhone;
