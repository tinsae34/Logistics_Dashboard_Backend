const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });
const { initDb, collections } = require("../config/db");

/**
 * Script to assign call-center role to specific users
 */
async function run() {
    try {
        await initDb();
        const { merchantUsersCol } = collections;

        console.log("📞 Looking for users to assign call-center role...");

        // Define names to search for (case-insensitive)
        const callCenterNames = ["arsema", "eyu degu"];

        let updatedCount = 0;

        for (const searchName of callCenterNames) {
            const regex = new RegExp(searchName, "i");

            const users = await merchantUsersCol.find({
                name: regex
            }).toArray();

            console.log(`\n🔍 Found ${users.length} user(s) matching "${searchName}"`);

            for (const user of users) {
                if (user.role === "call-center") {
                    console.log(`   ✅ ${user.name} (${user.phone}) already has call-center role`);
                    continue;
                }

                const result = await merchantUsersCol.updateOne(
                    { _id: user._id },
                    {
                        $set: {
                            role: "call-center",
                            updated_at: new Date(),
                            updated_by: "call_center_assignment_script"
                        }
                    }
                );

                if (result.modifiedCount > 0) {
                    console.log(`   ✅ Updated ${user.name} (${user.phone}) to call-center role`);
                    updatedCount++;
                }
            }
        }

        console.log(`\n🎉 Assignment completed successfully!`);
        console.log(`🔹 Total users updated to call-center: ${updatedCount}`);

    } catch (error) {
        console.error("❌ Assignment failed:", error);
    } finally {
        process.exit(0);
    }
}

run();
