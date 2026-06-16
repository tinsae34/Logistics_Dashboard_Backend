const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });
const { initDb, collections } = require("../config/db");

/**
 * Script to rename Arsema and Eyu Degu users to "callcenter"
 */

async function run() {
    try {
        await initDb();
        const { merchantUsersCol } = collections;

        console.log("🔍 Looking for Arsema and Eyu Degu users...\n");

        // Find users with names containing "arsema" or "eyu degu"
        const users = await merchantUsersCol.find({
            $or: [
                { name: /arsema/i },
                { name: /eyu degu/i },
                { name: /eyudegu/i }
            ]
        }).toArray();

        console.log(`📋 Found ${users.length} user(s)`);

        if (users.length === 0) {
            console.log("✅ No users found to rename!");
            return;
        }

        let renamedCount = 0;

        for (const user of users) {
            if (user.name.toLowerCase() === "callcenter") {
                console.log(`   ⏭️  ${user.name} (${user.phone}) - Already named "callcenter"`);
                continue;
            }

            console.log(`   ✓ Renaming: "${user.name}" → "callcenter" (${user.phone})`);

            await merchantUsersCol.updateOne(
                { _id: user._id },
                {
                    $set: {
                        name: "callcenter",
                        updated_at: new Date(),
                        updated_by: "rename_callcenter_script"
                    }
                }
            );
            renamedCount++;
        }

        console.log(`\n🎉 Completed!`);
        console.log(`✅ Renamed ${renamedCount} user(s) to "callcenter"`);

        // Show callcenter users
        const callcenterUsers = await merchantUsersCol.find({
            name: "callcenter"
        }).toArray();

        console.log(`\n📞 All "callcenter" users:`);
        callcenterUsers.forEach(u => {
            console.log(`   - ${u.phone} (Role: ${u.role}, ID: ${u.merchant_id})`);
        });

    } catch (error) {
        console.error("❌ Rename failed:", error);
    } finally {
        process.exit(0);
    }
}

run();
