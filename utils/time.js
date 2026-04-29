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
    hour12: false,
  });

  const parts = formatter.formatToParts(now);
  const d = {};
  parts.forEach(({ type, value }) => {
    d[type] = value;
  });

  const timestamp = `${d.year}-${d.month}-${d.day} ${d.hour}:${d.minute}:${d.second}`;
  const localDateStr = `${d.year}-${d.month}-${d.day}T${d.hour}:${d.minute}:${d.second}.000Z`;
  const createdAt = new Date(localDateStr);

  return { timestamp, createdAt };
};

module.exports = { getFilterDate, parseTimestamp, getAddisTime };
