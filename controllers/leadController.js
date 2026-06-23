const { collections } = require("../config/db");
const { ObjectId } = require("mongodb");

function safeOid(id) {
  try { return ObjectId.isValid(id) ? new ObjectId(id) : null; } catch { return null; }
}

// ── GET /api/leads ───────────────────────────────────────────────────────────
exports.listLeads = async (req, res) => {
  try {
    const { leadsCol } = collections;
    const { search, status, agent, page = 1, limit = 50, date_from, date_to } = req.query;

    const filter = {};
    if (status && status !== "all") filter.status = status;
    if (agent && agent !== "all") filter.assigned_agent_id = agent;
    if (search) {
      const re = { $regex: search, $options: "i" };
      filter.$or = [{ phone: re }, { name: re }, { business_name: re }, { location: re }];
    }
    if (date_from || date_to) {
      filter.created_at = {};
      if (date_from) filter.created_at.$gte = new Date(date_from);
      if (date_to) filter.created_at.$lte = new Date(date_to);
    }

    // Sales agents only see their own leads
    if (req.user.role === "sales-agent") {
      filter.assigned_agent_id = req.user.agent_id || "";
    }

    const skip = (Number(page) - 1) * Number(limit);
    const [leads, total] = await Promise.all([
      leadsCol.find(filter).sort({ created_at: -1 }).skip(skip).limit(Number(limit)).toArray(),
      leadsCol.countDocuments(filter),
    ]);

    // Status summary counts
    const statusCounts = await leadsCol.aggregate([
      { $group: { _id: "$status", count: { $sum: 1 } } }
    ]).toArray();
    const statusSummary = {};
    statusCounts.forEach(s => { statusSummary[s._id] = s.count; });

    res.json({
      success: true,
      leads: leads.map(l => ({ ...l, _id: String(l._id) })),
      total,
      page: Number(page),
      status_summary: statusSummary,
    });
  } catch (err) {
    console.error("listLeads error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── POST /api/leads ──────────────────────────────────────────────────────────
exports.createLead = async (req, res) => {
  try {
    const { leadsCol } = collections;
    const { name, phone, business_name, location, assigned_agent_id, notes } = req.body;

    if (!phone) return res.status(400).json({ success: false, error: "phone is required" });

    const doc = {
      name: name?.trim() || "",
      phone: phone.trim(),
      business_name: business_name?.trim() || "",
      location: location?.trim() || "",
      assigned_agent_id: assigned_agent_id?.trim() || "",
      notes: notes?.trim() || "",
      status: "New",     // New | Contacted | Interested | Not Interested | Converted | Invalid
      call_count: 0,
      created_at: new Date(),
      created_by: req.user?.email || "system",
    };

    const result = await leadsCol.insertOne(doc);
    res.status(201).json({ success: true, lead: { ...doc, _id: String(result.insertedId) } });
  } catch (err) {
    console.error("createLead error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── POST /api/leads/import ───────────────────────────────────────────────────
// Accepts: { leads: [{ phone, name?, business_name?, location? }] }
exports.importLeads = async (req, res) => {
  try {
    const { leadsCol } = collections;
    const { leads: inputLeads, assigned_agent_id = "" } = req.body;

    if (!Array.isArray(inputLeads) || inputLeads.length === 0) {
      return res.status(400).json({ success: false, error: "leads array is required" });
    }

    const now = new Date();
    let inserted = 0;
    let skipped = 0;
    const errors = [];

    const BATCH = 500;
    for (let i = 0; i < inputLeads.length; i += BATCH) {
      const batch = inputLeads.slice(i, i + BATCH);
      const phones = batch.map(l => l.phone?.trim()).filter(Boolean);

      // Find existing phones to skip
      const existing = await leadsCol.find({ phone: { $in: phones } }).project({ phone: 1 }).toArray();
      const existingPhones = new Set(existing.map(e => e.phone));

      const docs = [];
      for (const raw of batch) {
        const phone = raw.phone?.trim();
        if (!phone) { errors.push(`Row missing phone`); continue; }
        if (existingPhones.has(phone)) { skipped++; continue; }
        docs.push({
          name: raw.name?.trim() || "",
          phone,
          business_name: raw.business_name?.trim() || "",
          location: raw.location?.trim() || "",
          assigned_agent_id: assigned_agent_id || "",
          notes: raw.notes?.trim() || "",
          status: "New",
          call_count: 0,
          created_at: now,
          created_by: req.user?.email || "import",
        });
      }

      if (docs.length > 0) {
        const result = await leadsCol.insertMany(docs, { ordered: false });
        inserted += result.insertedCount;
      }
    }

    res.json({ success: true, inserted, skipped, errors: errors.slice(0, 20) });
  } catch (err) {
    console.error("importLeads error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── PUT /api/leads/:id ───────────────────────────────────────────────────────
exports.updateLead = async (req, res) => {
  try {
    const { leadsCol } = collections;
    const _id = safeOid(req.params.id);
    if (!_id) return res.status(400).json({ success: false, error: "Invalid lead ID" });

    const allowed = ["name", "phone", "business_name", "location", "assigned_agent_id",
      "notes", "status", "call_count"];
    const $set = { updated_at: new Date() };
    allowed.forEach(k => { if (req.body[k] !== undefined) $set[k] = req.body[k]; });

    // Track call-related status changes
    if ($set.status === "Contacted") {
      $set.$inc = { call_count: 1 };
    }

    const result = await leadsCol.findOneAndUpdate({ _id }, { $set }, { returnDocument: "after" });
    if (!result) return res.status(404).json({ success: false, error: "Lead not found" });
    res.json({ success: true, lead: { ...result, _id: String(result._id) } });
  } catch (err) {
    console.error("updateLead error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── PUT /api/leads/:id/convert ───────────────────────────────────────────────
// Converts a lead into a merchant_user record
exports.convertLead = async (req, res) => {
  try {
    const { leadsCol, merchantUsersCol } = collections;
    const _id = safeOid(req.params.id);
    if (!_id) return res.status(400).json({ success: false, error: "Invalid lead ID" });

    const lead = await leadsCol.findOne({ _id });
    if (!lead) return res.status(404).json({ success: false, error: "Lead not found" });

    // Check if already converted or phone taken
    const existing = await merchantUsersCol.findOne({ phone: lead.phone });
    if (existing) {
      return res.status(409).json({ success: false, error: "A merchant with this phone already exists" });
    }

    const rand = Math.random().toString(36).substring(2, 7).toUpperCase();
    const merchant = {
      merchant_id: `MC-${rand}`,
      name: lead.name || "Unknown",
      phone: lead.phone,
      role: "sender",
      business_name: lead.business_name || "",
      location: lead.location || "",
      sales_agent_id: lead.assigned_agent_id || "",
      merchant_status: "Interested",
      merchant_type: "New Merchant",
      registration_date: new Date(),
      lead_id: String(lead._id),
      created_at: new Date(),
      created_by: req.user?.email || "system",
    };

    const result = await merchantUsersCol.insertOne(merchant);
    // Mark lead as converted
    await leadsCol.updateOne({ _id }, { $set: { status: "Converted", converted_at: new Date() } });

    res.status(201).json({
      success: true,
      merchant: { ...merchant, _id: String(result.insertedId) },
      message: "Lead converted to merchant successfully",
    });
  } catch (err) {
    console.error("convertLead error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ── DELETE /api/leads/:id ─────────────────────────────────────────────────────
exports.deleteLead = async (req, res) => {
  try {
    const { leadsCol } = collections;
    const _id = safeOid(req.params.id);
    if (!_id) return res.status(400).json({ success: false, error: "Invalid lead ID" });

    const result = await leadsCol.deleteOne({ _id });
    if (result.deletedCount === 0) return res.status(404).json({ success: false, error: "Lead not found" });
    res.json({ success: true });
  } catch (err) {
    console.error("deleteLead error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};
