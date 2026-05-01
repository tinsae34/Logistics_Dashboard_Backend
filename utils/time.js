/**
 * Returns a Date object N days in the past.
 */
const getFilterDate = (days) => {
  const now = new Date();
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
};

/**
 * Parse various timestamp formats into a Date object.
 */
const parseTimestamp = (ts) => {
  if (!ts) return new Date(0);
  if (ts instanceof Date) return ts;
  if (typeof ts === "string") return new Date(ts.replace(/-/g, "/"));
  return new Date(ts);
};

/**
 * Generate Addis Ababa local time parts.
 * Returns { timestamp: "2026-01-05 08:48:36", createdAt: Date }
 */
const getAddisTime = () => {
  const now = new Date();
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Addis_Ababa",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });

  const parts = formatter.formatToParts(now);
  const p = {};
  parts.forEach(({ type, value }) => {
    p[type] = value;
  });

  // Extract and normalize hour to match Python's %I (01-12)
  let hour = p.hour;
  if (hour.length === 1) hour = "0" + hour;
  if (hour === "00" || hour === "0" || hour === "24") hour = "12";

  // Format: "YYYY-MM-DD HH:mm:ss " (Matches Python exactly)
  const timestamp = `${p.year}-${p.month}-${p.day} ${hour}:${p.minute}:${p.second} `;
  
  // Use a real Date object for createdAt to ensure correct MongoDB sorting
  return { timestamp, createdAt: now };
};

module.exports = { getFilterDate, parseTimestamp, getAddisTime };
