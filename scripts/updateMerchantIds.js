const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });
const { initDb, collections } = require("../config/db");

/**
 * Script to update merchant_id based on role
 * - Senders/Both/Call-Center → MC-XXXXX (Merchant Customer)
 * - Receivers → CU-XXXXX (Customer)
 */

function generateMerchantId(role) {
    const prefix = (role === "receiver") ? "CU" : "MC";
    const rand = Math.random().toString(36).substring(2, 7).toUpperCase();
    return `${prefix}-${rand}`;
}

async function run() {
    try {
        await initDb();
        const { merchantUsersCol } = collections;

        console.log("🔍 Checking users with incorrect ID prefixes...\n");

        // Find receivers with MC- IDs
        const receiversWithMC = await merchantUsersCol.find({
            role: "receiver",
            merchant_id: { $regex: "^MC-" }
        }).toArray();

        // Find senders/both/call-center with CU- IDs
        const sendersWithCU = await merchantUsersCol.find({
            role: { $in: ["sender", "both", "call-center"] },
            merchant_id: { $regex: "^CU-" }
        }).toArray();

        console.log(`📊 Found:`);
        console.log(`   ${receiversWithMC.length} receivers with MC- IDs (should be CU-)`);
        console.log(`   ${sendersWithCU.length} senders/both/call-center with CU- IDs (should be MC-)`);

        if (receiversWithMC.length === 0 && sendersWithCU.length === 0) {
            console.log("\n✅ All users have correct ID prefixes!");
            return;
        }

        let updatedCount = 0;

        // Update receivers: MC- → CU-
        console.log(`\n🔄 Updating receivers to CU- prefix...`);
        for (const user of receiversWithMC) {
            const newId = generateMerchantId("receiver");
            await merchantUsersCol.updateOne(
                { _id: user._id },
                {
                    $set: {
                        merchant_id: newId,
                        updated_at: new Date(),
                        updated_by: "id_prefix_update_script"
                    }
                }
            );
            console.log(`   ✓ ${user.name} (${user.phone}): ${user.merchant_id} → ${newId}`);
            updatedCount++;
        }

        // Update senders/both/call-center: CU- → MC-
        if (sendersWithCU.length > 0) {
            console.log(`\n🔄 Updating senders/both/call-center to MC- prefix...`);
            for (const user of sendersWithCU) {
                const newId = generateMerchantId(user.role);
                await merchantUsersCol.updateOne(
                    { _id: user._id },
                    {
                        $set: {
                            merchant_id: newId,
                            updated_at: new Date(),
                            updated_by: "id_prefix_update_script"
                        }
                    }
                );
                console.log(`   ✓ ${user.name} (${user.phone}): ${user.merchant_id} → ${newId}`);
                updatedCount++;
            }
        }

        console.log(`\n🎉 Update completed!`);
        console.log(`✅ Updated ${updatedCount} users`);

        // Show current distribution
        console.log(`\n📊 Current ID distribution:`);
        const mcCount = await merchantUsersCol.countDocuments({ merchant_id: { $regex: "^MC-" } });
        const cuCount = await merchantUsersCol.countDocuments({ merchant_id: { $regex: "^CU-" } });
        console.log(`   MC- (Merchant): ${mcCount}`);
        console.log(`   CU- (Customer): ${cuCount}`);

    } catch (error) {
        console.error("❌ Update failed:", error);
    } finally {
        process.exit(0);
    }
}

run();
