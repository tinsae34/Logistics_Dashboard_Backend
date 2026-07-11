const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });
const { initDb, collections } = require("../config/db");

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

    // ── Step 1: Get total merchant count ────────────────────────────────────
    const totalMerchants = await merchantUsersCol.countDocuments();
    console.log(`Total merchants to process: ${totalMerchants}`);

    // ── Step 2: Process merchants in batches of 100 ─────────────────────────
    // For each batch, fetch only their orders (bounded $in query)
    const MERCHANT_BATCH = 100;
    const ORDER_FETCH_LIMIT = 200; // per phone at most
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

      // Fetch orders for this batch of phones (bounded, never all orders at once)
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

      // Group by phone
      const ordersByPhone = {};
      for (const o of batchOrders) {
        const p = (o.sender_phone || "").trim();
        if (!p) continue;
        if (!ordersByPhone[p]) ordersByPhone[p] = [];
        ordersByPhone[p].push(o);
      }
      // Sort chronologically
      for (const p of Object.keys(ordersByPhone)) {
        ordersByPhone[p].sort((a, b) => {
          return new Date(a.createdAt || a.timestamp || 0) - new Date(b.createdAt || b.timestamp || 0);
        });
      }

      // Calculate and bulkWrite metrics
      const bulkOps = users.map(u => {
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

      const result = await withRetry(() => merchantUsersCol.bulkWrite(bulkOps));
      totalModified += result.modifiedCount;

      skip += MERCHANT_BATCH;
      const elapsed = ((Date.now() - start) / 1000).toFixed(1);
      console.log(`[Batch ${batchNum}] processed=${skip}/${totalMerchants}  modified=${totalModified}  elapsed=${elapsed}s`);
    }

    console.log(`\n✅ Migration complete in ${((Date.now() - start) / 1000).toFixed(2)}s`);
    console.log(`   Total modified: ${totalModified} / ${totalMerchants}`);
    process.exit(0);
  } catch (err) {
    console.error("Migration failed:", err.message);
    process.exit(1);
  }
}

run();
