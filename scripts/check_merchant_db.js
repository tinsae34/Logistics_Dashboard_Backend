const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });
const { initDb, collections } = require("../config/db");

async function check() {
  try {
    await initDb();
    const { merchantUsersCol, ordersCol } = collections;

    console.log("=== Database Check ===");

    // 1. Check indexes on merchant_users
    const indexes = await merchantUsersCol.indexes();
    console.log("\n📌 Current Indexes on merchant_users:");
    console.log(JSON.stringify(indexes, null, 2));

    // 2. Count total records
    const merchantCount = await merchantUsersCol.countDocuments();
    console.log(`\n📊 Total merchant users in DB: ${merchantCount}`);

    // 3. Count unique mini-app phone numbers in orders
    const miniAppOrdersCount = await ordersCol.countDocuments({
      sender_phone: { $exists: true, $ne: null, $ne: "" },
      source: { $in: ["mini_app", "mini-app"] }
    });
    console.log(`📋 Total mini-app orders in DB: ${miniAppOrdersCount}`);

    const uniquePhones = await ordersCol.distinct("sender_phone", {
      sender_phone: { $exists: true, $ne: null, $ne: "" },
      source: { $in: ["mini_app", "mini-app"] }
    });
    console.log(`👤 Unique phone numbers in mini-app orders: ${uniquePhones.length}`);

    // 4. Sample some merchant users
    const sample = await merchantUsersCol.find().limit(5).toArray();
    console.log("\n🔍 Sample Merchant Users:");
    console.log(JSON.stringify(sample, null, 2));

  } catch (error) {
    console.error("❌ Check failed:", error);
  } finally {
    process.exit(0);
  }
}

check();
