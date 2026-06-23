const { collections } = require("../config/db");
const { ObjectId } = require("mongodb");
const { createNotification } = require("./notificationController");

function safeOid(id) {
  try { return ObjectId.isValid(id) ? new ObjectId(id) : null; } catch { return null; }
}

/**
 * Reactivation packages:
 *   A = 25% discount, first order only, no approval needed
 *   B = 50% discount, first order only, no approval needed
 *   C = 75% discount, first order only, REQUIRES team-leader approval
 *
 * Lifecycle: Pending Approval → Approved / Rejected → Active → Completed
 * "Completed" is set when the merchant's first reactivation order is confirmed delivered.
 */

// ── POST /api/reactivations ──────────────────────────────────────────────────
exports.createReactivation = async (req, res) => {
  try {
    const { reactivationsCol, merchantUsersCol, salesAgentsCol } = collections;
    const { merchant_id, package: pkg, notes } = req.body;

    if (!merchant_id || !pkg) {
      return res.status(400).json({ success: false, error: "merchant_id and package are required" });
    }
    if (!["A", "B", "C"].includes(pkg)) {
      return res.status(400).json({ success: false, error: "package must be A, B, or C" });
    }

    // Verify merchant is dormant
    const merchant = await merchantUsersCol.findOne({
      $or: [{ merchant_id }, { _id: safeOid(merchant_id) }]
    });
    if (!merchant) return res.status(404).json({ success: false, error: "Merchant not found" });
    if (merchant.merchant_status !== "Dormant") {
      return res.status(400).json({ success: false, error: "Reactivation is only for Dormant merchants" });
    }

    // Check no active reactivation exists for this merchant
    const active = await reactivationsCol.findOne({
      merchant_id: merchant.merchant_id,
      status: { $in: ["Pending Approval", "Approved", "Active"] }
    });
    if (active) {
      return res.status(409).json({ success: false, error: "An active reactivation offer already exists for this merchant" });
    }

    // Find agent profile by email
    const agent = await salesAgentsCol.findOne({ email: req.user.email });
    const agentId = agent?.agent_id || req.user.email;

    const discountMap = { A: 25, B: 50, C: 75 };
    const status = pkg === "C" ? "Pending Approval" : "Approved";

    const doc = {
      merchant_id: merchant.merchant_id,
      merchant_name: merchant.business_name || merchant.name,
      merchant_phone: merchant.phone,
      agent_id: agentId,
      agent_email: req.user.email,
      package: pkg,
      discount_percent: discountMap[pkg],
      status,                     // Pending Approval | Approved | Rejected | Active | Completed
      notes: notes?.trim() || "",
      first_order_used: false,    // true once the reactivation first order is delivered
      created_at: new Date(),
      updated_at: new Date(),
    };

    const result = await reactivationsCol.insertOne(doc);
    const insertedId = String(result.insertedId);

    // Notify team leaders if Package C
    if (pkg === "C") {
      // Find all team-leader users to notify
      const { usersCol } = collections;
      const leaders = await usersCol.find({ role: "team-leader" }).toArray();
      for (const leader of leaders) {
        await createNotification(String(leader._id), "APPROVAL_NEEDED", {
          title: "Package C Approval Required",
          message: `Agent ${req.user.email} has submitted a 75% reactivation offer for ${merchant.business_name || merchant.name}. Please review.`,
          reactivation_id: insertedId,
          merchant_id: merchant.merchant_id,
        });
      }
    }

    // Update merchant status to reflect offer is pending/active
    await merchantUsersCol.updateOne(
      { merchant_id: merchant.merchant_id },
      { $set: { active_reactivation_id: insertedId, updated_at: new Date() } }
    );

    res.status(201).json({ success: true, reactivation: { ...doc, _id: insertedId } });
  } catch (err) {
    console.error("createReactivation error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── GET /api/reactivations ───────────────────────────────────────────────────
exports.listReactivations = async (req, res) => {
  try {
    const { reactivationsCol } = collections;
    const { status, agent, page = 1, limit = 50 } = req.query;

    const filter = {};
    if (status && status !== "all") filter.status = status;

    // Scope to own reactivations for agents
    if (req.user.role === "sales-agent") {
      const { salesAgentsCol } = collections;
      const agent = await salesAgentsCol.findOne({ email: req.user.email });
      filter.agent_id = agent?.agent_id || req.user.email;
    } else if (agent && agent !== "all") {
      filter.agent_id = agent;
    }

    const skip = (Number(page) - 1) * Number(limit);
    const [reactivations, total] = await Promise.all([
      reactivationsCol.find(filter).sort({ created_at: -1 }).skip(skip).limit(Number(limit)).toArray(),
      reactivationsCol.countDocuments(filter),
    ]);

    const statusCounts = await reactivationsCol.aggregate([
      { $group: { _id: "$status", count: { $sum: 1 } } }
    ]).toArray();
    const statusSummary = {};
    statusCounts.forEach(s => { statusSummary[s._id] = s.count; });

    res.json({
      success: true,
      reactivations: reactivations.map(r => ({ ...r, _id: String(r._id) })),
      total,
      page: Number(page),
      status_summary: statusSummary,
    });
  } catch (err) {
    console.error("listReactivations error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── PUT /api/reactivations/:id/approve ───────────────────────────────────────
exports.approveReactivation = async (req, res) => {
  try {
    const { reactivationsCol, usersCol, salesAgentsCol } = collections;
    const _id = safeOid(req.params.id);
    if (!_id) return res.status(400).json({ success: false, error: "Invalid ID" });

    const reactivation = await reactivationsCol.findOne({ _id });
    if (!reactivation) return res.status(404).json({ success: false, error: "Reactivation not found" });
    if (reactivation.status !== "Pending Approval") {
      return res.status(400).json({ success: false, error: "Only Pending Approval reactivations can be approved" });
    }

    await reactivationsCol.updateOne({ _id }, {
      $set: {
        status: "Approved",
        approved_by: req.user.email,
        approved_at: new Date(),
        updated_at: new Date(),
      }
    });

    // Notify the agent
    const agent = await salesAgentsCol.findOne({ agent_id: reactivation.agent_id });
    if (agent) {
      const agentUser = await usersCol.findOne({ email: agent.email });
      if (agentUser) {
        await createNotification(String(agentUser._id), "REACTIVATION_APPROVED", {
          title: "Package C Approved ✅",
          message: `Your 75% reactivation offer for ${reactivation.merchant_name} has been approved by ${req.user.email}.`,
          reactivation_id: String(_id),
        });
      }
    }

    res.json({ success: true, message: "Reactivation approved" });
  } catch (err) {
    console.error("approveReactivation error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── PUT /api/reactivations/:id/reject ────────────────────────────────────────
exports.rejectReactivation = async (req, res) => {
  try {
    const { reactivationsCol, usersCol, salesAgentsCol } = collections;
    const _id = safeOid(req.params.id);
    if (!_id) return res.status(400).json({ success: false, error: "Invalid ID" });

    const reactivation = await reactivationsCol.findOne({ _id });
    if (!reactivation) return res.status(404).json({ success: false, error: "Reactivation not found" });

    await reactivationsCol.updateOne({ _id }, {
      $set: {
        status: "Rejected",
        rejected_by: req.user.email,
        rejected_at: new Date(),
        rejection_reason: req.body.reason || "",
        updated_at: new Date(),
      }
    });

    // Notify the agent
    const agent = await salesAgentsCol.findOne({ agent_id: reactivation.agent_id });
    if (agent) {
      const agentUser = await usersCol.findOne({ email: agent.email });
      if (agentUser) {
        await createNotification(String(agentUser._id), "REACTIVATION_REJECTED", {
          title: "Package C Rejected ❌",
          message: `Your 75% reactivation offer for ${reactivation.merchant_name} was rejected. Reason: ${req.body.reason || "No reason provided."}`,
          reactivation_id: String(_id),
        });
      }
    }

    res.json({ success: true, message: "Reactivation rejected" });
  } catch (err) {
    console.error("rejectReactivation error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── PUT /api/reactivations/:id/complete ──────────────────────────────────────
// Called when first order for reactivated merchant is confirmed delivered
exports.completeReactivation = async (req, res) => {
  try {
    const { reactivationsCol, merchantUsersCol } = collections;
    const _id = safeOid(req.params.id);
    if (!_id) return res.status(400).json({ success: false, error: "Invalid ID" });

    const reactivation = await reactivationsCol.findOne({ _id });
    if (!reactivation) return res.status(404).json({ success: false, error: "Reactivation not found" });

    await reactivationsCol.updateOne({ _id }, {
      $set: {
        status: "Completed",
        first_order_used: true,
        completed_at: new Date(),
        updated_at: new Date(),
      }
    });

    // Merchant becomes Reactivated (First Order Completed)
    await merchantUsersCol.updateOne(
      { merchant_id: reactivation.merchant_id },
      { $set: { merchant_status: "Reactivated (First Order Completed)", reactivation_date: new Date(), updated_at: new Date() } }
    );

    res.json({ success: true, message: "Reactivation completed — merchant is now Reactivated" });
  } catch (err) {
    console.error("completeReactivation error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};
