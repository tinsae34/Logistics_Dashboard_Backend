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
  const formatter = new Intl.DateTimeFormat("en-US", { // Using en-US for better AM/PM parts support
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
  const d = {};
  parts.forEach(({ type, value }) => {
    d[type] = value;
  });

  // Timestamp for display in the dashboard
  const timestamp = `${d.year}-${d.month}-${d.day} ${d.hour}:${d.minute}:${d.second} ${d.dayPeriod || ""}`;

  // createdAt for DB sorting (keep ISO format for consistency)
  // Note: We reconstruct local ISO string for DB if needed, but usually Date() is enough.
  const createdAt = now;

  return { timestamp, createdAt };
};

module.exports = { getFilterDate, parseTimestamp, getAddisTime };
