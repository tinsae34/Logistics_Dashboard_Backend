const { collections } = require("../config/db");

/**
 * Export controller — streams .xlsx or .csv directly.
 * No temp files needed: we pipe the workbook/csv directly to res.
 *
 * Query params for all endpoints:
 *   format=xlsx|csv   (default: xlsx)
 *   + same filter params as the corresponding list endpoint
 */

// ─── helpers ─────────────────────────────────────────────────────────────────

function buildDateFilter(date_from, date_to, field = "created_at") {
  const f = {};
  if (date_from || date_to) {
    f[field] = {};
    if (date_from) f[field].$gte = new Date(date_from);
    if (date_to)   f[field].$lte = new Date(date_to);
  }
  return f;
}

function fmt(v) {
  if (v == null) return "";
  if (v instanceof Date) return v.toISOString().split("T")[0];
  return String(v);
}

async function sendXlsx(res, sheetName, headers, rows) {
  const ExcelJS = require("exceljs");
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName);

  ws.columns = headers.map(h => ({ header: h.label, key: h.key, width: h.width || 20 }));

  // Header style
  ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E3A5F" } };

  rows.forEach(row => ws.addRow(row));

  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${sheetName.replace(/ /g, "_")}.xlsx"`);
  await wb.xlsx.write(res);
  res.end();
}

function sendCsv(res, sheetName, headers, rows) {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${sheetName.replace(/ /g, "_")}.csv"`);

  const header = headers.map(h => `"${h.label}"`).join(",");
  const body = rows.map(row =>
    headers.map(h => `"${fmt(row[h.key])}"`).join(",")
  ).join("\n");

  res.end(`\uFEFF${header}\n${body}`); // BOM for Excel UTF-8
}

async function sendExport(res, format, sheetName, headers, rows) {
  if (format === "csv") return sendCsv(res, sheetName, headers, rows);
  return sendXlsx(res, sheetName, headers, rows);
}

// ─── GET /api/export/merchants ───────────────────────────────────────────────
exports.exportMerchants = async (req, res) => {
  try {
    const { merchantUsersCol } = collections;
    const { format = "xlsx", status, role, agent, search, date_from, date_to } = req.query;

    const filter = {};
    if (role && role !== "all") filter.role = role;
    if (status && status !== "all") filter.merchant_status = status;
    if (agent && agent !== "all") filter.sales_agent_id = agent;
    if (search) {
      const re = { $regex: search, $options: "i" };
      filter.$or = [{ name: re }, { business_name: re }, { phone: re }, { merchant_id: re }];
    }
    Object.assign(filter, buildDateFilter(date_from, date_to, "registration_date"));

    const docs = await merchantUsersCol.find(filter).sort({ created_at: -1 }).toArray();

    const headers = [
      { key: "merchant_id",   label: "Merchant ID",          width: 15 },
      { key: "name",          label: "Name",                  width: 25 },
      { key: "business_name", label: "Business Name",         width: 25 },
      { key: "phone",         label: "Phone",                 width: 18 },
      { key: "category",      label: "Category",              width: 20 },
      { key: "location",      label: "Location",              width: 20 },
      { key: "sales_agent_id",label: "Sales Agent ID",        width: 15 },
      { key: "merchant_type", label: "Merchant Type",         width: 22 },
      { key: "merchant_status", label: "Merchant Status",     width: 22 },
      { key: "registration_date", label: "Registration Date", width: 18 },
      { key: "reactivation_date", label: "Reactivation Date", width: 18 },
    ];
    const rows = docs.map(d => ({
      ...d,
      registration_date: d.registration_date ? new Date(d.registration_date) : null,
      reactivation_date: d.reactivation_date ? new Date(d.reactivation_date) : null,
    }));

    await sendExport(res, format, "Merchants", headers, rows);
  } catch (err) {
    console.error("exportMerchants error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ─── GET /api/export/leads ────────────────────────────────────────────────────
exports.exportLeads = async (req, res) => {
  try {
    const { leadsCol } = collections;
    const { format = "xlsx", status, agent, search, date_from, date_to } = req.query;

    const filter = {};
    if (status && status !== "all") filter.status = status;
    if (agent && agent !== "all") filter.assigned_agent_id = agent;
    if (search) {
      const re = { $regex: search, $options: "i" };
      filter.$or = [{ phone: re }, { name: re }, { business_name: re }];
    }
    Object.assign(filter, buildDateFilter(date_from, date_to));

    const docs = await leadsCol.find(filter).sort({ created_at: -1 }).toArray();

    const headers = [
      { key: "phone",             label: "Phone",          width: 18 },
      { key: "name",              label: "Name",           width: 25 },
      { key: "business_name",     label: "Business Name",  width: 25 },
      { key: "location",          label: "Location",       width: 20 },
      { key: "status",            label: "Status",         width: 15 },
      { key: "assigned_agent_id", label: "Assigned Agent", width: 15 },
      { key: "call_count",        label: "Call Count",     width: 12 },
      { key: "notes",             label: "Notes",          width: 30 },
      { key: "created_at",        label: "Created At",     width: 18 },
    ];

    await sendExport(res, format, "Leads", headers, docs);
  } catch (err) {
    console.error("exportLeads error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ─── GET /api/export/agents ───────────────────────────────────────────────────
exports.exportAgents = async (req, res) => {
  try {
    const { salesAgentsCol } = collections;
    const { format = "xlsx" } = req.query;

    const docs = await salesAgentsCol.find({}).sort({ created_at: -1 }).toArray();

    const headers = [
      { key: "agent_id",                  label: "Agent ID",                  width: 15 },
      { key: "name",                      label: "Full Name",                 width: 25 },
      { key: "phone",                     label: "Phone",                     width: 18 },
      { key: "email",                     label: "Email",                     width: 28 },
      { key: "role",                      label: "Role",                      width: 14 },
      { key: "total_calls_made",          label: "Calls Made",                width: 14 },
      { key: "total_merchants_contacted", label: "Merchants Contacted",       width: 22 },
      { key: "total_reactivations",       label: "Total Reactivations",       width: 20 },
      { key: "total_new_merchants",       label: "New Merchants",             width: 18 },
      { key: "total_active_merchants",    label: "Active Merchants",          width: 18 },
      { key: "performance_score",         label: "Performance Score",         width: 18 },
    ];

    await sendExport(res, format, "Sales Agents", headers, docs);
  } catch (err) {
    console.error("exportAgents error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// ─── GET /api/export/reactivations ───────────────────────────────────────────
exports.exportReactivations = async (req, res) => {
  try {
    const { reactivationsCol } = collections;
    const { format = "xlsx", status, agent } = req.query;

    const filter = {};
    if (status && status !== "all") filter.status = status;
    if (agent && agent !== "all") filter.agent_id = agent;

    const docs = await reactivationsCol.find(filter).sort({ created_at: -1 }).toArray();

    const headers = [
      { key: "merchant_id",       label: "Merchant ID",    width: 15 },
      { key: "merchant_name",     label: "Merchant Name",  width: 25 },
      { key: "merchant_phone",    label: "Phone",          width: 18 },
      { key: "agent_id",          label: "Agent ID",       width: 14 },
      { key: "package",           label: "Package",        width: 10 },
      { key: "discount_percent",  label: "Discount %",     width: 12 },
      { key: "status",            label: "Status",         width: 20 },
      { key: "first_order_used",  label: "First Order Used", width: 16 },
      { key: "notes",             label: "Notes",          width: 30 },
      { key: "created_at",        label: "Created At",     width: 18 },
      { key: "approved_at",       label: "Approved At",    width: 18 },
    ];

    await sendExport(res, format, "Reactivations", headers, docs);
  } catch (err) {
    console.error("exportReactivations error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};
