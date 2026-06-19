const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });
const { initDb, collections } = require("../config/db");

/**
 * Script to fix call-center users by analyzing their order history
 * and assigning the correct role (sender/receiver/both)
 */

async function determineRoleFromOrders(phone) {
    const { ordersCol } = collections;

    // Check if user has sent orders
    const sentOrders = await ordersCol.countDocuments({
        sender_phone: { $regex: phone.replace(/^\+/, "\\+"), $options: "i" }
    });

    // Check if user has received orders
    const receivedOrders = await ordersCol.countDocuments({
        receiver_phone: { $regex: phone.replace(/^\+/, "\\+"), $options: "i" }
    });

    if (sentOrders > 0 && receivedOrders > 0) {
        return "both";
    } else if (sentOrders > 0) {
        return "sender";
    } else if (receivedOrders > 0) {
        return "receiver";
    } else {
        return "sender"; // Default to sender if no orders found
    }
}

async function run() {
    try {
        await initDb();
        const { merchantUsersCol } = collections;

        console.log("🔍 Looking for users with 'call-center' role...\n");

        // Find all users with call-center role
        const callCenterUsers = await merchantUsersCol.find({
            role: "call-center"
        }).toArray();

        console.log(`📋 Found ${callCenterUsers.length} user(s) with call-center role`);

        if (callCenterUsers.length === 0) {
            console.log("✅ No call-center users found!");
            return;
        }

        let updatedCount = 0;

        for (const user of callCenterUsers) {
            console.log(`\n📞 Analyzing: ${user.name} (${user.phone})`);

            // Determine actual role from order history
            const actualRole = await determineRoleFromOrders(user.phone);

            console.log(`   📊 Order analysis:`);

            // Get order counts for display
            const sentCount = await collections.ordersCol.countDocuments({
                sender_phone: { $regex: user.phone.replace(/^\+/, "\\+"), $options: "i" }
            });
            const receivedCount = await collections.ordersCol.countDocuments({
                receiver_phone: { $regex: user.phone.replace(/^\+/, "\\+"), $options: "i" }
            });

            console.log(`      Sent: ${sentCount} orders`);
            console.log(`      Received: ${receivedCount} orders`);
            console.log(`      → Determined role: ${actualRole}`);

            // Update user with correct role
            await merchantUsersCol.updateOne(
                { _id: user._id },
                {
                    $set: {
                        role: actualRole,
                        updated_at: new Date(),
                        updated_by: "fix_callcenter_roles_script"
                    }
                }
            );

            console.log(`   ✅ Updated role: "call-center" → "${actualRole}"`);
            updatedCount++;
        }

        console.log(`\n🎉 Completed!`);
        console.log(`✅ Updated ${updatedCount} user(s)`);

        // Show summary
        console.log(`\n📊 Current role distribution:`);
        const senders = await merchantUsersCol.countDocuments({ role: "sender" });
        const receivers = await merchantUsersCol.countDocuments({ role: "receiver" });
        const both = await merchantUsersCol.countDocuments({ role: "both" });
        const remaining = await merchantUsersCol.countDocuments({ role: "call-center" });

        console.log(`   Senders: ${senders}`);
        console.log(`   Receivers: ${receivers}`);
        console.log(`   Both: ${both}`);
        console.log(`   Call-center (remaining): ${remaining}`);

    } catch (error) {
        console.error("❌ Fix failed:", error);
    } finally {
        process.exit(0);
    }
}

run();
