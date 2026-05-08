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
  // Accept either name so Python (INTERNAL_SECRET_KEY) and Node (INTERNAL_KEY) always agree
  const secretKey = process.env.INTERNAL_KEY || process.env.INTERNAL_SECRET_KEY || "your-internal-key";

  if (!internalKey || internalKey !== secretKey) {
    return res.status(403).json({ error: "Access denied. Invalid internal key." });
  }
  next();
};

/**
 * Standard Dashboard JWT Authentication
 */
const authenticate = (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Access denied. No token provided." });
  }

  const token = authHeader.split(" ")[1];
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET || "your-default-secret");
    req.user = decoded; // Attach user info (userId, email, role)
    next();
  } catch (error) {
    res.status(401).json({ error: "Invalid token." });
  }
};

/**
 * Role-Based Authorization
 */
const authorize = (roles = []) => {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: "Access denied: Insufficient permissions." });
    }
    next();
  };
};

module.exports = {
  authenticate,
  authorize,
  authenticateDriver,
  authenticateInternal,
};
