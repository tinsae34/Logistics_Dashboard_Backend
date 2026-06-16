const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });
const { initDb, collections } = require("../config/db");

/**
 * Script to check migration status and show statistics
 */
async function run() {
    try {
        await initDb();
        const { ordersCol, merchantUsersCol } = collections;

        console.log("📊 Checking Migration Status...\n");

        // Count orders
        const totalOrders = await ordersCol.countDocuments();
        const ordersWithSender = await ordersCol.countDocuments({
            sender_phone: { $exists: true, $ne: null, $ne: "" }
        });
        const ordersWithReceiver = await ordersCol.countDocuments({
            receiver_phone: { $exists: true, $ne: null, $ne: "" }
        });

        console.log("📦 Orders Collection:");
        console.log(`   Total orders: ${totalOrders}`);
        console.log(`   Orders with sender_phone: ${ordersWithSender}`);
        console.log(`   Orders with receiver_phone: ${ordersWithReceiver}`);

        // Count unique phones in orders
        const senderPhones = await ordersCol.distinct("sender_phone", {
            sender_phone: { $exists: true, $ne: null, $ne: "" }
        });
        const receiverPhones = await ordersCol.distinct("receiver_phone", {
            receiver_phone: { $exists: true, $ne: null, $ne: "" }
        });
        const allPhones = new Set([...senderPhones, ...receiverPhones]);

        console.log(`\n📱 Unique Phone Numbers in Orders:`);
        console.log(`   Unique sender phones: ${senderPhones.length}`);
        console.log(`   Unique receiver phones: ${receiverPhones.length}`);
        console.log(`   Total unique phones: ${allPhones.size}`);

        // Count merchant users
        const totalUsers = await merchantUsersCol.countDocuments();
        const senders = await merchantUsersCol.countDocuments({ role: "sender" });
        const receivers = await merchantUsersCol.countDocuments({ role: "receiver" });
        const both = await merchantUsersCol.countDocuments({ role: "both" });
        const callCenter = await merchantUsersCol.countDocuments({ role: "call-center" });

        console.log(`\n👥 Merchant Users Collection:`);
        console.log(`   Total users: ${totalUsers}`);
        console.log(`   Senders: ${senders}`);
        console.log(`   Receivers: ${receivers}`);
        console.log(`   Both: ${both}`);
        console.log(`   Call Center: ${callCenter}`);

        // Migration progress
        const migrationPercentage = totalUsers > 0
            ? Math.round((totalUsers / allPhones.size) * 100)
            : 0;

        console.log(`\n📈 Migration Progress:`);
        console.log(`   ${migrationPercentage}% of unique phones have been migrated`);
        console.log(`   ${allPhones.size - totalUsers} users remaining to migrate`);

        // Check for call-center candidates
        console.log(`\n📞 Call Center Users:`);
        const callCenterUsers = await merchantUsersCol.find({
            role: "call-center"
        }).toArray();

        if (callCenterUsers.length > 0) {
            callCenterUsers.forEach(u => {
                console.log(`   ✅ ${u.name} (${u.phone})`);
            });
        } else {
            console.log(`   ⚠️  No call-center users found`);

            // Search for potential candidates
            const candidates = await merchantUsersCol.find({
                $or: [
                    { name: /arsema/i },
                    { name: /eyu degu/i }
                ]
            }).toArray();

            if (candidates.length > 0) {
                console.log(`\n   🔍 Potential candidates found (not yet assigned call-center role):`);
                candidates.forEach(u => {
                    console.log(`      ${u.name} (${u.phone}) - Current role: ${u.role}`);
                });
                console.log(`\n   💡 Run: node scripts/assignCallCenterRole.js`);
            }
        }

        // Check for unmigrated special users in orders
        console.log(`\n🔍 Checking for Arsema/Eyu Degu in orders...`);
        const specialOrders = await ordersCol.find({
            $or: [
                { username: /arsema/i },
                { user_name: /arsema/i },
                { sender_name: /arsema/i },
                { username: /eyu degu/i },
                { user_name: /eyu degu/i },
                { sender_name: /eyu degu/i }
            ]
        }).toArray();

        if (specialOrders.length > 0) {
            const specialPhones = new Set();
            specialOrders.forEach(o => {
                if (o.sender_phone) specialPhones.add(o.sender_phone);
                if (o.receiver_phone) specialPhones.add(o.receiver_phone);
            });

            console.log(`   Found ${specialOrders.length} orders from special users`);
            console.log(`   Phone numbers: ${Array.from(specialPhones).join(", ")}`);

            // Check if these phones are in merchant_users
            for (const phone of specialPhones) {
                const user = await merchantUsersCol.findOne({ phone });
                if (user) {
                    console.log(`   ✅ ${phone} is in merchant_users as "${user.role}"`);
                } else {
                    console.log(`   ⚠️  ${phone} NOT YET MIGRATED`);
                }
            }
        } else {
            console.log(`   No orders found from special users`);
        }

        console.log(`\n✅ Status check completed!`);

    } catch (error) {
        console.error("❌ Status check failed:", error);
    } finally {
        process.exit(0);
    }
}

run();
