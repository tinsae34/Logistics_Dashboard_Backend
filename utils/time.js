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
 * Generate a formatted timestamp string matching Mini_back's format.
 * Returns: "2026-05-01 08:30:45 " (12-hour clock with trailing space)
 */
const getFormattedTimestamp = () => {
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

  let hour = d.hour;
  if (hour.length === 1) hour = "0" + hour;
  if (hour === "24") hour = "12";

  return `${d.year}-${d.month}-${d.day} ${hour}:${d.minute}:${d.second} `;
};

/**
 * Generate Addis Ababa local time parts.
 * Returns { timestamp: String, createdAt: String } (Both same format for Mini_back consistency)
 */
const getAddisTime = () => {
  const timestamp = getFormattedTimestamp();
  return { timestamp, createdAt: timestamp };
};

module.exports = { getFilterDate, parseTimestamp, getAddisTime, getFormattedTimestamp };
