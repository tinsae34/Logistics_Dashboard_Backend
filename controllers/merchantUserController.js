const { collections } = require("../config/db");
const { ObjectId } = require("mongodb");
const { normalizePhone } = require("../utils/helpers");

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

function getPhoneVariants(phoneStr) {
  if (!phoneStr) return [];
  const clean = String(phoneStr).trim().replace(/[^\d+]/g, "");
  const norm = normalizePhone(clean);
  const variants = new Set();
  if (clean) variants.add(clean);
  if (norm) {
    variants.add(norm); // +2519...
    if (norm.startsWith("+251")) {
      const withoutPlus = norm.slice(1); // 2519...
      const zeroPrefix = "0" + norm.slice(4); // 09...
      variants.add(withoutPlus);
      variants.add(zeroPrefix);
    }
  }
  return Array.from(variants);
}

function calculateMerchantMetrics(merchant, orders = []) {
  if (!merchant) return null;
  const now = new Date();
  // Merchant Type threshold: 1 month (30 days) — new vs historical
  const oneMonthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  // Dormant threshold: 6 months of no SUCCESSFUL orders
  const sixMonthsAgo = new Date(now.getTime() - 180 * 24 * 60 * 60 * 1000);

  // Sort ALL orders chronologically (oldest first)
  const sortedOrders = [...orders].sort((a, b) => {
    const dateA = new Date(a.createdAt || a.timestamp || 0);
    const dateB = new Date(b.createdAt || b.timestamp || 0);
    return dateA - dateB;
  });

  // Filter completed/delivered orders (maintain chronological order)
  const completedOrders = sortedOrders.filter(
    o => o.status === "successful" || o.status === "delivered"
  );

  const total_deliveries = completedOrders.length;
  const total_revenue = completedOrders.reduce((sum, o) => sum + (Number(o.price) || 0), 0);

  // Find the most recent SUCCESSFUL delivery date
  let last_delivery_date = null;
  if (completedOrders.length > 0) {
    const sortedByCompletion = [...completedOrders].sort((a, b) => {
      const dateA = new Date(a.completed_at || a.createdAt || a.timestamp || 0);
      const dateB = new Date(b.completed_at || b.createdAt || b.timestamp || 0);
      return dateB - dateA; // newest first
    });
    const mostRecentDelivery = sortedByCompletion[0];
    last_delivery_date = mostRecentDelivery.completed_at || mostRecentDelivery.createdAt || mostRecentDelivery.timestamp;
  }

  const firstCompletedOrder = completedOrders[0];
  const activation_date = firstCompletedOrder
    ? (firstCompletedOrder.createdAt || firstCompletedOrder.timestamp)
    : null;

  // Default to stored values
  let status = merchant.merchant_status || "Not Contacted";
  let type = merchant.merchant_type || "New Merchant";
  let reactivation_date = merchant.reactivation_date || null;

  const regDate = merchant.registration_date
    ? new Date(merchant.registration_date)
    : new Date(merchant.created_at || now);

  // ── Merchant Type: based on registration date ─────────────────────────────
  // New Merchant  → registered within the last month
  // Historical Merchant → registered more than 1 month ago
  if (regDate >= oneMonthAgo) {
    type = "New Merchant";
  } else {
    type = "Historical Merchant";
  }

  // Normalize manual status values case-insensitively
  const validManualStatuses = ["Not Contacted", "Contacted", "Interested", "Dormant"];
  const foundStatus = validManualStatuses.find(s => s.toLowerCase() === status.toLowerCase());
  if (foundStatus) {
    status = foundStatus;
  }

  // ── Merchant Status: based on successful order activity or manual pre-sale lead status ───
  if (completedOrders.length === 0) {
    // No successful orders at all — keep manual pre-sale status ("Not Contacted", "Contacted", "Interested")
    if (!["Not Contacted", "Contacted", "Interested"].includes(status)) {
      status = "Not Contacted";
    }
  } else {
    // There are successful orders — determine status from order activity
    const mostRecentSuccessDate = new Date(last_delivery_date);

    if (mostRecentSuccessDate < sixMonthsAgo) {
      // No successful order in the past 6 months — normally Dormant.
      // BUT: if HR has already re-engaged the merchant (set Contacted/Interested)
      // preserve that re-engagement status so the effort isn't wiped out.
      if (["Contacted", "Interested"].includes(status)) {
        // Keep the HR-set lead status — merchant is being re-engaged
      } else {
        status = "Dormant";
      }
    } else {
      // Has a successful order within the last 6 months — check for reactivation
      // Reactivation = a successful order came after a 6-month gap of inactivity
      let hasReactivation = false;
      let lastReactivationTime = null;
      let reactivationCompletedIndex = -1;

      for (let i = 0; i < completedOrders.length; i++) {
        const currentDate = new Date(completedOrders[i].completed_at || completedOrders[i].createdAt || completedOrders[i].timestamp);
        const prevDate = i === 0
          ? regDate
          : new Date(completedOrders[i - 1].completed_at || completedOrders[i - 1].createdAt || completedOrders[i - 1].timestamp);

        const gapDays = (currentDate.getTime() - prevDate.getTime()) / (1000 * 60 * 60 * 24);

        if (gapDays >= 180) {
          hasReactivation = true;
          lastReactivationTime = currentDate;
          reactivationCompletedIndex = i;
        }
      }

      if (hasReactivation) {
        reactivation_date = lastReactivationTime;
        type = "Reactivated Merchant";

        // Count successful orders AFTER the last reactivation point
        const successfulAfterReactivation = completedOrders.length - reactivationCompletedIndex;
        // Becomes "Active" after the 3rd successful order post-reactivation
        if (successfulAfterReactivation >= 3) {
          status = "Active";
        } else {
          status = "Reactivated";
        }
      } else {
        // No reactivation gap — normal continuous activity
        status = "Active";
      }
    }
  }

  return {
    ...merchant,
    _id: String(merchant._id),
    merchant_status: status,
    merchant_type: type,
    is_status_manual: !!merchant.is_status_manual,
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
      date_type, start_date, end_date,
      followup_status, interest_level, escalation, dormancy_reason
    } = req.query;

    // merchant_status, merchant_type, and last_delivery_date are COMPUTED fields (derived from order history).
    // They must NOT be used as DB-level filters because DB values can be stale.
    // They are applied in-memory after live recalculation below.
    const hasComputedFilter =
      (merchant_status && merchant_status !== "all") ||
      (merchant_type && merchant_type !== "all") ||
      (date_type === "last_delivery_date" && (start_date || end_date));

    // Build DB filter — only stable stored fields, never computed ones
    const andClauses = [];

    if (role && role !== "all") andClauses.push({ role });
    if (merchant_id) andClauses.push({ merchant_id: { $regex: merchant_id, $options: "i" } });
    if (sales_agent_id) andClauses.push({ sales_agent_id: { $regex: sales_agent_id, $options: "i" } });
    if (location) andClauses.push({ location: { $regex: location, $options: "i" } });

    if (followup_status && followup_status !== "all") andClauses.push({ followup_status });
    if (interest_level && interest_level !== "all") andClauses.push({ interest_level });
    if (escalation && escalation !== "all") andClauses.push({ escalation });
    if (dormancy_reason) andClauses.push({ dormancy_reason: { $regex: dormancy_reason, $options: "i" } });

    if (phone) {
      const normedPhone = normalizePhone(phone);
      const escapedPhone = normedPhone.replace(/[+*?^$()|{}[\]\\]/g, "\\$&");
      andClauses.push({ phone: { $regex: escapedPhone, $options: "i" } });
    }

    if (name) {
      const re = { $regex: name, $options: "i" };
      andClauses.push({ $or: [{ name: re }, { business_name: re }] });
    }

    if (date_type && (start_date || end_date)) {
      const dateFilter = {};
      if (start_date) dateFilter.$gte = new Date(start_date);
      if (end_date) {
        const end = new Date(end_date);
        end.setHours(23, 59, 59, 999);
        dateFilter.$lte = end;
      }
      if (date_type === "registration_date") {
        andClauses.push({
          $or: [
            { registration_date: dateFilter },
            { registration_date: { $exists: false }, created_at: dateFilter }
          ]
        });
      } else if (date_type === "activation_date") {
        andClauses.push({ activation_date: dateFilter });
      } else if (date_type === "reactivation_date") {
        andClauses.push({ reactivation_date: dateFilter });
      } else if (date_type === "followup_date") {
        andClauses.push({ followup_date: dateFilter });
      }
    }

    if (search) {
      const re = { $regex: search, $options: "i" };
      const normalizedSearch = normalizePhone(search);
      const searchOr = [
        { name: re }, { business_name: re }, { phone: re },
        { merchant_id: re }, { category: re }, { location: re },
        { sales_agent_id: re }, { dormancy_reason: re }
      ];
      if (normalizedSearch && normalizedSearch !== search) {
        const escapedNorm = normalizedSearch.replace(/[+*?^$()|{}[\]\\]/g, "\\$&");
        searchOr.push({ phone: { $regex: escapedNorm, $options: "i" } });
      }
      andClauses.push({ $or: searchOr });
    }

    const dbFilter = andClauses.length === 0 ? {} : andClauses.length === 1 ? andClauses[0] : { $and: andClauses };

    // ── Fetch + Recalculate ──────────────────────────────────────────────────
    const pageNum = Number(page);
    const pageSize = Number(limit);
    const skip = (pageNum - 1) * pageSize;

    let allUsers;
    if (hasComputedFilter) {
      // Fetch everything matching the DB filter (no pagination yet)
      allUsers = await merchantUsersCol
        .find(dbFilter)
        .sort({ total_deliveries: -1, created_at: -1 })
        .toArray();
    } else {
      allUsers = await merchantUsersCol
        .find(dbFilter)
        .sort({ total_deliveries: -1, created_at: -1 })
        .skip(skip)
        .limit(pageSize)
        .toArray();
    }

    // Batch-fetch orders for all fetched users using phone variations
    const allPhoneVariants = new Set();
    for (const u of allUsers) {
      const variants = getPhoneVariants(u.phone);
      variants.forEach(v => allPhoneVariants.add(v));
    }

    const ordersByNormPhone = {};
    if (allPhoneVariants.size > 0) {
      const variantsArr = Array.from(allPhoneVariants);
      const batchOrders = await ordersCol.find(
        { $or: [{ sender_phone: { $in: variantsArr } }, { receiver_phone: { $in: variantsArr } }] },
        { projection: { sender_phone: 1, receiver_phone: 1, status: 1, price: 1, createdAt: 1, timestamp: 1, completed_at: 1 } }
      ).toArray();

      for (const o of batchOrders) {
        const normSender = o.sender_phone ? normalizePhone(o.sender_phone) : null;
        if (normSender) {
          if (!ordersByNormPhone[normSender]) ordersByNormPhone[normSender] = [];
          ordersByNormPhone[normSender].push(o);
        }
      }
    }

    // Recalculate every user's metrics live
    const recalculated = allUsers.map(u => {
      const normP = normalizePhone(u.phone);
      const uOrders = normP ? (ordersByNormPhone[normP] || []) : [];
      const recalc = calculateMerchantMetrics(u, uOrders);
      return {
        ...u,
        _id: String(u._id),
        merchant_status: recalc.merchant_status,
        merchant_type: recalc.merchant_type,
        total_deliveries: recalc.total_deliveries,
        total_revenue: recalc.total_revenue,
        last_delivery_date: recalc.last_delivery_date,
        activation_date: recalc.activation_date,
        reactivation_date: recalc.reactivation_date,
      };
    });

    // Apply computed filters in memory (always accurate, never stale)
    let filtered = recalculated;
    if (merchant_status && merchant_status !== "all") {
      filtered = filtered.filter(u => u.merchant_status && u.merchant_status.toLowerCase() === merchant_status.toLowerCase());
    }
    if (merchant_type && merchant_type !== "all") {
      filtered = filtered.filter(u => u.merchant_type === merchant_type);
    }
    if (date_type === "last_delivery_date" && (start_date || end_date)) {
      const start = start_date ? new Date(start_date) : null;
      const end = end_date ? new Date(end_date) : null;
      if (end) end.setHours(23, 59, 59, 999);

      filtered = filtered.filter(u => {
        if (!u.last_delivery_date) return false;
        const d = new Date(u.last_delivery_date);
        if (start && d < start) return false;
        if (end && d > end) return false;
        return true;
      });
    }

    // Paginate after in-memory filter (only needed when computed filter is active)
    const total = hasComputedFilter ? filtered.length : await merchantUsersCol.countDocuments(dbFilter);
    const pageUsers = hasComputedFilter ? filtered.slice(skip, skip + pageSize) : filtered;

    // Role counts for stats
    const roleCounts = await merchantUsersCol.aggregate([
      { $group: { _id: "$role", count: { $sum: 1 } } }
    ]).toArray();
    const stats = { total: await merchantUsersCol.countDocuments(), senders: 0, receivers: 0, both: 0 };
    roleCounts.forEach(({ _id, count }) => {
      if (_id === "sender") stats.senders = count;
      else if (_id === "receiver") stats.receivers = count;
      else if (_id === "both") stats.both = count;
    });

    // Async back-write stale records so DB-level values converge over time
    setImmediate(async () => {
      try {
        const staleUpdates = [];
        recalculated.forEach((recalced, i) => {
          const stored = allUsers[i];
          if (
            recalced.merchant_status !== stored.merchant_status ||
            recalced.merchant_type !== stored.merchant_type
          ) {
            staleUpdates.push({
              updateOne: {
                filter: { _id: new ObjectId(stored._id) },
                update: {
                  $set: {
                    merchant_status: recalced.merchant_status,
                    merchant_type: recalced.merchant_type,
                    total_deliveries: recalced.total_deliveries,
                    total_revenue: recalced.total_revenue,
                    last_delivery_date: recalced.last_delivery_date ? new Date(recalced.last_delivery_date) : null,
                    activation_date: recalced.activation_date ? new Date(recalced.activation_date) : null,
                    reactivation_date: recalced.reactivation_date ? new Date(recalced.reactivation_date) : null,
                    updated_at: new Date()
                  }
                }
              }
            });
          }
        });
        if (staleUpdates.length > 0) {
          await merchantUsersCol.bulkWrite(staleUpdates);
          console.log(`[listUsers] Auto-healed ${staleUpdates.length} stale merchant record(s)`);
        }
      } catch (healErr) {
        console.error("[listUsers] Async heal error:", healErr.message);
      }
    });

    res.json({
      success: true,
      users: pageUsers,
      total,
      page: pageNum,
      stats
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
      merchant_status, merchant_type, registration_date,
      followup_date, dormancy_reason, interest_level, escalation, followup_status
    } = req.body;

    if (!name || !phone || !role) {
      return res.status(400).json({ success: false, error: "name, phone and role are required" });
    }

    const normalizedPhone = normalizePhone(phone);

    const existing = await merchantUsersCol.findOne({ phone: normalizedPhone });
    if (existing) {
      return res.status(409).json({ success: false, error: "A user with this phone already exists" });
    }

    const doc = {
      merchant_id: merchant_id || generateMerchantId(role),
      name: name.trim(),
      phone: normalizedPhone,
      role, // "sender" | "receiver" | "both" | "call-center"
      business_name: business_name ? business_name.trim() : "",
      category: category ? category.trim() : "",
      location: location ? location.trim() : "",
      sales_agent_id: sales_agent_id ? sales_agent_id.trim() : "",
      merchant_status: merchant_status || "Not Contacted",
      merchant_type: merchant_type || "New Merchant",
      is_status_manual: false,
      registration_date: registration_date ? new Date(registration_date) : new Date(),
      followup_date: followup_date ? new Date(followup_date) : null,
      dormancy_reason: dormancy_reason ? dormancy_reason.trim() : "",
      interest_level: interest_level || "Medium",
      escalation: escalation || "None",
      followup_status: followup_status || "Pending",
      user_source: "manually_added", // Distinguish manually added users
      created_at: new Date(),
      created_by: req.user?.email || "hr",
    };

    const result = await merchantUsersCol.insertOne(doc);
    await syncMerchantMetricsForPhone(normalizedPhone, name.trim(), role);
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
      merchant_status, merchant_type, registration_date,
      followup_date, dormancy_reason, interest_level, escalation, followup_status
    } = req.body;

    const $set = { updated_at: new Date() };
    if (name !== undefined) $set.name = name.trim();
    if (phone !== undefined) $set.phone = normalizePhone(phone);
    if (role !== undefined) $set.role = role;
    if (merchant_id !== undefined) $set.merchant_id = merchant_id;

    if (business_name !== undefined) $set.business_name = business_name.trim();
    if (category !== undefined) $set.category = category.trim();
    if (location !== undefined) $set.location = location.trim();
    if (sales_agent_id !== undefined) $set.sales_agent_id = sales_agent_id.trim();
    if (merchant_status !== undefined) {
      $set.merchant_status = merchant_status;
      // Mark as manually set so order-sync does not immediately override it back.
      // The flag is cleared automatically the moment a new order completes.
      $set.is_status_manual = true;
    }
    if (merchant_type !== undefined) $set.merchant_type = merchant_type;
    if (registration_date !== undefined) $set.registration_date = registration_date ? new Date(registration_date) : null;
    if (followup_date !== undefined) $set.followup_date = followup_date ? new Date(followup_date) : null;
    if (dormancy_reason !== undefined) $set.dormancy_reason = dormancy_reason.trim();
    if (interest_level !== undefined) $set.interest_level = interest_level;
    if (escalation !== undefined) $set.escalation = escalation;
    if (followup_status !== undefined) $set.followup_status = followup_status;

    const oldUser = await merchantUsersCol.findOne({ _id });
    if (!oldUser) return res.status(404).json({ success: false, error: "User not found" });

    const result = await merchantUsersCol.findOneAndUpdate(
      { _id },
      { $set },
      { returnDocument: "after" }
    );

    const updatedUser = result.value || result;
    if (!updatedUser) return res.status(404).json({ success: false, error: "User not found" });

    // Determine if we should preserve manually set status
    const statusWasManuallyChanged = merchant_status !== undefined || merchant_type !== undefined;

    // Recalculate metrics on updates to keep them consistent
    const oldNorm = normalizePhone(oldUser.phone);
    const newNorm = normalizePhone(updatedUser.phone);
    if (oldNorm !== newNorm) {
      // Recalculate metrics for the old phone as it no longer has these orders
      await syncMerchantMetricsForPhone(oldNorm);
    }
    await syncMerchantMetricsForPhone(newNorm, updatedUser.name, updatedUser.role, statusWasManuallyChanged);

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

    const phoneVariants = getPhoneVariants(user.phone);

    // Query orders as sender and receiver in parallel
    const [asSender, asReceiver] = await Promise.all([
      ordersCol.find({ sender_phone: { $in: phoneVariants } })
        .sort({ createdAt: -1 }).limit(200).toArray(),
      ordersCol.find({ receiver_phone: { $in: phoneVariants } })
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
      if (order.sender_phone) {
        const phone = normalizePhone(order.sender_phone);
        if (phone) {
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
            if (existing.role === "sender") {
              existing.role = "sender";
            }
          }
        }
      }

      // Process receiver
      if (order.receiver_phone) {
        const phone = normalizePhone(order.receiver_phone);
        if (phone) {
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
            if (existing.role === "sender") {
              existing.role = "both";
            }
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
      const senderOrders = uOrders.filter(o => o.sender_phone && normalizePhone(o.sender_phone) === phone);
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
        user_source: "existing_user", // Mark as existing user from orders
        created_at: userInfo.created_at,
        created_by: "hr_migration",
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
const syncMerchantMetricsForPhone = async (phone, nameHint = null, roleHint = null, preserveManualStatus = false) => {
  const normalizedPhone = normalizePhone(phone);
  if (!normalizedPhone) return null;

  const { merchantUsersCol, ordersCol } = collections;
  const phoneVariants = getPhoneVariants(phone);

  // 1. Fetch user by phone
  let merchant = await merchantUsersCol.findOne({ phone: { $in: phoneVariants } });

  // 2. Fetch all orders for this phone using variants
  const asSender = await ordersCol.find({ sender_phone: { $in: phoneVariants } }).toArray();
  const asReceiver = await ordersCol.find({ receiver_phone: { $in: phoneVariants } }).toArray();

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
    const computedStatus = metrics.merchant_status;
    const computedType   = metrics.merchant_type;

    // If HR manually set a re-engagement lead status (Contacted / Interested)
    // AND order activity would push it back to Dormant, preserve the HR status.
    // The flag is cleared once order activity moves the merchant to Active/Reactivated.
    const isHrReengagement =
      merchant.is_status_manual &&
      ["Contacted", "Interested"].includes(merchant.merchant_status) &&
      computedStatus === "Dormant";

    const finalStatus = isHrReengagement ? merchant.merchant_status : computedStatus;
    const finalType   = isHrReengagement ? merchant.merchant_type   : computedType;
    // Clear the manual flag once the merchant actually becomes Active/Reactivated via orders
    const clearManual = ["Active", "Reactivated"].includes(computedStatus);

    const updateFields = {
      role,
      merchant_status: finalStatus,
      merchant_type:   finalType,
      ...(clearManual ? { is_status_manual: false } : {}),
      registration_date: metrics.registration_date ? new Date(metrics.registration_date) : null,
      activation_date: metrics.activation_date ? new Date(metrics.activation_date) : null,
      reactivation_date: metrics.reactivation_date ? new Date(metrics.reactivation_date) : null,
      total_deliveries: metrics.total_deliveries,
      total_revenue: metrics.total_revenue,
      last_delivery_date: metrics.last_delivery_date ? new Date(metrics.last_delivery_date) : null,
      updated_at: new Date()
    };

    await merchantUsersCol.updateOne(
      { _id: merchant._id },
      { $set: updateFields }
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
      user_source: "existing_user", // Auto-created from orders (live sync)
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
