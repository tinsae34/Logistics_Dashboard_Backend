const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });
const { initDb, collections } = require("../config/db");

function generateMerchantId() {
  const prefix = "MC";
  const rand = Math.random().toString(36).substring(2, 7).toUpperCase();
  return `${prefix}-${rand}`;
}

async function run() {
  try {
    await initDb();
    const { ordersCol, merchantUsersCol } = collections;

    console.log("📡 Extracting mini app user information from the orders collection...");
    const orders = await ordersCol.find({ 
      sender_phone: { $exists: true, $ne: null, $ne: "" },
      source: { $in: ["mini_app", "mini-app"] }
    }).toArray();
    console.log(`📋 Found ${orders.length} total orders.`);

    const userMap = new Map();

    for (const order of orders) {
      const phone = order.sender_phone.trim();
      if (!phone) continue;

      const name = order.username || order.user_name || order.sender_name || "Mini App User";
      const createdAt = order.createdAt || order.timestamp || new Date();

      if (!userMap.has(phone)) {
        userMap.set(phone, {
          name,
          phone,
          created_at: new Date(createdAt),
        });
      } else {
        const existing = userMap.get(phone);
        if (existing.name === "Mini App User" && name !== "Mini App User") {
          existing.name = name;
        }
        const currentOrderDate = new Date(createdAt);
        if (currentOrderDate < existing.created_at) {
          existing.created_at = currentOrderDate;
        }
      }
    }

    console.log(`👤 Extracted ${userMap.size} unique customer phone numbers.`);

    let insertedCount = 0;
    let skippedCount = 0;

    for (const [phone, userInfo] of userMap.entries()) {
      const existingUser = await merchantUsersCol.findOne({ phone });

      if (existingUser) {
        skippedCount++;
        continue;
      }

      const merchantUser = {
        merchant_id: generateMerchantId(),
        name: userInfo.name.trim(),
        phone: userInfo.phone,
        role: "sender",
        created_at: userInfo.created_at,
        created_by: "migration_from_orders",
      };

      await merchantUsersCol.insertOne(merchantUser);
      insertedCount++;
    }

    console.log(`🎉 Migration completed successfully!`);
    console.log(`🔹 Newly migrated merchant users: ${insertedCount}`);
    console.log(`🔹 Existing users skipped: ${skippedCount}`);

  } catch (error) {
    console.error("❌ Migration failed:", error);
  } finally {
    process.exit(0);
  }
}

run();
