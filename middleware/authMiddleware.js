const jwt = require("jsonwebtoken");

/**
 * Middleware to verify JWT token for drivers
 */
const authenticateDriver = (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Access denied. No token provided." });
  }

  const token = authHeader.split(" ")[1];
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET || "your-default-secret");
    req.driver = decoded;
    next();
  } catch (error) {
    res.status(401).json({ error: "Invalid token." });
  }
};

/**
 * Middleware to verify internal API key for service-to-service communication
 */
const authenticateInternal = (req, res, next) => {
  const internalKey = req.headers["x-internal-key"];
  const secretKey = process.env.INTERNAL_KEY || "your-internal-key";

  if (!internalKey || internalKey !== secretKey) {
    return res.status(403).json({ error: "Access denied. Invalid internal key." });
  }
  next();
};

module.exports = {
  authenticateDriver,
  authenticateInternal,
};
