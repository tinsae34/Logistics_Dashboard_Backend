const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });
const { initDb, collections } = require("../config/db");

function calculateMerchantMetrics(merchant, orders = []) {
  if (!merchant) return null;
  const now = new Date();
  const threeMonthsAgo = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);

  const completedOrders = orders.filter(
    o => o.status === "successful" || o.status === "delivered"
  );

  const total_deliveries = completedOrders.length;
  const total_revenue = completedOrders.reduce((sum, o) => sum + (Number(o.price) || 0), 0);

  const lastDeliveryOrder = completedOrders[completedOrders.length - 1];
  const last_delivery_date = lastDeliveryOrder
    ? (lastDeliveryOrder.createdAt || lastDeliveryOrder.timestamp) : null;

  const firstCompletedOrder = completedOrders[0];
  const activation_date = firstCompletedOrder
    ? (firstCompletedOrder.createdAt || firstCompletedOrder.timestamp) : null;

  const lastOrder = orders[orders.length - 1];
  const last_order_date = lastOrder
    ? (lastOrder.createdAt || lastOrder.timestamp) : null;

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
      let hasReactivation = false;
      let lastReactivationTime = null;

      for (let i = 0; i < orders.length; i++) {
        const currentOrderDate = new Date(orders[i].createdAt || orders[i].timestamp);
        const prevDate = i === 0 ? regDate : new Date(orders[i - 1].createdAt || orders[i - 1].timestamp);
        const gapDays = (currentOrderDate - prevDate) / (1000 * 60 * 60 * 24);
        if (gapDays >= 90) {
          hasReactivation = true;
          lastReactivationTime = currentOrderDate;
        }
      }

      if (hasReactivation) {
        reactivation_date = lastReactivationTime;
        const lastOrderDateObj2 = new Date(lastOrder.createdAt || lastOrder.timestamp);
        if (lastOrderDateObj2.getTime() === lastReactivationTime.getTime()) {
          status = "Reactivated (First Order Completed)";
          type = "Reactivated Merchant";
        } else {
          status = "Active";
          type = "Reactivated Merchant";
        }
      } else {
        status = orders.length === 1 ? "Activated" : "Active";
        type = regDate < threeMonthsAgo ? "Historical Merchant" : "New Merchant";
      }
    }
  } else {
    if (!["Not Contacted", "Contacted", "Interested"].includes(status)) {
      status = "Not Contacted";
    }
    type = regDate < threeMonthsAgo ? "Historical Merchant" : "New Merchant";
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

async function run() {
  try {
    const start = Date.now();
    await initDb();
    const { merchantUsersCol, ordersCol } = collections;

    // ── Step 1: Build phone → orders map using a cursor (batched, avoids OOM) ──
    console.log("Building phone→orders map using cursor (batched)...");
    const ordersByPhone = {};
    const BATCH_SIZE = 500;

    const cursor = ordersCol.find(
      { sender_phone: { $exists: true, $ne: null, $ne: "" } },
      { projection: { sender_phone: 1, status: 1, price: 1, createdAt: 1, timestamp: 1 } }
    ).batchSize(BATCH_SIZE);

    let orderCount = 0;
    for await (const order of cursor) {
      const phone = (order.sender_phone || "").trim();
      if (!phone) continue;
      if (!ordersByPhone[phone]) ordersByPhone[phone] = [];
      ordersByPhone[phone].push(order);
      orderCount++;
    }
    console.log(`Mapped ${orderCount} orders across ${Object.keys(ordersByPhone).length} unique phones.`);

    // Sort each phone's orders chronologically
    for (const phone of Object.keys(ordersByPhone)) {
      ordersByPhone[phone].sort((a, b) => {
        const dA = new Date(a.createdAt || a.timestamp || 0);
        const dB = new Date(b.createdAt || b.timestamp || 0);
        return dA - dB;
      });
    }

    // ── Step 2: Process merchants in batches ─────────────────────────────────
    console.log("Fetching and processing merchant users in batches...");
    const MERCHANT_BATCH = 500;
    let skip = 0;
    let totalMatched = 0;
    let totalModified = 0;

    // eslint-disable-next-line no-constant-condition
    while (true) {
      const users = await merchantUsersCol
        .find({})
        .skip(skip)
        .limit(MERCHANT_BATCH)
        .toArray();

      if (users.length === 0) break;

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

      const result = await merchantUsersCol.bulkWrite(bulkOps);
      totalMatched += result.matchedCount;
      totalModified += result.modifiedCount;

      skip += MERCHANT_BATCH;
      console.log(`Progress: ${skip} processed — matched=${totalMatched}, modified=${totalModified}`);
    }

    console.log(`\n✅ Migration complete in ${((Date.now() - start) / 1000).toFixed(2)}s`);
    console.log(`   Total matched: ${totalMatched} | Total modified: ${totalModified}`);
    process.exit(0);
  } catch (err) {
    console.error("Migration failed:", err.message);
    process.exit(1);
  }
}

run();
