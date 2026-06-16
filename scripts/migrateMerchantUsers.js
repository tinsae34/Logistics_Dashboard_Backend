const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });
const { initDb, collections } = require("../config/db");

function generateMerchantId(role) {
  // Senders and "both" get MC- (Merchant Customer)
  // Receivers get CU- (Customer)
  const prefix = (role === "receiver") ? "CU" : "MC";
  const rand = Math.random().toString(36).substring(2, 7).toUpperCase();
  return `${prefix}-${rand}`;
}

async function run() {
  try {
    await initDb();
    const { ordersCol, merchantUsersCol } = collections;

    console.log("📡 Extracting user information from ALL orders in the orders collection...");
    const orders = await ordersCol.find({
      $or: [
        { sender_phone: { $exists: true, $ne: null, $ne: "" } },
        { receiver_phone: { $exists: true, $ne: null, $ne: "" } }
      ]
    }).toArray();
    console.log(`📋 Found ${orders.length} total orders.`);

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

    console.log(`👤 Extracted ${userMap.size} unique customer phone numbers.`);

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
          console.log(`📞 Updated ${userInfo.name} (${phone}) to call-center`);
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
        created_by: "migration_from_orders",
      };

      await merchantUsersCol.insertOne(merchantUser);
      if (isCallCenter) {
        console.log(`📞 Added ${userInfo.name} (${phone}) as call-center`);
      }
      insertedCount++;
    }

    console.log(`🎉 Migration completed successfully!`);
    console.log(`🔹 Newly migrated merchant users: ${insertedCount}`);
    console.log(`🔹 Updated to call-center: ${updatedCount}`);
    console.log(`🔹 Existing users skipped: ${skippedCount}`);

  } catch (error) {
    console.error("❌ Migration failed:", error);
  } finally {
    process.exit(0);
  }
}

run();
