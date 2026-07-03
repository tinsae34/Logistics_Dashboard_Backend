const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });
const { initDb, collections } = require("../config/db");
const { normalizePhone } = require("../utils/helpers");

// Re-import syncMerchantMetricsForPhone from controllers
const { syncMerchantMetricsForPhone } = require("../controllers/merchantUserController");

async function run() {
  try {
    await initDb();
    const { merchantUsersCol, ordersCol } = collections;

    console.log("=== 1. Normalizing Orders ===");
    // Find all orders that have a sender_phone or receiver_phone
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
        await ordersCol.bulkWrite(orderOps);
        orderCount += orderOps.length;
        console.log(`Updated ${orderCount} orders...`);
        orderOps.length = 0;
      }
    }
    if (orderOps.length > 0) {
      await ordersCol.bulkWrite(orderOps);
      orderCount += orderOps.length;
      console.log(`Updated ${orderCount} orders total.`);
    }

    console.log("\n=== 2. Merging & Normalizing Merchant Users ===");
    const merchants = await merchantUsersCol.find({}).toArray();
    console.log(`Found ${merchants.length} total merchants.`);

    const phonesToSync = new Set();

    for (const m of merchants) {
      const phone = m.phone;
      const norm = normalizePhone(phone);
      phonesToSync.add(norm);

      if (phone === norm) {
        continue; // Already normalized
      }

      console.log(`Normalizing: "${phone}" -> "${norm}"`);

      // Check if there is already a merchant with the normalized phone number
      const existing = await merchantUsersCol.findOne({ phone: norm });
      if (existing) {
        console.log(`  [COLLISION] Merging duplicate "${phone}" into "${norm}"...`);
        // Merge attributes
        const mergedFields = {};
        if (!existing.business_name && m.business_name) {
          mergedFields.business_name = m.business_name;
        }
        if (!existing.category && m.category) {
          mergedFields.category = m.category;
        }
        if (!existing.location && m.location) {
          mergedFields.location = m.location;
        }
        if (!existing.sales_agent_id && m.sales_agent_id) {
          mergedFields.sales_agent_id = m.sales_agent_id;
        }
        
        // Merge roles
        let mergedRole = existing.role;
        if (existing.role !== "call-center" && m.role !== "call-center") {
          if (existing.role !== m.role) {
            mergedRole = "both";
          }
        } else if (existing.role === "call-center" || m.role === "call-center") {
          mergedRole = "call-center";
        }
        mergedFields.role = mergedRole;

        // Take older registration / creation date
        const reg1 = existing.registration_date ? new Date(existing.registration_date) : null;
        const reg2 = m.registration_date ? new Date(m.registration_date) : null;
        if (reg1 && reg2) {
          mergedFields.registration_date = reg1 < reg2 ? reg1 : reg2;
        } else if (reg2) {
          mergedFields.registration_date = reg2;
        }

        const created1 = existing.created_at ? new Date(existing.created_at) : null;
        const created2 = m.created_at ? new Date(m.created_at) : null;
        if (created1 && created2) {
          mergedFields.created_at = created1 < created2 ? created1 : created2;
        } else if (created2) {
          mergedFields.created_at = created2;
        }

        // Update the primary normalized user profile
        await merchantUsersCol.updateOne({ _id: existing._id }, { $set: mergedFields });

        // Delete the unnormalized duplicate user
        await merchantUsersCol.deleteOne({ _id: m._id });
        console.log(`  [COLLISION] Deleted duplicate merchant user _id: ${m._id}`);
      } else {
        // No collision, just update the phone number
        await merchantUsersCol.updateOne({ _id: m._id }, { $set: { phone: norm } });
        console.log(`  [UPDATE] Updated phone number of "${m.name}" to "${norm}"`);
      }
    }

    console.log("\n=== 3. Syncing Merchant Metrics ===");
    console.log(`Recalculating metrics for ${phonesToSync.size} unique merchants...`);
    let syncCount = 0;
    for (const phone of phonesToSync) {
      await syncMerchantMetricsForPhone(phone);
      syncCount++;
      if (syncCount % 100 === 0) {
        console.log(`Synced ${syncCount}/${phonesToSync.size} merchants...`);
      }
    }
    console.log(`Completed. Synced ${syncCount} merchants.`);
    process.exit(0);
  } catch (err) {
    console.error("Migration failed:", err);
    process.exit(1);
  }
}

run();
