const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });
const { initDb, collections } = require("../config/db");
const { normalizePhone } = require("../utils/helpers");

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
    ? (firstCompletedOrder.createdAt || firstCompletedOrder.timestamp) : null;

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

  // ── Merchant Status: based on successful order activity ───────────────────
  if (completedOrders.length === 0) {
    // No successful orders at all — keep manual pre-sale status
    if (!["Not Contacted", "Contacted", "Interested"].includes(status)) {
      status = "Not Contacted";
    }
  } else {
    // There are successful orders — determine dormant vs active vs reactivated
    const mostRecentSuccessDate = new Date(last_delivery_date);

    if (mostRecentSuccessDate < sixMonthsAgo) {
      // No successful order in the past 6 months → Dormant
      status = "Dormant";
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

async function withRetry(fn, retries = 3, delayMs = 3000) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt === retries) throw err;
      console.log(`  ↺ Retry ${attempt}/${retries} after error: ${err.message}`);
      await new Promise(r => setTimeout(r, delayMs * attempt));
    }
  }
}

async function run() {
  try {
    const start = Date.now();
    await initDb();
    const { merchantUsersCol, ordersCol } = collections;

    console.log("=== 1. Normalizing Orders ===");
    console.log("Fetching orders...");
    const ordersCursor = ordersCol.find({
      $or: [
        { sender_phone: { $exists: true, $ne: null } },
        { receiver_phone: { $exists: true, $ne: null } }
      ]
    }).project({ _id: 1, sender_phone: 1, receiver_phone: 1 });

    const orderOps = [];
    let orderCount = 0;
    for await (const order of ordersCursor) {
      const normSender = order.sender_phone ? normalizePhone(order.sender_phone) : null;
      const normReceiver = order.receiver_phone ? normalizePhone(order.receiver_phone) : null;

      let needsUpdate = false;
      const updateDoc = {};

      if (normSender && normSender !== order.sender_phone) {
        updateDoc.sender_phone = normSender;
        needsUpdate = true;
      }
      if (normReceiver && normReceiver !== order.receiver_phone) {
        updateDoc.receiver_phone = normReceiver;
        needsUpdate = true;
      }

      if (needsUpdate) {
        orderOps.push({
          updateOne: {
            filter: { _id: order._id },
            update: { $set: updateDoc }
          }
        });
      }

      if (orderOps.length >= 500) {
        await withRetry(() => ordersCol.bulkWrite(orderOps));
        orderCount += orderOps.length;
        console.log(`Updated ${orderCount} orders...`);
        orderOps.length = 0;
      }
    }
    if (orderOps.length > 0) {
      await withRetry(() => ordersCol.bulkWrite(orderOps));
      orderCount += orderOps.length;
      console.log(`Updated ${orderCount} orders total.`);
    }

    console.log("\n=== 2. Merging & Normalizing Merchant Users ===");
    const merchants = await withRetry(() => merchantUsersCol.find({}).toArray());
    console.log(`Found ${merchants.length} total merchants.`);

    const groups = {}; // normPhone -> list of merchants
    for (const m of merchants) {
      const norm = normalizePhone(m.phone);
      if (!norm) continue;
      if (!groups[norm]) groups[norm] = [];
      groups[norm].push(m);
    }

    const bulkOps = [];

    for (const norm of Object.keys(groups)) {
      const list = groups[norm];

      if (list.length === 1) {
        // No collision. Check if we need to update phone to normalized version.
        const m = list[0];
        if (m.phone !== norm) {
          bulkOps.push({
            updateOne: {
              filter: { _id: m._id },
              update: { $set: { phone: norm } }
            }
          });
        }
      } else {
        // Collision! We must merge them.
        // Sort to determine primary
        list.sort((a, b) => {
          const aCC = a.created_by && a.created_by !== "system_live_sync" && a.created_by !== "hr_migration";
          const bCC = b.created_by && b.created_by !== "system_live_sync" && b.created_by !== "hr_migration";
          if (aCC && !bCC) return -1;
          if (!aCC && bCC) return 1;

          if (a.business_name && !b.business_name) return -1;
          if (!a.business_name && b.business_name) return 1;

          const dA = new Date(a.created_at || a.registration_date || 0);
          const dB = new Date(b.created_at || b.registration_date || 0);
          return dA - dB;
        });

        const primary = list[0];
        console.log(`[COLLISION] Merging ${list.length} duplicates into primary merchant: ${primary.name} (${norm})`);

        const mergedFields = { phone: norm };
        // Merge attributes from others
        for (let i = 1; i < list.length; i++) {
          const m = list[i];
          if (!primary.business_name && m.business_name) {
            primary.business_name = m.business_name;
            mergedFields.business_name = m.business_name;
          }
          if (!primary.category && m.category) {
            primary.category = m.category;
            mergedFields.category = m.category;
          }
          if (!primary.location && m.location) {
            primary.location = m.location;
            mergedFields.location = m.location;
          }
          if (!primary.sales_agent_id && m.sales_agent_id) {
            primary.sales_agent_id = m.sales_agent_id;
            mergedFields.sales_agent_id = m.sales_agent_id;
          }

          // Merge roles
          if (primary.role !== "call-center") {
            if (m.role === "call-center") {
              primary.role = "call-center";
              mergedFields.role = "call-center";
            } else if (primary.role !== m.role) {
              primary.role = "both";
              mergedFields.role = "both";
            }
          }

          // Merge dates (take oldest)
          const reg1 = primary.registration_date ? new Date(primary.registration_date) : null;
          const reg2 = m.registration_date ? new Date(m.registration_date) : null;
          if (reg2 && (!reg1 || reg2 < reg1)) {
            primary.registration_date = reg2;
            mergedFields.registration_date = reg2;
          }

          const created1 = primary.created_at ? new Date(primary.created_at) : null;
          const created2 = m.created_at ? new Date(m.created_at) : null;
          if (created2 && (!created1 || created2 < created1)) {
            primary.created_at = created2;
            mergedFields.created_at = created2;
          }

          // Delete the duplicate merchant
          bulkOps.push({
            deleteOne: {
              filter: { _id: m._id }
            }
          });
        }

        // Update primary
        bulkOps.push({
          updateOne: {
            filter: { _id: primary._id },
            update: { $set: mergedFields }
          }
        });
      }
    }

    if (bulkOps.length > 0) {
      console.log(`Executing ${bulkOps.length} user merge/normalize ops in bulk write...`);
      for (let i = 0; i < bulkOps.length; i += 500) {
        const batch = bulkOps.slice(i, i + 500);
        await withRetry(() => merchantUsersCol.bulkWrite(batch));
        console.log(`Processed ${i + batch.length} user operations...`);
      }
    }

    console.log("\n=== 3. Syncing Merchant Metrics ===");
    const totalMerchants = await merchantUsersCol.countDocuments();
    console.log(`Recalculating metrics for ${totalMerchants} merchants in batches of 100...`);

    const MERCHANT_BATCH = 100;
    let skip = 0;
    let totalModified = 0;
    let batchNum = 0;

    while (true) {
      const users = await withRetry(() =>
        merchantUsersCol
          .find({})
          .skip(skip)
          .limit(MERCHANT_BATCH)
          .project({ _id: 1, phone: 1, name: 1, merchant_status: 1, merchant_type: 1, registration_date: 1, created_at: 1, reactivation_date: 1 })
          .toArray()
      );

      if (users.length === 0) break;
      batchNum++;

      const phones = users.map(u => (u.phone || "").trim()).filter(Boolean);

      const batchOrders = phones.length > 0
        ? await withRetry(() =>
          ordersCol
            .find(
              { sender_phone: { $in: phones } },
              { projection: { sender_phone: 1, status: 1, price: 1, createdAt: 1, timestamp: 1 } }
            )
            .toArray()
          )
        : [];

      const ordersByPhone = {};
      for (const o of batchOrders) {
        const p = (o.sender_phone || "").trim();
        if (!p) continue;
        if (!ordersByPhone[p]) ordersByPhone[p] = [];
        ordersByPhone[p].push(o);
      }
      for (const p of Object.keys(ordersByPhone)) {
        ordersByPhone[p].sort((a, b) => {
          return new Date(a.createdAt || a.timestamp || 0) - new Date(b.createdAt || b.timestamp || 0);
        });
      }

      const metricOps = users.map(u => {
        const phone = (u.phone || "").trim();
        const uOrders = phone ? (ordersByPhone[phone] || []) : [];
        const metrics = calculateMerchantMetrics(u, uOrders);
        return {
          updateOne: {
            filter: { _id: u._id },
            update: {
              $set: {
                merchant_status: metrics.merchant_status,
                merchant_type: metrics.merchant_type,
                registration_date: metrics.registration_date ? new Date(metrics.registration_date) : null,
                activation_date: metrics.activation_date ? new Date(metrics.activation_date) : null,
                reactivation_date: metrics.reactivation_date ? new Date(metrics.reactivation_date) : null,
                total_deliveries: metrics.total_deliveries,
                total_revenue: metrics.total_revenue,
                last_delivery_date: metrics.last_delivery_date ? new Date(metrics.last_delivery_date) : null,
              }
            }
          }
        };
      });

      const result = await withRetry(() => merchantUsersCol.bulkWrite(metricOps));
      totalModified += result.modifiedCount;

      skip += MERCHANT_BATCH;
      const elapsed = ((Date.now() - start) / 1000).toFixed(1);
      console.log(`[Metrics Batch ${batchNum}] processed=${skip}/${totalMerchants}  modified=${totalModified}  elapsed=${elapsed}s`);
    }

    console.log(`\n✅ Database normalization & metrics sync complete in ${((Date.now() - start) / 1000).toFixed(2)}s`);
    process.exit(0);
  } catch (err) {
    console.error("Migration failed:", err);
    process.exit(1);
  }
}

run();
