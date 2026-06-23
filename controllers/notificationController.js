const { collections } = require("../config/db");

/**
 * Create an in-app notification for a specific user.
 * Called internally by other controllers — not directly by a route.
 *
 * @param {string} userId   - The recipient's user _id string (from JWT)
 * @param {string} type     - Notification type key (e.g. "APPROVAL_NEEDED", "REACTIVATION_DONE")
 * @param {object} data     - Arbitrary payload for display (title, message, ref id …)
 */
async function createNotification(userId, type, data = {}) {
  try {
    const { notificationsCol } = collections;
    if (!notificationsCol) return; // guard during startup
    await notificationsCol.insertOne({
      user_id: String(userId),
      type,
      data,
      is_read: false,
      created_at: new Date(),
    });
  } catch (err) {
    console.error("createNotification error:", err.message);
  }
}

// ── GET /api/notifications ─────────────────────────────────────────────────
exports.getNotifications = async (req, res) => {
  try {
    const { notificationsCol } = collections;
    const userId = String(req.user.userId);
    const unreadOnly = req.query.unread === "true";

    const filter = { user_id: userId };
    if (unreadOnly) filter.is_read = false;

    const items = await notificationsCol
      .find(filter)
      .sort({ created_at: -1 })
      .limit(50)
      .toArray();

    const unreadCount = await notificationsCol.countDocuments({ user_id: userId, is_read: false });

    res.json({ success: true, notifications: items.map(n => ({ ...n, _id: String(n._id) })), unread_count: unreadCount });
  } catch (err) {
    console.error("getNotifications error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── PUT /api/notifications/:id/read ──────────────────────────────────────────
exports.markRead = async (req, res) => {
  try {
    const { notificationsCol } = collections;
    const { ObjectId } = require("mongodb");
    const userId = String(req.user.userId);

    let filter;
    if (req.params.id === "all") {
      filter = { user_id: userId };
    } else {
      const oid = ObjectId.isValid(req.params.id) ? new ObjectId(req.params.id) : null;
      if (!oid) return res.status(400).json({ success: false, error: "Invalid ID" });
      filter = { _id: oid, user_id: userId };
    }

    await notificationsCol.updateMany(filter, { $set: { is_read: true } });
    res.json({ success: true });
  } catch (err) {
    console.error("markRead error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

module.exports = { ...exports, createNotification };
