const { collections } = require("../config/db");
const { ObjectId } = require("mongodb");

function safeOid(id) {
  try { return ObjectId.isValid(id) ? new ObjectId(id) : null; } catch { return null; }
}

/**
 * Incentive model:
 * - Linked to a completed reactivation
 * - Amount is calculated from discount value or manual entry
 * - Status: Pending → Approved → Paid
 */

// ── GET /api/incentives ──────────────────────────────────────────────────────
exports.listIncentives = async (req, res) => {
  try {
    const { incentivesCol } = collections;
    const { status, agent, page = 1, limit = 50 } = req.query;

    const filter = {};
    if (status && status !== "all") filter.status = status;
    if (req.user.role === "sales-agent") {
      filter.agent_email = req.user.email;
    } else if (agent && agent !== "all") {
      filter.agent_id = agent;
    }

    const skip = (Number(page) - 1) * Number(limit);
    const [incentives, total] = await Promise.all([
      incentivesCol.find(filter).sort({ created_at: -1 }).skip(skip).limit(Number(limit)).toArray(),
      incentivesCol.countDocuments(filter),
    ]);

    const statusCounts = await incentivesCol.aggregate([
      { $group: { _id: "$status", count: { $sum: 1 } } }
    ]).toArray();
    const statusSummary = {};
    statusCounts.forEach(s => { statusSummary[s._id] = s.count; });

    res.json({
      success: true,
      incentives: incentives.map(i => ({ ...i, _id: String(i._id) })),
      total,
      page: Number(page),
      status_summary: statusSummary,
    });
  } catch (err) {
    console.error("listIncentives error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── POST /api/incentives ─────────────────────────────────────────────────────
exports.createIncentive = async (req, res) => {
  try {
    const { incentivesCol } = collections;
    const { agent_id, agent_name, agent_email, merchant_id, merchant_name,
      reactivation_id, package: pkg, amount, notes } = req.body;

    if (!agent_id || !merchant_id || !amount) {
      return res.status(400).json({ success: false, error: "agent_id, merchant_id, amount required" });
    }

    const doc = {
      agent_id,
      agent_name: agent_name || "",
      agent_email: agent_email || "",
      merchant_id,
      merchant_name: merchant_name || "",
      reactivation_id: reactivation_id || "",
      package: pkg || "A",
      amount: Number(amount),
      notes: notes?.trim() || "",
      status: "Pending",  // Pending | Approved | Paid
      created_at: new Date(),
      created_by: req.user?.email || "system",
    };

    const result = await incentivesCol.insertOne(doc);
    res.status(201).json({ success: true, incentive: { ...doc, _id: String(result.insertedId) } });
  } catch (err) {
    console.error("createIncentive error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── PUT /api/incentives/:id/approve ──────────────────────────────────────────
exports.approveIncentive = async (req, res) => {
  try {
    const { incentivesCol } = collections;
    const _id = safeOid(req.params.id);
    if (!_id) return res.status(400).json({ success: false, error: "Invalid ID" });

    const result = await incentivesCol.findOneAndUpdate(
      { _id, status: "Pending" },
      { $set: { status: "Approved", approved_by: req.user.email, approved_at: new Date(), updated_at: new Date() } },
      { returnDocument: "after" }
    );
    if (!result) return res.status(404).json({ success: false, error: "Incentive not found or already processed" });
    res.json({ success: true, incentive: { ...result, _id: String(result._id) } });
  } catch (err) {
    console.error("approveIncentive error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── PUT /api/incentives/:id/pay ───────────────────────────────────────────────
exports.payIncentive = async (req, res) => {
  try {
    const { incentivesCol } = collections;
    const _id = safeOid(req.params.id);
    if (!_id) return res.status(400).json({ success: false, error: "Invalid ID" });

    const result = await incentivesCol.findOneAndUpdate(
      { _id, status: "Approved" },
      { $set: { status: "Paid", paid_by: req.user.email, paid_at: new Date(), updated_at: new Date() } },
      { returnDocument: "after" }
    );
    if (!result) return res.status(404).json({ success: false, error: "Incentive not found or not yet approved" });
    res.json({ success: true, incentive: { ...result, _id: String(result._id) } });
  } catch (err) {
    console.error("payIncentive error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── GET /api/incentives/me ────────────────────────────────────────────────────
exports.getMyIncentives = async (req, res) => {
  try {
    const { incentivesCol } = collections;
    const items = await incentivesCol
      .find({ agent_email: req.user.email })
      .sort({ created_at: -1 })
      .limit(100)
      .toArray();

    const total_amount = items.reduce((s, i) => s + (i.amount || 0), 0);
    const paid_amount  = items.filter(i => i.status === "Paid").reduce((s, i) => s + (i.amount || 0), 0);

    res.json({
      success: true,
      incentives: items.map(i => ({ ...i, _id: String(i._id) })),
      summary: { total: items.length, total_amount, paid_amount, pending_amount: total_amount - paid_amount }
    });
  } catch (err) {
    console.error("getMyIncentives error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};
