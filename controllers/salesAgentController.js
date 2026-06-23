const { collections } = require("../config/db");
const { ObjectId } = require("mongodb");

function safeOid(id) {
  try { return ObjectId.isValid(id) ? new ObjectId(id) : null; } catch { return null; }
}

function generateAgentId() {
  const rand = Math.random().toString(36).substring(2, 7).toUpperCase();
  return `AGT-${rand}`;
}

// ── GET /api/agents ─────────────────────────────────────────────────────────
exports.listAgents = async (req, res) => {
  try {
    const { salesAgentsCol, merchantUsersCol } = collections;
    const { search, page = 1, limit = 50 } = req.query;

    const filter = {};
    if (search) {
      const re = { $regex: search, $options: "i" };
      filter.$or = [{ name: re }, { phone: re }, { agent_id: re }, { email: re }];
    }

    const skip = (Number(page) - 1) * Number(limit);
    const [agents, total] = await Promise.all([
      salesAgentsCol.find(filter).sort({ created_at: -1 }).skip(skip).limit(Number(limit)).toArray(),
      salesAgentsCol.countDocuments(filter),
    ]);

    // Attach live merchant count per agent
    const agentIds = agents.map(a => a.agent_id).filter(Boolean);
    const merchantCounts = agentIds.length > 0
      ? await merchantUsersCol.aggregate([
          { $match: { sales_agent_id: { $in: agentIds } } },
          { $group: { _id: "$sales_agent_id", count: { $sum: 1 } } }
        ]).toArray()
      : [];
    const countMap = {};
    merchantCounts.forEach(m => { countMap[m._id] = m.count; });

    const enriched = agents.map(a => ({
      ...a,
      _id: String(a._id),
      assigned_merchants_count: countMap[a.agent_id] || 0,
    }));

    res.json({ success: true, agents: enriched, total, page: Number(page) });
  } catch (err) {
    console.error("listAgents error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── POST /api/agents ─────────────────────────────────────────────────────────
exports.createAgent = async (req, res) => {
  try {
    const { salesAgentsCol } = collections;
    const { name, phone, email, role = "agent" } = req.body;

    if (!name || !phone) {
      return res.status(400).json({ success: false, error: "name and phone are required" });
    }

    const doc = {
      agent_id: generateAgentId(),
      name: name.trim(),
      phone: phone.trim(),
      email: email ? email.trim().toLowerCase() : "",
      role, // "agent" | "team-leader"
      total_calls_made: 0,
      total_merchants_contacted: 0,
      total_reactivations: 0,
      total_new_merchants: 0,
      total_active_merchants: 0,
      performance_score: 0,
      created_at: new Date(),
      created_by: req.user?.email || "admin",
    };

    const result = await salesAgentsCol.insertOne(doc);
    res.status(201).json({ success: true, agent: { ...doc, _id: String(result.insertedId) } });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ success: false, error: "Agent ID conflict — try again." });
    console.error("createAgent error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── PUT /api/agents/:id ───────────────────────────────────────────────────────
exports.updateAgent = async (req, res) => {
  try {
    const { salesAgentsCol } = collections;
    const _id = safeOid(req.params.id);
    if (!_id) return res.status(400).json({ success: false, error: "Invalid agent ID" });

    const allowed = ["name", "phone", "email", "role", "total_calls_made",
      "total_merchants_contacted", "total_reactivations", "total_new_merchants",
      "total_active_merchants", "performance_score"];
    const $set = { updated_at: new Date() };
    allowed.forEach(k => { if (req.body[k] !== undefined) $set[k] = req.body[k]; });

    const result = await salesAgentsCol.findOneAndUpdate({ _id }, { $set }, { returnDocument: "after" });
    if (!result) return res.status(404).json({ success: false, error: "Agent not found" });
    res.json({ success: true, agent: { ...result, _id: String(result._id) } });
  } catch (err) {
    console.error("updateAgent error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── DELETE /api/agents/:id ────────────────────────────────────────────────────
exports.deleteAgent = async (req, res) => {
  try {
    const { salesAgentsCol } = collections;
    const _id = safeOid(req.params.id);
    if (!_id) return res.status(400).json({ success: false, error: "Invalid agent ID" });

    const result = await salesAgentsCol.deleteOne({ _id });
    if (result.deletedCount === 0) return res.status(404).json({ success: false, error: "Agent not found" });
    res.json({ success: true });
  } catch (err) {
    console.error("deleteAgent error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── GET /api/agents/:id/stats ─────────────────────────────────────────────────
exports.getAgentStats = async (req, res) => {
  try {
    const { salesAgentsCol, merchantUsersCol, reactivationsCol } = collections;
    const _id = safeOid(req.params.id);
    if (!_id) return res.status(400).json({ success: false, error: "Invalid agent ID" });

    const agent = await salesAgentsCol.findOne({ _id });
    if (!agent) return res.status(404).json({ success: false, error: "Agent not found" });

    const threeMonthsAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);

    const [merchants, reactivations] = await Promise.all([
      merchantUsersCol.find({ sales_agent_id: agent.agent_id }).toArray(),
      reactivationsCol.find({ agent_id: agent.agent_id }).toArray(),
    ]);

    const activeMerchants = merchants.filter(m => m.merchant_status === "Active").length;
    const completedReactivations = reactivations.filter(r => r.status === "Completed").length;
    const pendingApprovals = reactivations.filter(r => r.status === "Pending Approval").length;

    // Weighted performance score (max 100)
    const score = Math.min(100, Math.round(
      (agent.total_calls_made * 0.1) +
      (agent.total_merchants_contacted * 0.3) +
      (completedReactivations * 20) +
      (agent.total_new_merchants * 15) +
      (activeMerchants * 10)
    ));

    res.json({
      success: true,
      agent: { ...agent, _id: String(agent._id) },
      stats: {
        total_assigned_merchants: merchants.length,
        active_merchants: activeMerchants,
        completed_reactivations: completedReactivations,
        pending_approvals: pendingApprovals,
        performance_score: score,
        reactivations_breakdown: {
          package_a: reactivations.filter(r => r.package === "A").length,
          package_b: reactivations.filter(r => r.package === "B").length,
          package_c: reactivations.filter(r => r.package === "C").length,
        }
      }
    });
  } catch (err) {
    console.error("getAgentStats error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── GET /api/agents/me/dashboard ──────────────────────────────────────────────
exports.getMyDashboard = async (req, res) => {
  try {
    const { salesAgentsCol, merchantUsersCol, reactivationsCol, leadsCol } = collections;
    const userEmail = req.user.email;

    const agent = await salesAgentsCol.findOne({ email: userEmail });
    if (!agent) return res.status(404).json({ success: false, error: "Agent profile not found" });

    const [merchants, reactivations, leads] = await Promise.all([
      merchantUsersCol.find({ sales_agent_id: agent.agent_id }).sort({ created_at: -1 }).limit(20).toArray(),
      reactivationsCol.find({ agent_id: agent.agent_id }).sort({ created_at: -1 }).limit(20).toArray(),
      leadsCol.find({ assigned_agent_id: agent.agent_id }).sort({ created_at: -1 }).limit(20).toArray(),
    ]);

    const activeMerchants = merchants.filter(m => m.merchant_status === "Active").length;
    const dormantMerchants = merchants.filter(m => m.merchant_status === "Dormant").length;
    const completedReactivations = reactivations.filter(r => r.status === "Completed").length;
    const score = Math.min(100, Math.round(
      (agent.total_calls_made * 0.1) +
      (agent.total_merchants_contacted * 0.3) +
      (completedReactivations * 20) +
      (agent.total_new_merchants * 15) +
      (activeMerchants * 10)
    ));

    res.json({
      success: true,
      agent: { ...agent, _id: String(agent._id) },
      summary: {
        total_assigned_merchants: merchants.length,
        active_merchants: activeMerchants,
        dormant_merchants: dormantMerchants,
        total_leads: leads.length,
        completed_reactivations: completedReactivations,
        pending_approvals: reactivations.filter(r => r.status === "Pending Approval").length,
        performance_score: score,
      },
      recent_merchants: merchants.slice(0, 10).map(m => ({ ...m, _id: String(m._id) })),
      recent_reactivations: reactivations.slice(0, 10).map(r => ({ ...r, _id: String(r._id) })),
      recent_leads: leads.slice(0, 10).map(l => ({ ...l, _id: String(l._id) })),
    });
  } catch (err) {
    console.error("getMyDashboard error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── GET /api/agents/team-dashboard (Team Leader view) ────────────────────────
exports.getTeamDashboard = async (req, res) => {
  try {
    const { salesAgentsCol, merchantUsersCol, reactivationsCol } = collections;

    const [agents, allReactivations] = await Promise.all([
      salesAgentsCol.find({}).toArray(),
      reactivationsCol.find({}).sort({ created_at: -1 }).toArray(),
    ]);

    const agentIds = agents.map(a => a.agent_id);
    const merchantsByAgent = {};
    if (agentIds.length > 0) {
      const allMerchants = await merchantUsersCol.find({ sales_agent_id: { $in: agentIds } }).toArray();
      allMerchants.forEach(m => {
        if (!merchantsByAgent[m.sales_agent_id]) merchantsByAgent[m.sales_agent_id] = [];
        merchantsByAgent[m.sales_agent_id].push(m);
      });
    }

    const enrichedAgents = agents.map(a => {
      const merchants = merchantsByAgent[a.agent_id] || [];
      const agentReactivations = allReactivations.filter(r => r.agent_id === a.agent_id);
      const activeMerchants = merchants.filter(m => m.merchant_status === "Active").length;
      const completedReactivations = agentReactivations.filter(r => r.status === "Completed").length;
      const score = Math.min(100, Math.round(
        (a.total_calls_made * 0.1) + (a.total_merchants_contacted * 0.3) +
        (completedReactivations * 20) + (a.total_new_merchants * 15) + (activeMerchants * 10)
      ));
      return {
        ...a, _id: String(a._id),
        assigned_merchants_count: merchants.length,
        active_merchants: activeMerchants,
        completed_reactivations: completedReactivations,
        performance_score: score,
      };
    }).sort((a, b) => b.performance_score - a.performance_score);

    const pendingApprovals = allReactivations
      .filter(r => r.status === "Pending Approval")
      .map(r => ({ ...r, _id: String(r._id) }));

    res.json({
      success: true,
      agents: enrichedAgents,
      pending_approvals: pendingApprovals,
      summary: {
        total_agents: agents.length,
        total_pending_approvals: pendingApprovals.length,
      }
    });
  } catch (err) {
    console.error("getTeamDashboard error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};
