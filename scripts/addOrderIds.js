const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });
const { initDb, collections } = require("../config/db");

/**
 * Script to add order_id to existing orders
 * Format: TO-XXXX (minimized, sequential)
 * Optimized for large datasets with batch processing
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

        // Count orders without order_id (fast)
        const countWithoutId = await ordersCol.countDocuments({
            order_id: { $exists: false }
        });

        console.log(`📋 Found ${countWithoutId} orders without order_id`);

        if (countWithoutId === 0) {
            console.log("✅ All orders already have order_id!");
            return;
        }

        // Check highest existing order_id
        console.log("📊 Checking existing order IDs...");
        const existingOrders = await ordersCol.find({
            order_id: { $exists: true, $regex: "^TO-" }
        }).sort({ order_id: -1 }).limit(1).toArray();

        let currentSequence = 1;
        if (existingOrders.length > 0) {
            const lastOrderId = existingOrders[0].order_id;
            const lastNumber = parseInt(lastOrderId.replace("TO-", ""), 10);
            currentSequence = lastNumber + 1;
            console.log(`📊 Starting from sequence ${currentSequence} (last: ${lastOrderId})`);
        }

        console.log(`\n🔄 Processing ${countWithoutId} orders in batches of 100...\n`);

        let totalUpdated = 0;
        let errors = 0;
        const batchSize = 100;

        // Process in batches
        while (true) {
            // Get batch of orders without order_id
            const batch = await ordersCol
                .find({ order_id: { $exists: false } })
                .sort({ createdAt: 1, timestamp: 1, _id: 1 })
                .limit(batchSize)
                .toArray();

            if (batch.length === 0) {
                break; // Done!
            }

            // Update batch
            for (const order of batch) {
                const orderId = generateOrderIdForSequence(currentSequence);

                try {
                    await ordersCol.updateOne(
                        { _id: order._id },
                        { $set: { order_id: orderId } }
                    );
                    currentSequence++;
                    totalUpdated++;
                } catch (error) {
                    console.error(`   ❌ Failed to update order ${order._id}:`, error.message);
                    errors++;
                    currentSequence++; // Skip this sequence to avoid duplicates
                }
            }

            // Progress update
            const progress = Math.round((totalUpdated / countWithoutId) * 100);
            console.log(`   ✓ Updated ${totalUpdated}/${countWithoutId} orders (${progress}%)`);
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
