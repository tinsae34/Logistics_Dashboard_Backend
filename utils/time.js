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
  const d = {};
  parts.forEach(({ type, value }) => {
    d[type] = value;
  });

  // Ensure 2-digit hour (Intl with hour12 can sometimes return 1-digit)
  let hour = d.hour;
  if (hour.length === 1) hour = "0" + hour;
  // Handle the case where hour might be "24" or "0" depending on environment
  if (hour === "24") hour = "12";

  // Format: "YYYY-MM-DD HH:mm:ss " (Matches Python %Y-%m-%d %I:%M:%S )
  const timestamp = `${d.year}-${d.month}-${d.day} ${hour}:${d.minute}:${d.second} `;
  
  // Mini_back stores createdAt as the same string as timestamp
  return { timestamp, createdAt: timestamp };
};

module.exports = { getFilterDate, parseTimestamp, getAddisTime };
