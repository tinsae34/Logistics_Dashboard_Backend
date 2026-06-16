const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });
const { initDb, collections } = require("../config/db");

/**
 * Script to add order_id to existing orders
 * Format: TO-XXXX (minimized, sequential)
 */

function generateOrderIdForSequence(sequence) {
    const sequenceNumber = String(sequence).padStart(4, "0");
    return `TO-${sequenceNumber}`;
}

async function run() {
    try {
        await initDb();
        const { ordersCol } = collections;

        console.log("🔍 Checking orders without order_id...");

        const ordersWithoutId = await ordersCol.find({
            order_id: { $exists: false }
        }).sort({ createdAt: 1, timestamp: 1, _id: 1 }).toArray();

        console.log(`📋 Found ${ordersWithoutId.length} orders without order_id`);

        if (ordersWithoutId.length === 0) {
            console.log("✅ All orders already have order_id!");
            return;
        }

        // Check highest existing order_id
        const existingOrders = await ordersCol.find({
            order_id: { $exists: true, $regex: "^TO-" }
        }).sort({ order_id: -1 }).limit(1).toArray();

        let startSequence = 1;
        if (existingOrders.length > 0) {
            const lastOrderId = existingOrders[0].order_id;
            const lastNumber = parseInt(lastOrderId.replace("TO-", ""), 10);
            startSequence = lastNumber + 1;
            console.log(`📊 Starting from sequence ${startSequence} (last: ${lastOrderId})`);
        }

        console.log(`\n� Assigning sequential order IDs...`);

        let totalUpdated = 0;
        let errors = 0;

        // Assign sequential IDs
        for (let i = 0; i < ordersWithoutId.length; i++) {
            const order = ordersWithoutId[i];
            const sequence = startSequence + i;
            const orderId = generateOrderIdForSequence(sequence);

            try {
                await ordersCol.updateOne(
                    { _id: order._id },
                    { $set: { order_id: orderId } }
                );
                totalUpdated++;

                if ((i + 1) % 100 === 0 || i === ordersWithoutId.length - 1) {
                    console.log(`   ✓ Updated ${i + 1}/${ordersWithoutId.length} orders`);
                }
            } catch (error) {
                console.error(`   ❌ Failed to update order ${order._id}:`, error.message);
                errors++;
            }
        }

        console.log(`\n🎉 Migration completed!`);
        console.log(`✅ Successfully updated: ${totalUpdated} orders`);
        if (errors > 0) {
            console.log(`❌ Failed updates: ${errors} orders`);
        }

        // Show sample of generated IDs
        console.log(`\n📋 Sample generated order_ids:`);
        const samples = await ordersCol
            .find({ order_id: { $exists: true } })
            .sort({ createdAt: -1 })
            .limit(5)
            .toArray();

        samples.forEach(order => {
            const date = order.createdAt || order.timestamp;
            console.log(`   ${order.order_id} - ${order.status} - ${new Date(date).toLocaleDateString()}`);
        });

    } catch (error) {
        console.error("❌ Migration failed:", error);
    } finally {
        process.exit(0);
    }
}

run();
