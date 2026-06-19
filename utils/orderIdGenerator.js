/**
 * Order ID Generator Utility
 * Generates minimized order IDs in format: TO-XXXX
 * Example: TO-0001, TO-0002
 */

const { collections } = require("../config/db");

/**
 * Generate a unique order ID
 * Format: TO-XXXX (simple sequential)
 * @returns {Promise<string>} Generated order ID
 */
async function generateOrderId() {
    try {
        // Use aggregation to find the highest numeric order ID
        const result = await collections.ordersCol.aggregate([
            {
                $match: { order_id: { $regex: "^TO-\\d+$" } }
            },
            {
                $project: {
                    numericId: {
                        $toInt: { $substr: ["$order_id", 3, -1] }
                    }
                }
            },
            {
                $sort: { numericId: -1 }
            },
            {
                $limit: 1
            }
        ]).toArray();

        let nextNumber = 1;

        if (result.length > 0 && result[0].numericId) {
            nextNumber = result[0].numericId + 1;
        }

        const sequenceNumber = String(nextNumber).padStart(4, "0");
        return `TO-${sequenceNumber}`;

    } catch (error) {
        console.error("Error generating order ID:", error);
        // Fallback: use timestamp-based ID
        const timestamp = Date.now();
        const random = Math.floor(Math.random() * 1000);
        return `TO-${timestamp}${random}`;
    }
}

/**
 * Validate order ID format
 * @param {string} orderId - Order ID to validate
 * @returns {boolean} True if valid format
 */
function validateOrderId(orderId) {
    if (!orderId) return false;
    const pattern = /^TO-\d{4,}$/;
    return pattern.test(orderId);
}

module.exports = {
    generateOrderId,
    validateOrderId,
};
